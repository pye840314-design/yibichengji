// src/preview.js — the 128×128 pad/preview: draws strokes (画一笔), renders the
// engine's attack every frame with a real measured ms, and draws the locked
// dry waveform with a playhead.

import { renderPreview, resetVfx, CYCLE_MS } from './vfx/index.js';

export const SIZE = 128;

export class Preview {
  /**
   * @param {{ wrap: HTMLElement, canvas: HTMLCanvasElement, ink: HTMLCanvasElement, waveCanvas: HTMLCanvasElement,
   *           audio: import('./audio.js').AudioEngine, getState: () => object|null,
   *           canDraw: () => boolean, onStroke: (raw:{x,y,t}[]) => void, onTap: () => void }} opts
   */
  constructor(opts) {
    this.opts = opts;
    this.canvas = opts.canvas;
    this.canvas.width = this.canvas.height = SIZE;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.ctx.imageSmoothingEnabled = false;
    this.ink = opts.ink;
    this.ink.width = this.ink.height = SIZE;
    this.ictx = this.ink.getContext('2d');
    this.wave = opts.waveCanvas;
    this.wctx = this.wave.getContext('2d');

    this.t0 = performance.now();
    this.frozenAt = null;
    this.lastFrameMs = 0;
    this.lastVfxMs = 0;
    this.avgFrameMs = 0;
    this.frames = 0;
    this.measured = 0;
    this.errors = [];
    this.accent = '#ff5a43';
    this.playStart = -Infinity;
    this.playDuration = 1000;
    this.peaks = null;
    this.peakKey = '';
    this.onFrame = null;
    this.stroke = null; // live pen capture
    this.inkFade = 0;
    this.penColor = '#f4f1ea';
    this._bindPad();
  }

  setAccent(c) {
    this.accent = c;
  }

  replay(durationMs) {
    this.t0 = performance.now();
    this.playStart = this.t0;
    if (durationMs) this.playDuration = durationMs;
  }

  freeze(t) {
    this.frozenAt = t;
    this.renderOnce();
  }
  unfreeze() {
    this.frozenAt = null;
  }

  graphChanged() {
    try {
      resetVfx?.();
    } catch (err) {
      this._error(err);
    }
  }

  /** The state passed to the engine (null = blank pad). */
  state() {
    const s = this.opts.getState();
    if (!s) return null;
    return { ...s, timeMs: this.frozenAt ?? performance.now() - this.t0 };
  }

  renderOnce() {
    const state = this.state();
    const t = performance.now();
    let res = null;
    try {
      res = renderPreview(this.ctx, state ?? { body: null, timeMs: 0 });
    } catch (err) {
      this._error(err);
    }
    const wall = performance.now() - t;
    if (state) {
      this.lastFrameMs = wall;
      this.lastVfxMs = res && Number.isFinite(res.frameMs) ? res.frameMs : wall;
      this.avgFrameMs = this.measured === 0 ? wall : this.avgFrameMs * 0.9 + wall * 0.1;
      this.measured++;
    }
    this.frames++;
    return wall;
  }

  _error(err) {
    if (this.errors.length < 20) this.errors.push(String(err?.stack || err));
    if (this.errors.length === 1) console.warn('[一笔成技] renderPreview threw:', err);
  }

  start() {
    const tick = (now) => {
      requestAnimationFrame(tick);
      if (this.frozenAt == null) this.renderOnce();
      this._fadeInk();
      this.drawWave(now);
      this.onFrame?.(now);
    };
    requestAnimationFrame(tick);
  }

  get isPlaying() {
    const p = (performance.now() - this.playStart) / this.playDuration;
    return p >= 0 && p <= 1;
  }

  get cycleMs() {
    return CYCLE_MS;
  }

  /* --------------------------------------------------------------- pad */

