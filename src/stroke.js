// src/stroke.js — 画一笔: turn raw pointer samples into a clean, timed stroke.
//
// Pipeline (all in 128×128 pad space):
//   raw {x,y,t} → drop jitter → smooth (timing kept) → resample by arc length
//   → fit inside the pad (and scale tiny scribbles up) → quantize.
// Quantized output (x,y on a 1/4 px grid, t in whole ms from pen-down) is what
// the engine renders, what the dry SFX is synthesized from, and what a share
// code stores — so a restored stroke is bit-identical.

export const PAD = 128;
const MARGIN = 10; // keep clear of the edges (engine fits to 10..117 too)
const MIN_LENGTH = 14; // px — anything shorter counts as a tap
const MIN_SPAN = 44; // px — tiny scribbles are scaled up to at least this
const MAX_DURATION = 4000; // ms
const MIN_DURATION = 60; // ms

const q4 = (v) => Math.round(v * 4) / 4;
const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * @param {{x:number,y:number,t:number}[]} raw
 * @returns {{ ok: true, points: {x,y,t}[] } | { ok: false, reason: string }}
 */
export function cleanStroke(raw) {
  const pts = [];
  for (const p of raw ?? []) {
    if (!p || ![p.x, p.y, p.t].every(Number.isFinite)) continue;
    const prev = pts[pts.length - 1];
    if (prev && dist(prev, p) < 0.6) continue;
    pts.push({ x: p.x, y: p.y, t: Math.max(prev?.t ?? p.t, p.t) });
  }
  if (pts.length < 2) return { ok: false, reason: '笔画太短，按住拖出一笔' };
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += dist(pts[i - 1], pts[i]);
  if (length < MIN_LENGTH) return { ok: false, reason: '笔画太短，再划长一点' };

  // 1) smooth positions (two [1 2 1] passes, endpoints pinned); timing untouched
  let s = pts;
  for (let pass = 0; pass < 2; pass++) {
    s = s.map((p, i) => {
      if (i === 0 || i === s.length - 1) return p;
      return { x: (s[i - 1].x + 2 * p.x + s[i + 1].x) / 4, y: (s[i - 1].y + 2 * p.y + s[i + 1].y) / 4, t: p.t };
    });
  }

  // 2) resample by arc length; t interpolated so the speed profile survives
  const cum = [0];
  for (let i = 1; i < s.length; i++) cum.push(cum[i - 1] + dist(s[i - 1], s[i]));
  const total = cum[cum.length - 1];
  const n = Math.max(12, Math.min(96, Math.round(total / 2.5)));
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1);
    while (j < s.length - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const f = Math.min(1, Math.max(0, (d - cum[j]) / seg));
    out.push({
      x: s[j].x + (s[j + 1].x - s[j].x) * f,
      y: s[j].y + (s[j + 1].y - s[j].y) * f,
      t: s[j].t + (s[j + 1].t - s[j].t) * f
    });
  }

  // 3) fit: scale up tiny strokes, scale down oversize ones, then keep inside the margin
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of out) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const span = Math.max(x1 - x0, y1 - y0, 1e-3);
  const room = PAD - 1 - 2 * MARGIN;
  let scale = 1;
  if (span < MIN_SPAN) scale = MIN_SPAN / span;
  if (span * scale > room) scale = room / span;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  for (const p of out) {
    p.x = cx + (p.x - cx) * scale;
    p.y = cy + (p.y - cy) * scale;
  }
  const hx = ((x1 - x0) * scale) / 2, hy = ((y1 - y0) * scale) / 2;
  const ncx = Math.min(PAD - 1 - MARGIN - hx, Math.max(MARGIN + hx, cx));
  const ncy = Math.min(PAD - 1 - MARGIN - hy, Math.max(MARGIN + hy, cy));

  // 4) timing: start at 0, clamp duration, strictly increasing whole ms
  const t0 = out[0].t;
  const dur = Math.max(1, out[out.length - 1].t - t0);
  const k = dur > MAX_DURATION ? MAX_DURATION / dur : dur < MIN_DURATION ? MIN_DURATION / dur : 1;
  let lastT = -1;
  const points = out.map((p) => {
    let t = Math.round((p.t - t0) * k);
    if (t <= lastT) t = lastT + 1;
    lastT = t;
    return { x: q4(p.x + ncx - cx), y: q4(p.y + ncy - cy), t };
  });
  return { ok: true, points };
}

