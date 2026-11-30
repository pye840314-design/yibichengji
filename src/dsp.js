// src/dsp.js — hand-written, seeded synthesis into Float32Arrays.
//
// Body dry sounds:
//   * synthCrescent()        — the v1 「月牙斩」 dry patch, unchanged sample-for-sample.
//   * synthStrokeBody(body)  — derived from the player's stroke: pen speed sets the
//     whoosh pitch, stroke duration sets its length, the speed profile shapes the
//     envelope, x position pans it, each sharp corner adds a hit, length deepens the crack.
//     Fully determined by (points, t, seed, STROKE_PATCH) → share codes reproduce it.
// Layers (traits / elements) are settings-driven and line up with the body's timing.

export const SR = 44100;
/** Bump when the stroke synth changes; stored in share codes. */
export const STROKE_PATCH = 1;

/* ------------------------------------------------------------------ utils */

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSvf() {
  let low = 0;
  let band = 0;
  return (input, fc, q) => {
    const f = 2 * Math.sin((Math.PI * Math.min(fc, SR / 6)) / SR);
    low += f * band;
    const high = input - low - q * band;
    band += f * high;
    return { lp: low, bp: band, hp: high };
  };
}

function stereo(seconds) {
  const n = Math.ceil(seconds * SR);
  return [new Float32Array(n), new Float32Array(n)];
}

export function normalize(chs, peak = 0.9) {
  let m = 0;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) m = Math.max(m, Math.abs(ch[i]));
  if (m < 1e-6) return chs;
  const k = peak / m;
  for (const ch of chs) for (let i = 0; i < ch.length; i++) ch[i] *= k;
  return chs;
}