  _toPad(e) {
    const r = this.canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * SIZE, y: ((e.clientY - r.top) / r.height) * SIZE, t: e.timeStamp };
  }

  _bindPad() {
    const wrap = this.opts.wrap;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest('button, input, .no-pad')) return;
      if (!this.opts.canDraw()) return;
      e.preventDefault();
      try {
        wrap.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic */
      }
      this.stroke = { id: e.pointerId, pts: [this._toPad(e)], moved: false };
      this.ictx.clearRect(0, 0, SIZE, SIZE);
      this.inkFade = 0;
      this.ink.style.opacity = '1';
    });
    wrap.addEventListener('pointermove', (e) => {
      const s = this.stroke;
      if (!s || e.pointerId !== s.id) return;
      const evs = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      for (const ev of evs.length ? evs : [e]) {
        const p = this._toPad(ev);
        const last = s.pts[s.pts.length - 1];
        if (p.t < last.t) p.t = last.t;
        this._inkLine(last, p);
        s.pts.push(p);
      }
      const a = s.pts[0], b = s.pts[s.pts.length - 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 3) s.moved = true;
      wrap.classList.add('is-drawing');
    });
    const end = (e, cancelled) => {
      const s = this.stroke;
      if (!s || e.pointerId !== s.id) return;
      this.stroke = null;
      wrap.classList.remove('is-drawing');
      if (cancelled) return this.ictx.clearRect(0, 0, SIZE, SIZE);
      if (!s.moved) {
        this.ictx.clearRect(0, 0, SIZE, SIZE);
        this.opts.onTap();
        return;
      }
      s.pts.push({ ...this._toPad(e), t: Math.max(e.timeStamp, s.pts[s.pts.length - 1].t) });
      this.inkFade = performance.now();
      this.opts.onStroke(s.pts.map((p) => ({ x: p.x, y: p.y, t: p.t })));
    };
    wrap.addEventListener('pointerup', (e) => end(e, false));
    wrap.addEventListener('pointercancel', (e) => end(e, true));
  }

  /** Pixel ink while drawing (2px brush, Bresenham). */
  _inkLine(a, b) {
    const c = this.ictx;
    c.fillStyle = this.penColor;
    let x0 = Math.floor(a.x), y0 = Math.floor(a.y);
    const x1 = Math.floor(b.x), y1 = Math.floor(b.y);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (let guard = 0; guard < 512; guard++) {
      c.fillRect(x0, y0, 2, 2);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  _fadeInk() {
    if (!this.inkFade) return;
    const k = 1 - (performance.now() - this.inkFade) / 380;
    if (k <= 0) {
      this.ictx.clearRect(0, 0, SIZE, SIZE);
      this.ink.style.opacity = '1';
      this.inkFade = 0;
    } else this.ink.style.opacity = k.toFixed(2);
  }

  /* ---------------------------------------------------------- waveform */

  drawWave(now) {
    const c = this.wave;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(c.clientWidth * dpr));
    const h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const bar = Math.max(2, Math.round(3 * dpr));
    const bins = Math.floor(w / bar);
    const key = `${this.opts.audio.current?.key ?? 'none'}:${bins}`;
    if (key !== this.peakKey) {
      this.peaks = this.opts.audio.bodyPeaks(bins);
      this.peakKey = key;
    }
    const ctx = this.wctx;
    ctx.clearRect(0, 0, w, h);
    const p = (now - this.playStart) / this.playDuration;
    const playing = p >= 0 && p <= 1;
    const head = playing ? p * w : -1;
    const mid = h / 2;
    for (let i = 0; i < bins; i++) {
      const x = i * bar;
      const amp = Math.max(0.03, Math.pow(this.peaks[i], 0.6));
      const bh = Math.max(dpr, amp * h * 0.46);
      ctx.globalAlpha = playing && x < head ? 1 : 0.55;
      ctx.fillStyle = this.accent;
      ctx.fillRect(x, mid - bh, bar - Math.max(1, Math.round(dpr)), bh * 2);
    }
    ctx.globalAlpha = 1;
    if (playing) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(Math.round(head), 2, Math.max(2, dpr * 1.5), h - 4);
    }
  }
}