/* ---------------------------------------------------------------- analysis */

/** Shape + speed reading of a clean stroke (used for naming and the dry SFX). */
export function analyzeStroke(points) {
  const n = points.length;
  let length = 0;
  const segSpeed = [];
  for (let i = 1; i < n; i++) {
    const d = dist(points[i - 1], points[i]);
    length += d;
    segSpeed.push(d / Math.max(1, points[i].t - points[i - 1].t));
  }
  const duration = Math.max(1, points[n - 1].t);
  const speed = length / duration; // px per ms
  // turning: signed heading changes measured over a few samples
  let turning = 0, absTurning = 0, signFlips = 0, lastSign = 0;
  const step = 2;
  for (let i = step; i < n - step; i += 1) {
    const a = Math.atan2(points[i].y - points[i - step].y, points[i].x - points[i - step].x);
    const b = Math.atan2(points[i + step].y - points[i].y, points[i + step].x - points[i].x);
    let d = b - a;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    d /= step; // spread across the window to avoid double counting
    turning += d;
    absTurning += Math.abs(d);
    const sg = Math.abs(d) > 0.12 ? Math.sign(d) : 0;
    if (sg && lastSign && sg !== lastSign) signFlips++;
    if (sg) lastSign = sg;
  }
  const deg = (r) => (r * 180) / Math.PI;
  const chord = dist(points[0], points[n - 1]);
  const straightness = chord / Math.max(1, length);
  let kind;
  if (deg(absTurning) > 520) kind = 'spiral';
  else if (deg(Math.abs(turning)) > 280 || (straightness < 0.25 && length > 120)) kind = 'wheel';
  else if (signFlips >= 2 && deg(absTurning) > 120) kind = 'zigzag';
  else if (straightness > 0.9) kind = 'thrust';
  else kind = 'arc';
  const tempo = speed > 0.55 ? 'fast' : speed < 0.18 ? 'slow' : 'mid';
  return { length, duration, speed, segSpeed, turningDeg: deg(turning), absTurningDeg: deg(absTurning), straightness, kind, tempo };
}

const KIND_NAMES = {
  thrust: '穿云刺',
  arc: '弧光斩',
  wheel: '回旋轮',
  zigzag: '折锋斩',
  spiral: '旋涡斩'
};
const TEMPO_PREFIX = { fast: '疾', mid: '', slow: '沉' };

export function strokeName(analysis) {
  return `${TEMPO_PREFIX[analysis.tempo]}${KIND_NAMES[analysis.kind]}`;
}

export const TEMPO_LABEL = { fast: '疾笔', mid: '中速', slow: '缓笔' };

/* ------------------------------------------------------------------ mutate */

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

/** A sibling stroke: smooth wobble of the path and a nudge of the tempo. */
export function mutateStroke(points, seed) {
  const r = rng(seed);
  const n = points.length;
  const amp = 2.5 + r() * 3.5;
  const f1 = 0.6 + r() * 1.6, f2 = 1.8 + r() * 2.5;
  const p1 = r() * Math.PI * 2, p2 = r() * Math.PI * 2;
  const tempo = 0.7 + r() * 0.65; // slower or faster pen
  const warp = (r() - 0.5) * 0.5; // accelerate / decelerate through the stroke
  const raw = points.map((p, i) => {
    const u = i / (n - 1);
    const env = Math.sin(Math.PI * u); // ends stay put-ish
    const wx = Math.sin(u * f1 * Math.PI * 2 + p1) * amp * env;
    const wy = Math.sin(u * f2 * Math.PI * 2 + p2) * amp * 0.8 * env;
    const tu = p.t / Math.max(1, points[n - 1].t);
    const tw = tu + warp * tu * (1 - tu);
    return { x: p.x + wx, y: p.y + wy, t: tw * points[n - 1].t * tempo };
  });
  return cleanStroke(raw);
}

/** FNV-1a hash of any JSON-able value → 8 hex chars. */
export function hashOf(value) {
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function randomSeed() {
  const a = new Uint32Array(1);
  (globalThis.crypto ?? { getRandomValues: (x) => ((x[0] = (Math.random() * 2 ** 32) >>> 0), x) }).getRandomValues(a);
  return a[0] >>> 0;
}