function addPan(chs, i, v, pan) {
  if (i < 0 || i >= chs[0].length) return;
  const a = ((Math.max(-1, Math.min(1, pan)) + 1) * Math.PI) / 4;
  chs[0][i] += v * Math.cos(a);
  chs[1][i] += v * Math.sin(a);
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/* ------------------------------------------------- 月牙斩 (v1 dry, verbatim) */

const CRESCENT_TIMING = { swishes: [0.0, 0.15, 0.3], crack: 0.5, length: 1.25 };

function swish(chs, rand, t0, dur, f0, f1, gain, pan0, pan1) {
  const svf = makeSvf();
  const s0 = Math.floor(t0 * SR);
  const n = Math.floor(dur * SR);
  let ph = 0;
  for (let k = 0; k < n && s0 + k < chs[0].length; k++) {
    const x = k / n;
    const env = x < 0.22 ? Math.pow(x / 0.22, 2) : Math.exp(-(x - 0.22) * 6.5);
    const fc = f0 * Math.pow(f1 / f0, x);
    const { bp, hp } = svf(rand() * 2 - 1, fc, 0.55);
    ph += (2 * Math.PI * fc * 1.9) / SR;
    const zing = Math.sin(ph) * 0.05 * env;
    addPan(chs, s0 + k, (bp * 0.9 + hp * 0.12 + zing) * env * gain, pan0 + (pan1 - pan0) * x);
  }
}

function crack(chs, rand, t0, depth = 1) {
  const s0 = Math.floor(t0 * SR);
  const svf = makeSvf();
  const svf2 = makeSvf();
  let ph = 0;
  let gate = 1;
  const n = Math.floor(0.7 * SR);
  for (let k = 0; k < n && s0 + k < chs[0].length; k++) {
    const t = k / SR;
    const click = k < 220 ? (rand() * 2 - 1) * Math.exp(-k / 40) * 1.4 : 0;
    const f = (38 + 90 * Math.exp(-t * 22)) * depth;
    ph += (2 * Math.PI * f) / SR;
    const thump = Math.tanh(Math.sin(ph) * 2.2) * Math.exp(-t * 7.5) * 0.85;
    if (k % 180 === 0) gate = rand() < 0.55 ? 1 : 0.15;
    const tear = svf(rand() * 2 - 1, 1500 + 900 * Math.exp(-t * 4), 0.4).bp * gate * Math.exp(-t * 5.5) * 1.1;
    const air = svf2(rand() * 2 - 1, 5200, 0.7).bp * Math.exp(-t * 9) * 0.5;
    const pan = Math.sin(t * 30) * 0.25 * Math.exp(-t * 3);
    addPan(chs, s0 + k, click + thump + tear + air, pan);
  }
}

export function synthCrescent() {
  const rand = rng(0x51a5);
  const chs = stereo(CRESCENT_TIMING.length);
  const [a, b, c] = CRESCENT_TIMING.swishes;
  swish(chs, rand, a, 0.2, 700, 4200, 0.85, -0.6, 0.2);
  swish(chs, rand, b, 0.2, 900, 5200, 0.95, 0.6, -0.2);
  swish(chs, rand, c, 0.26, 600, 6400, 1.15, -0.4, 0.5);
  crack(chs, rand, CRESCENT_TIMING.crack);
  return {
    chs: normalize(chs, 0.92),
    timing: { hits: [...CRESCENT_TIMING.swishes.map((s) => s + 0.12), CRESCENT_TIMING.crack], crack: CRESCENT_TIMING.crack, length: CRESCENT_TIMING.length },
    params: { patch: 'crescent-v1' }
  };
}

/* ------------------------------------------------------ stroke → dry SFX */

/**
 * @param {{ points: {x,y,t}[], seed: number, sfx: { lengthPx, durationMs, meanSpeedPxPerSec, corners: {t, angleDeg}[] } }} body
 */
export function strokeSfxParams(body) {
  const D = Math.max(1, body.sfx?.durationMs ?? body.points.at(-1).t);
  const L = body.sfx?.lengthPx ?? 60;
  const v = (body.sfx?.meanSpeedPxPerSec ?? (1000 * L) / D) / 1000; // px per ms
  const speedNorm = clamp01(Math.log(Math.max(1e-4, v) / 0.04) / Math.log(50));
  const swing = Math.min(1.2, Math.max(0.12, 0.1 + (D / 1000) * 0.5));
  const f0 = 280 + 700 * speedNorm;
  const f1 = f0 * (2.2 + 2.6 * speedNorm);
  const corners = (body.sfx?.corners ?? []).slice(0, 6).map((c) => ({ at: (c.t / D) * swing, angleDeg: c.angleDeg }));
  const depth = 0.6 + 0.8 * (1 - Math.min(L, 300) / 300);
  return { patch: STROKE_PATCH, seed: body.seed >>> 0, durationMs: D, lengthPx: L, speedNorm: round3(speedNorm), swing: round3(swing), f0: round3(f0), f1: round3(f1), corners, depth: round3(depth) };
}

export function synthStrokeBody(body) {
  const P = strokeSfxParams(body);
  const rand = rng(P.seed ^ 0x9e3779b9);
  const pts = body.points;
  const D = P.durationMs;
  const length = P.swing + 0.75;
  const chs = stereo(length);

  // local speed per point (px/ms), smoothed, normalized to the peak
  const sp = pts.map((p, i) => {
    const a = pts[Math.max(0, i - 2)], b = pts[Math.min(pts.length - 1, i + 2)];
    return Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, b.t - a.t);
  });
  const peak = Math.max(...sp, 1e-6);
  let idx = 0;
  const svf = makeSvf();
  const svfAir = makeSvf();
  let ph = 0;
  const n = Math.floor(P.swing * SR);
  for (let k = 0; k < n; k++) {
    const x = k / n;
    const tau = x * D;
    while (idx < pts.length - 2 && pts[idx + 1].t < tau) idx++;
    const a = pts[idx], b = pts[idx + 1] ?? a;
    const f = b.t > a.t ? clamp01((tau - a.t) / (b.t - a.t)) : 0;
    const local = (sp[idx] * (1 - f) + (sp[idx + 1] ?? sp[idx]) * f) / peak;
    const px = a.x + (b.x - a.x) * f;
    const shape = x < 0.12 ? Math.pow(x / 0.12, 1.6) : 1 - 0.35 * ((x - 0.12) / 0.88);
    const env = shape * (0.25 + 0.75 * Math.pow(local, 0.7));
    const fc = P.f0 + (P.f1 - P.f0) * (0.35 * Math.pow(x, 0.6) + 0.65 * local);
    const { bp, hp } = svf(rand() * 2 - 1, fc, 0.5);
    const rumble = P.speedNorm < 0.45 ? svfAir(rand() * 2 - 1, 180 + 220 * local, 0.9).lp * (0.45 - P.speedNorm) * 2.2 : 0;
    ph += (2 * Math.PI * fc * 1.6) / SR;
    const zing = Math.sin(ph) * 0.06 * env * (0.4 + P.speedNorm);
    addPan(chs, k, (bp * 0.95 + hp * 0.1 + zing + rumble) * env, ((px - 64) / 64) * 0.8);
  }
  // a short tail so the whoosh doesn't stop dead
  const tail = Math.floor(0.08 * SR);
  for (let k = 0; k < tail; k++) {
    const v = svf(rand() * 2 - 1, P.f1, 0.5).bp * 0.65 * Math.exp(-k / (tail / 4));
    addPan(chs, n + k, v, 0);
  }
  // corner hits: metallic ticks
  for (const c of P.corners) {
    const s0 = Math.floor(c.at * SR);
    const g = 0.45 + (Math.min(180, c.angleDeg) / 180) * 0.5;
    const fr = 900 + c.angleDeg * 7;
    const tick = makeSvf();
    for (let k = 0; k < 0.09 * SR; k++) {
      const t = k / SR;
      const v = (tick(rand() * 2 - 1, 2600, 0.3).bp * Math.exp(-k / 120) + Math.sin(2 * Math.PI * fr * t) * Math.exp(-t * 45) * 0.6) * g;
      addPan(chs, s0 + k, v, (rand() - 0.5) * 0.6);
    }
  }
  crack(chs, rand, P.swing, P.depth);
  return {
    chs: normalize(chs, 0.92),
    timing: { hits: [...P.corners.map((c) => c.at), P.swing], crack: P.swing, length },
    params: P
  };
}

