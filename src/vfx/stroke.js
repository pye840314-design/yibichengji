// Finalized bodies are plain data. Geometry caches never enter a save or the audio patch.
const round = n => Math.round(n * 100) / 100;
const quarterPixel = n => Math.round(n * 4) / 4;
const link = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

function measure(points) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + link(points[i - 1], points[i]));
  }
  const corners = [];
  let left = 0, right = 1, lastTurn = -Infinity;
  // Measure over a few pixels so individual mouse jitter doesn't trigger a hit.
  for (let i = 1; i < points.length - 1; i++) {
    while (left + 1 < i && lengths[left + 1] <= lengths[i] - 4) left++;
    right = Math.max(i + 1, right);
    while (right + 1 < points.length && lengths[right] - lengths[i] < 4) right++;
    const a = points[left], b = points[i], c = points[right];
    const u = link(a, b), v = link(b, c);
    if (u < 1 || v < 1) continue;
    const cos = ((b.x-a.x)*(c.x-b.x) + (b.y-a.y)*(c.y-b.y)) / (u*v);
    if (cos > 0.6) continue;
    const angleDeg = round(Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI);
    if (lengths[i] - lastTurn > 5) corners.push({ t: b.t, angleDeg });
    else if (angleDeg > corners[corners.length - 1].angleDeg) corners[corners.length - 1] = { t: b.t, angleDeg };
    lastTurn = lengths[i];
  }
  const lengthPx = round(lengths[lengths.length - 1]);
  const durationMs = points[points.length - 1].t;
  return { lengthPx, durationMs, meanSpeedPxPerSec: round(1000 * lengthPx / Math.max(1, durationMs)), corners };
}

export function createStrokeBody(samples, { seed } = {}) {
  if (!Array.isArray(samples)) return null;
  const points = [];
  let xMin = 127, xMax = 0, yMin = 127, yMax = 0, origin;
  for (const sample of samples) {
    if (!sample || ![sample.x, sample.y, sample.t].every(Number.isFinite)) continue;
    const x = quarterPixel(Math.max(0, Math.min(127, sample.x)));
    const y = quarterPixel(Math.max(0, Math.min(127, sample.y)));
    origin ??= sample.t;
    const prev = points[points.length - 1];
    const t = Math.max(prev?.t ?? 0, Math.round(sample.t - origin));
    if (prev && prev.x === x && prev.y === y && prev.t === t) continue;
    points.push({ x, y, t });
    xMin = Math.min(xMin, x); xMax = Math.max(xMax, x);
    yMin = Math.min(yMin, y); yMax = Math.max(yMax, y);
  }
  if (!points.length || (xMin === xMax && yMin === yMax)) return null;
  // Fit only when an edge needs clearance. Preserve aspect, direction and placement.
  const scale = Math.min(1, 107 / Math.max(xMax - xMin, yMax - yMin));
  const dx = Math.max(10 - xMin*scale, Math.min(0, 117 - xMax*scale));
  const dy = Math.max(10 - yMin*scale, Math.min(0, 117 - yMax*scale));
  let hash = 2166136261;
  for (const p of points) {
    p.x = quarterPixel(p.x*scale + dx); p.y = quarterPixel(p.y*scale + dy);
    for (const value of [p.x, p.y, p.t]) hash = Math.imul(hash ^ Math.round(value*100), 16777619);
  }
  return { version: 1, kind: 'stroke', points, seed: (seed ?? hash) >>> 0, sfx: measure(points) };
}

// Stations run in pen order, including both passes through a crossing.
export function strokeStations(points) {
  let length = 0;
  const path = [];
  const motion = [];
  if (!points.length) return { path, motion };
  const duration = points[points.length - 1].t - points[0].t;
  let a = points[0];
  for (let i = 1; i < points.length; i++) {
    const b = points[i];
    const d = link(a, b);
    if (duration > 0) motion.push({ t: (a.t - points[0].t)/duration, u: length });
    if (!d) { a = b; continue; }
    const nx = (b.y - a.y)/d, ny = (a.x - b.x)/d;
    const steps = Math.ceil(d / 0.8);
    if (!path.length) path.push({ x: a.x, y: a.y, nx, ny, length: 0, texels: [] });
    for (let j = 1; j <= steps; j++) {
      const t = j/steps;
      path.push({ x: a.x + (b.x-a.x)*t, y: a.y + (b.y-a.y)*t, nx, ny, length: length + d*t, texels: [] });
    }
    length += d;
    a = b;
  }
  for (const p of path) p.u = p.length / length;
  if (motion.length && length) {
    for (const beat of motion) beat.u /= length;
    motion.push({ t: 1, u: 1 });
  }
  return { path, motion };
}
