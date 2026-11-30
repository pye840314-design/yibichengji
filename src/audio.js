// src/audio.js — WebAudio engine for 一笔成技.
//
// Locking rule (per body): each body's dry sound is synthesized ONCE into one
// AudioBuffer the first time that body exists, cached by body key, and never
// rebuilt, retuned or written to again. Traits / elements only ever add layers
// on a separate bus. The AudioContext unlocks on the first pointerdown.

import { SR, synthCrescent, synthStrokeBody, synthTraitLayer, synthElementLayer, synthBlip } from './dsp.js';

function toBuffer(chs) {
  const buf = new AudioBuffer({ length: chs[0].length, numberOfChannels: chs.length, sampleRate: SR });
  chs.forEach((d, c) => buf.copyToChannel(d, c));
  return buf;
}

export function checksum(buf) {
  let h = 0x811c9dc5;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i += 7) {
      h ^= Math.round(d[i] * 32767) & 0xffff;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return `${buf.length.toString(16)}-${h.toString(16).padStart(8, '0')}`;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.bodies = new Map(); // key → { key, buffer, checksum, timing, params, mono }
    this.layers = new Map(); // key → AudioBuffer
    this.current = null;
    this.lastPlay = null;
    this.playCount = 0;
    this.listeners = new Set();
    this.blips = { cool: toBuffer(synthBlip('cool')), warm: toBuffer(synthBlip('warm')), fuse: toBuffer(synthBlip('fuse')) };
  }

  /* ------------------------------------------------------------ bodies */

  /**
   * Lock (or fetch the already-locked) dry sound for a body and make it current.
   * @param {string} key  stable identity of the body's sound inputs
   * @param {() => {chs, timing, params}} synth
   */
  lockBody(key, synth) {
    let entry = this.bodies.get(key);
    if (!entry) {
      const out = synth();
      const buffer = toBuffer(out.chs);
      entry = Object.freeze({ key, buffer, checksum: checksum(buffer), timing: out.timing, params: out.params, mono: buffer.getChannelData(0).slice() });
      this.bodies.set(key, entry);
    }
    this.current = entry;
    this._emit();
    return entry;
  }

  lockCrescent() {
    return this.lockBody('preset:crescent', synthCrescent);
  }

  lockStroke(key, body) {
    return this.lockBody(key, () => synthStrokeBody(body));
  }

  clearCurrent() {
    this.current = null;
    this._emit();
  }

  get bodyBuffer() {
    return this.current?.buffer ?? null;
  }

  verifyChecksum() {
    return this.current ? checksum(this.current.buffer) : null;
  }

  /* ------------------------------------------------------------ layers */

  traitLayer(type, dials) {
    const body = this.current;
    if (!body) return null;
    const key = `t:${type}:${JSON.stringify(dials)}:${body.key}`;
    if (!this.layers.has(key)) {
      const chs = synthTraitLayer(type, dials, body.timing, body.mono);
      if (!chs) return null;
      this.layers.set(key, toBuffer(chs));
    }
    return { key, buffer: this.layers.get(key) };
  }

  elementLayer(el) {
    const body = this.current;
    if (!body) return null;
    const key = `e:${el.colors.join('')}:${el.behavior}:${el.amount}:${body.key}`;
    if (!this.layers.has(key)) this.layers.set(key, toBuffer(synthElementLayer(el, body.timing)));
    return { key, buffer: this.layers.get(key) };
  }

  /* ----------------------------------------------------------- context */

  get unlocked() {
    return !!this.ctx && this.ctx.state === 'running';
  }
  get state() {
    return this.ctx ? this.ctx.state : 'none';
  }

  onChange(fn) {
    this.listeners.add(fn);
  }
  _emit() {
    for (const fn of this.listeners) fn(this);
  }

  _build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx({ latencyHint: 'interactive' }));
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = 0.85;
    this.bodyBus = ctx.createGain();
    this.fxBus = ctx.createGain();
    this.fxBus.gain.value = 0.75;
    this.bodyBus.connect(this.master);
    this.fxBus.connect(this.master);
    this.master.connect(comp).connect(ctx.destination);
    ctx.addEventListener('statechange', () => this._emit());
  }

  async unlock() {
    try {
      if (!this.ctx) this._build();
      if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume();
    } catch (err) {
      console.warn('[一笔成技] audio unlock failed', err);
    }
    this._emit();
    return this.unlocked;
  }

  installUnlock(target = window) {
    const events = ['pointerdown', 'click', 'touchstart', 'keydown'];
    const handler = () =>
      this.unlock().then((ok) => {
        if (ok) events.forEach((e) => target.removeEventListener(e, handler, true));
      });
    events.forEach((e) => target.addEventListener(e, handler, { capture: true, passive: true }));
  }

  /**
   * Play the current body's locked dry buffer plus layers.
   * @param {{key:string, buffer:AudioBuffer}[]} layers
   */
  play(layers = [], reason = 'play') {
    const body = this.current;
    const info = { at: performance.now(), reason, bodyKey: body?.key ?? null, bodyBuffer: body?.buffer ?? null, layers: layers.map((l) => l.key), audible: false };
    this.lastPlay = info;
    this.playCount++;
    if (!body || !this.unlocked) return info;
    const when = this.ctx.currentTime + 0.01;
    const src = this.ctx.createBufferSource();
    src.buffer = body.buffer;
    src.connect(this.bodyBus);
    src.start(when);
    for (const l of layers) {
      const s = this.ctx.createBufferSource();
      s.buffer = l.buffer;
      s.connect(this.fxBus);
      s.start(when);
    }
    info.audible = true;
    return info;
  }

  blip(kind = 'cool') {
    if (!this.unlocked) return;
    const s = this.ctx.createBufferSource();
    s.buffer = this.blips[kind] ?? this.blips.cool;
    const g = this.ctx.createGain();
    g.gain.value = 0.35;
    s.connect(g).connect(this.fxBus);
    s.start();
  }

  /** Peaks of the current body's dry signal for the waveform. */
  bodyPeaks(bins) {
    const out = new Float32Array(bins);
    const buf = this.current?.buffer;
    if (!buf) return out;
    const a = buf.getChannelData(0), b = buf.getChannelData(1);
    const step = a.length / bins;
    for (let i = 0; i < bins; i++) {
      let m = 0;
      for (let k = Math.floor(i * step); k < Math.floor((i + 1) * step); k++) m = Math.max(m, Math.abs(a[k]), Math.abs(b[k]));
      out[i] = m;
    }
    return out;
  }
}