/* ----------------------------------------------------------- trait layers */

/**
 * @param {string} type   trait id
 * @param {object} dials  normalized 0..1 dial values { key: u }
 * @param {{ hits:number[], crack:number, length:number }} timing
 * @param {Float32Array} bodyMono  read-only copy source for echoes
 */
export function synthTraitLayer(type, dials, timing, bodyMono) {
  const T = timing;
  if (type === 'afterimage') {
    const count = Math.max(0, Math.round(dials.count ?? 3));
    const chs = stereo(T.length + 0.1 + count * 0.12);
    const step = 0.045 + 0.09 * (dials.spread ?? 0.5);
    for (let k = 1; k <= count; k++) {
      const off = Math.floor(k * step * SR);
      const g = 0.55 * Math.pow(0.7, k - 1);
      const pan = k % 2 ? 0.85 : -0.85;
      let lp = 0;
      for (let i = 0; i < bodyMono.length; i++) {
        lp += (bodyMono[i] - lp) * (0.3 - Math.min(0.2, k * 0.025));
        addPan(chs, i + off, lp * g, pan);
      }
    }
    return normalize(chs, 0.5);
  }
  if (type === 'glitch-tear') {
    const s = dials.strength ?? 0.5;
    const rand = rng(0x6117c);
    const chs = stereo(T.length);
    const blips = Math.round(3 + 12 * s);
    for (let b = 0; b < blips; b++) {
      const t0 = rand() * (T.crack + 0.25);
      const s0 = Math.floor(t0 * SR);
      const len = Math.floor((0.015 + rand() * 0.03) * SR);
      const freq = 160 + rand() * 1500;
      const hold = 2 + Math.floor(rand() * (4 + 14 * s));
      const pan = rand() * 2 - 1;
      const reps = 1 + Math.floor(rand() * (1 + 3 * s));
      let held = 0;
      for (let r = 0; r < reps; r++) {
        for (let k = 0; k < len; k++) {
          if (k % hold === 0) {
            const sq = Math.sin((2 * Math.PI * freq * k) / SR) > 0 ? 1 : -1;
            const bits = 2 + Math.round((1 - s) * 4);
            held = Math.round((sq * 0.6 + (rand() * 2 - 1) * 0.4) * bits) / bits;
          }
          addPan(chs, s0 + r * len + k, held * (1 - k / len) * (1 - r * 0.2), pan);
        }
      }
    }
    return normalize(chs, 0.3 + 0.2 * s);
  }
  if (type === 'impact-frame') {
    const u = dials.timing ?? 0.5;
    const rand = rng(0x1a9ac7);
    const hit = Math.max(0.12, T.crack + (u - 0.4) * 0.5);
    const chs = stereo(Math.max(T.length, hit + 0.8));
    const svf = makeSvf();
    const suck0 = Math.max(0, hit - 0.22), suck1 = hit - 0.025;
    for (let i = Math.floor(suck0 * SR); i < Math.floor(suck1 * SR); i++) {
      const x = (i / SR - suck0) / (suck1 - suck0);
      addPan(chs, i, svf(rand() * 2 - 1, 300 + 3000 * x * x, 0.6).bp * Math.pow(x, 3) * 0.9, 0);
    }
    let ph = 0;
    const s0 = Math.floor(hit * SR);
    for (let k = 0; k < 0.75 * SR; k++) {
      const t = k / SR;
      ph += (2 * Math.PI * (32 + 70 * Math.exp(-t * 14))) / SR;
      const boom = Math.tanh(Math.sin(ph) * 4) * Math.exp(-t * 4.2);
      const snap = k < 400 ? (rand() * 2 - 1) * Math.exp(-k / 60) : 0;
      addPan(chs, s0 + k, boom * 0.9 + snap, 0);
    }
    return normalize(chs, 0.7);
  }
  if (type === 'cross-flare') {
    const count = Math.max(0, Math.round(dials.count ?? 4));
    const rand = rng(0xf1a4e);
    const chs = stereo(T.length + 0.6);
    const partials = [1760, 2637 * 1.007, 3520 * 0.993, 4699, 6272 * 1.01, 7040 * 0.996, 8372, 9397];
    const s0 = Math.floor((T.crack + 0.01) * SR);
    const use = partials.slice(0, Math.max(2, Math.min(8, count + 1)));
    for (let k = 0; s0 + k < chs[0].length; k++) {
      const t = k / SR;
      let v = 0;
      use.forEach((f, i) => (v += Math.sin(2 * Math.PI * f * t) * (0.5 / (1 + i * 0.4)) * Math.exp(-t * (3 + i * 1.5))));
      addPan(chs, s0 + k, v * Math.min(1, k / 90) * 0.8, Math.sin(t * 9) * 0.5);
    }
    for (let g = 0; g < count; g++) {
      const t0 = rand() * (T.crack + 0.3);
      const f = 5000 + rand() * 3000;
      const p = rand() * 2 - 1;
      for (let k = 0; k < 0.08 * SR; k++) {
        const t = k / SR;
        addPan(chs, Math.floor(t0 * SR) + k, Math.sin(2 * Math.PI * f * t) * Math.exp(-t * 50) * 0.35, p);
      }
    }
    return normalize(chs, 0.42);
  }
  return null;
}

/* ---------------------------------------------------------- element layers */

/** @param {{ colors: string[], behavior: string, amount: number }} el */
export function synthElementLayer(el, timing) {
  const T = timing;
  const amt = el.amount ?? 0.5;
  // warm hues pitch the layer down, cool hues up — gives fusions their own colour
  const [r, , b] = [1, 3, 5].map((i) => parseInt(el.colors[1].slice(i, i + 2), 16));
  const tilt = (b - r) / 255; // -1 warm … +1 cool
  const rand = rng(0xe1e + Math.round(amt * 100) + (el.behavior.charCodeAt(0) << 8));
  const chs = stereo(T.length + 0.4);
  const n = chs[0].length;
  const svf = makeSvf();
  const envAt = (t) => {
    let e = 0;
    for (const h of T.hits) if (t > h - 0.1) e = Math.max(e, Math.exp(-Math.max(0, t - h) * 4) * 0.55);
    if (t > T.crack) e = Math.max(e, Math.exp(-(t - T.crack) * (3.4 - amt * 1.4)));
    return e;
  };
  if (el.behavior === 'ember') {
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const e = envAt(t);
      addPan(chs, i, svf(rand() * 2 - 1, (240 + 600 * e) * (1 + tilt * 0.3), 0.8).lp * e * 1.6, Math.sin(t * 5) * 0.3);
    }
    const count = Math.round(30 + 90 * amt);
    for (let c = 0; c < count; c++) {
      const s0 = Math.floor((0.03 + rand() * (T.length - 0.03)) * SR);
      const amp = 0.25 + rand() * 0.6, pan = rand() * 2 - 1, decay = 30 + rand() * 80;
      for (let k = 0; k < 600; k++) addPan(chs, s0 + k, (rand() * 2 - 1) * amp * Math.exp(-k / decay), pan);
    }
  } else if (el.behavior === 'shard') {
    const count = Math.round(10 + 26 * amt);
    for (let c = 0; c < count; c++) {
      const t0 = T.hits[c % T.hits.length] + rand() * 0.5;
      const f = (2400 + rand() * 3600) * (1 + tilt * 0.15);
      const s0 = Math.floor(t0 * SR), pan = rand() * 2 - 1, g = 0.2 + rand() * 0.35;
      for (let k = 0; k < 0.12 * SR; k++) {
        const t = k / SR;
        addPan(chs, s0 + k, (Math.sin(2 * Math.PI * f * t * (1 - t * 0.8)) + 0.4 * Math.sin(2 * Math.PI * f * 2.76 * t)) * Math.exp(-t * 38) * g, pan);
      }
    }
    for (let i = 0; i < n; i++) addPan(chs, i, svf(rand() * 2 - 1, 7000, 0.6).bp * envAt(i / SR) * 0.35, 0);
  } else if (el.behavior === 'arc') {
    const zaps = Math.round(5 + 14 * amt);
    for (let z = 0; z < zaps; z++) {
      const t0 = Math.max(0, T.hits[z % T.hits.length] - 0.05 + rand() * 0.35);
      const len = Math.floor((0.03 + rand() * 0.08) * SR);
      const f = (70 + rand() * 90) * (1 + tilt * 0.2);
      const s0 = Math.floor(t0 * SR), pan = rand() * 2 - 1;
      let ph = 0;
      for (let k = 0; k < len; k++) {
        ph += f / SR;
        const saw = (ph % 1) * 2 - 1;
        const crackle = rand() < 0.08 ? (rand() * 2 - 1) * 1.2 : 0;
        addPan(chs, s0 + k, (Math.tanh(saw * 3) * 0.55 + crackle) * (1 - k / len), pan);
      }
    }
  } else {
    // spore: bubbling bloops + a murky low bed
    const count = Math.round(14 + 30 * amt);
    for (let c = 0; c < count; c++) {
      const s0 = Math.floor((0.02 + rand() * (T.length - 0.1)) * SR);
      const f0 = (180 + rand() * 260) * (1 + tilt * 0.2), pan = rand() * 2 - 1, dur = 0.04 + rand() * 0.05;
      let ph = 0;
      for (let k = 0; k < dur * SR; k++) {
        const x = k / (dur * SR);
        ph += (2 * Math.PI * f0 * (1 + 1.6 * x)) / SR;
        addPan(chs, s0 + k, Math.sin(ph) * Math.sin(Math.PI * x) * 0.5, pan);
      }
    }
    for (let i = 0; i < n; i++) addPan(chs, i, svf(rand() * 2 - 1, 140, 0.9).lp * envAt(i / SR) * 1.4, 0);
  }
  return normalize(chs, 0.45);
}

/** Short stinger when a wire lands or an element is fused. */
export function synthBlip(kind) {
  const chs = stereo(kind === 'fuse' ? 0.5 : 0.22);
  let ph = 0;
  for (let i = 0; i < chs[0].length; i++) {
    const t = i / SR;
    const base = kind === 'fuse' ? 330 : kind === 'warm' ? 520 : 880;
    const f = base * (1 + (kind === 'fuse' ? 2.5 : 1.2) * t * 4);
    ph += (2 * Math.PI * f) / SR;
    const decay = kind === 'fuse' ? 8 : 22;
    addPan(chs, i, Math.sin(ph) * Math.exp(-t * decay) * 0.5 + Math.sin(ph * 2.01) * Math.exp(-t * 30) * 0.2, 0);
  }
  return chs;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}
