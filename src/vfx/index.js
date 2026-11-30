import { strokeStations, createStrokeBody } from './stroke.js';
import { material } from './elements.js';
export { createStrokeBody } from './stroke.js';
export { ELEMENTS } from './elements.js';

export const BODY = {
  id: 'dimensional-slash',
  name: '月牙斩',
  en: 'CRESCENT SLASH',
  size: 128
};

const dial = (min, max, step, value) => ({ min, max, step, default: value });

export const TRAITS = [
  { id: 'afterimage', name: '残影拖尾', en: 'AfterImage', dsp: '多插头元素残影回声',
    dials: { count: dial(0, 8, 1, 3), spread: dial(0, 1, 0.01, 0.5) } },
  { id: 'glitch-tear', name: '空间故障撕裂', en: 'GlitchTear', dsp: '像素扫描切片错位',
    dials: { strength: dial(0, 1, 0.01, 0.5) } },
  { id: 'impact-frame', name: '黑白冲击帧', en: 'ImpactFrame', dsp: '撞击前真空抽空重锤',
    dials: { timing: dial(0, 900, 1, 348) } },
  { id: 'cross-flare', name: '极光星芒', en: 'CrossFlare', dsp: '星芒金属清鸣回闪',
    dials: { count: dial(0, 8, 1, 4) } }
];

export const CYCLE_MS = 1080;

// One indexed-color cel is composed back to front and submitted in one canvas write.
const SIZE = BODY.size;
const FIELD = SIZE * SIZE;
const SWATCHES = [
  '#090d16',
  // Body, from the chipped inner lip to the honed outer edge.
  '#162943', '#173e7d', '#2356bd', '#397eea', '#28addc', '#56e1ef', '#a3f8fa', '#f2ffff',
  // Two densities of blue echo.
  '#0e1c30', '#132e50', '#18507b', '#247da4', '#40adc5',
  // Embers, flame shadow, vermilion, orange, gold and incandescent yellow.
  '#261922', '#582332', '#962f27', '#da4225', '#ff782a', '#ffba46', '#ffdf78', '#fff2b0',
  // Scan-line fringes, fractured silver, and flare light.
  '#983957', '#44bad2', '#253446', '#617888', '#b9d1d7', '#fbffff', '#83edfc', '#11151d',
];
const ICE = [1, 2, 3, 4, 5, 6, 7, 8];
const ECHO = [9, 10, 10, 11, 11, 12, 13, 6];
const FAR_ECHO = [9, 9, 10, 10, 11, 11, 12, 12];
const SILVER = [29, 29, 24, 25, 26, 27, 27, 27];
const WHITE_HOT = [3, 4, 6, 7, 7, 8, 8, 8];

// Pack native-order RGBA words once. Each source pixel stays opaque.
const rgbaBytes = Uint8ClampedArray.from(SWATCHES.flatMap(hex => [
  parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16), 255,
]));
const rgba = new Uint32Array(128);
rgba.set(new Uint32Array(rgbaBytes.buffer));
const pixels = new Uint8Array(FIELD);
const row = new Uint8Array(SIZE);
const buffers = new WeakMap();
const clamp = n => Math.min(1, Math.max(0, n));
const ease = n => { const s = clamp(n); return s * s * (3 - 2 * s); };

let frameSeed = 0;
const grain = (x, y, salt = 0) => fixedGrain(x, y, salt ^ frameSeed);

function fixedGrain(x, y, salt = 0) {
  let bits = Math.imul(x + 17, 1597334677) ^ Math.imul(y + 51, 3812015801) ^ salt;
  bits = Math.imul(bits ^ (bits >>> 15), 2246822519);
  return ((bits ^ (bits >>> 13)) >>> 0) / 4294967296;
}

function dot(x, y, ink) {
  if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) pixels[y * SIZE + x] = ink;
}

// Equal-distance stations along an asymmetric hooked path. Store the closest
// station, normal distance and fixed engraving texture of each nearby texel.
function crescentStations() {
  const path = [];
  const segments = [
    [[17, 69], [38, 49], [67, 23], [86, 34]],
    [[86, 34], [102, 40], [104, 55], [99, 69]],
    [[99, 69], [95, 83], [87, 95], [69, 95]],
  ];
  let distance = 0;
  for (const [a, b, c, d] of segments) {
    for (let i = 0; i <= 120; i++) {
      const t = i / 120, s = 1 - t;
      const at = k => s ** 3 * a[k] + 3*s*s*t*b[k] + 3*s*t*t*c[k] + t**3*d[k];
      const x = at(0), y = at(1);
      const prev = path[path.length - 1];
      if (prev) {
        const step = Math.hypot(x - prev.x, y - prev.y);
        if (step < 0.001) continue;
        distance += step;
      }
      const dx = s*s*(b[0]-a[0]) + 2*s*t*(c[0]-b[0]) + t*t*(d[0]-c[0]);
      const dy = s*s*(b[1]-a[1]) + 2*s*t*(c[1]-b[1]) + t*t*(d[1]-c[1]);
      const length = Math.hypot(dx, dy);
      path.push({ x, y, nx: dy / length, ny: -dx / length, length: distance, texels: [] });
    }
  }
  for (const p of path) p.u = p.length / distance;
  return path;
}

function prepareGeometry(path, custom = false, seed = 0) {
  const distance = path[path.length - 1].length;
  const radius = custom ? 16 : 10;
  const limit = custom ? radius**2 : 110;
  const nearest = new Int32Array(FIELD);
  const squared = new Float32Array(FIELD);
  // Independent sections let the later pass of a loop paint over the earlier one.
  const section = custom ? Math.max(32, Math.ceil(path.length / 16)) : path.length;
  for (let first = 0; first < path.length; first += section) {
    squared.fill(Infinity);
    const touched = [];
    for (let i = first; i < Math.min(first + section, path.length); i++) {
      const p = path[i];
      const bottom = Math.min(127, Math.ceil(p.y)+radius), right = Math.min(127, Math.ceil(p.x)+radius);
      for (let y = Math.max(0, Math.floor(p.y)-radius); y <= bottom; y++) {
        for (let x = Math.max(0, Math.floor(p.x)-radius); x <= right; x++) {
          const delta = (x-p.x)**2 + (y-p.y)**2;
          const pos = y*SIZE+x;
          if (delta >= limit || delta >= squared[pos]) continue;
          if (squared[pos] === Infinity) touched.push(pos);
          nearest[pos] = i;
          squared[pos] = delta;
        }
      }
    }
    if (!custom) touched.sort((a,b) => a-b);
    for (const pos of touched) {
      const i = nearest[pos], p = path[i];
      const x = pos % SIZE, y = Math.floor(pos / SIZE);
      let n = (x - p.x)*p.nx + (y - p.y)*p.ny;
      if (custom) {
        // Cut the strip perpendicular to the tangent at section boundaries.
        const along = (y-p.y)*p.nx - (x-p.x)*p.ny;
        if ((i === first && along < -0.5) || (i === Math.min(first+section,path.length)-1 && along > 0.5)) continue;
        n = (n < 0 ? -1 : 1) * Math.sqrt(squared[pos]);
      }
      p.texels.push({ x, y, n, noise: fixedGrain(x, y, seed), fleck: fixedGrain(x >> 1, y >> 1, 31 ^ seed) });
    }
  }
  return { path, custom, seed, distance };
}

const crescent = prepareGeometry(crescentStations());
let strokes = new WeakMap();

function geometryFor(body) {
  if (body?.preset === 'crescent' || (body?.id === BODY.id && !body.stroke)) return crescent;
  const points = body?.stroke?.points ?? body?.points;
  if (!Array.isArray(points) || (body.version !== undefined && body.version !== 1 && !body.stroke)) return null;
  const seed = body.seed >>> 0;
  let cached = strokes.get(points);
  if (!cached || cached.seed !== seed) {
    // The app adapter may supply a cleaned pad stroke directly. Fit it once
    // using exactly the same operation as the public pointer-up helper.
    const finalized = body.stroke ? createStrokeBody(points, { seed })?.points : points;
    if (!finalized || !finalized.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
        p.x >= 0 && p.x <= 127 && p.y >= 0 && p.y <= 127)) return null;
    const { path, motion } = strokeStations(finalized);
    const geometry = path.length ? prepareGeometry(path, true, seed) : null;
    if (geometry) geometry.motion = motion;
    cached = { seed, geometry };
    strokes.set(points, cached);
  }
  return cached.geometry;
}

// Follow the player's accelerations and pauses during the attack reveal.
function travel(motion, phase) {
  if (motion.length < 2 || phase >= 1) return phase;
  let lo = 0, hi = motion.length-1;
  while (hi-lo > 1) {
    const mid = (lo+hi) >>> 1;
    if (motion[mid].t <= phase) lo = mid;
    else hi = mid;
  }
  const a = motion[lo], b = motion[hi];
  const t = b.t > a.t ? clamp((phase-a.t)/(b.t-a.t)) : 1;
  return phase*0.25 + (a.u + t*(b.u-a.u))*0.75;
}

function pose(ms, geometry, penWidth) {
  if (!geometry) return null;
  if (geometry.custom) {
    if (ms < 0 || ms >= 1050) return null;
    const collapse = ease((ms - 565) / 485);
    return {
      geometry, ms,
      start: -0.006 + 0.995 * collapse,
      end: 0.085 + 0.922 * travel(geometry.motion, ease((ms + 30)/420)),
      width: penWidth * (0.38 + 0.62 * ease(ms/240)) * (1 - 0.96*collapse),
      dx: 0, dy: 0,
    };
  }
  if (ms <= 0 || ms >= 1050) return null;
  const rise = ease(ms / 450);
  const collapse = ease((ms - 525) / 525);
  return {
    geometry,
    start: 0.095 + 0.070 * ease((ms-292)/172) + 0.805 * collapse,
    end: 0.10 + 0.62 * ease(ms / 300) + 0.275 * ease((ms-260) / 270),
    width: (0.25 + 0.75 * ease(ms / 210)) * (1 - 0.98 * collapse),
    dx: Math.round(-7 * (1-rise) + 2*collapse),
    dy: Math.round(6 * (1-rise) + 2*collapse),
    ms,
  };
}

function blade(pose, palette, echo = 0, hit = false) {
  if (!pose) return;
  const {start, end, width} = pose;
  if (end - start < 0.012) return;
  const shrink = 1 - 0.058 * echo;
  const dx = pose.dx - Math.round(echo*3), dy = pose.dy + Math.round(echo*5);
  for (const p of pose.geometry.path) {
    if (p.u <= start || p.u >= end) continue;
    const t = (p.u - start) / (end - start);
    // The left extremity is a drawn-out hairline. The forward tip hooks back
    // sharply. Both boundaries meet at a single point.
    const profile = Math.pow(Math.sin(Math.PI * t), 0.67) * (0.52 + 0.85*t);
    // The impact cel smears two broad faces across the tail and the hook.
    const contact = hit ? 3.8 * Math.sin(Math.PI*t)**0.7 * Math.cos(Math.PI*t)**2 : 0;
    const scale = pose.geometry.custom ? Math.min(1, Math.max(0.18, pose.geometry.distance/85)) : 1;
    const half = (0.28 + (7.95*width*profile + contact)*scale) * Math.max(0.24, 1 - 0.17*echo);
    const spine = scale * 1.1 * Math.sin(Math.PI * (t*1.5 - 0.24));
    for (const {x, y, n, noise, fleck} of p.texels) {
      const v = (n-spine) / half;
      if (Math.abs(v) > 1.02 || (Math.abs(v) > 0.9 && noise < 0.25)) continue;
      // Bent comb marks on the trailing edge break into individual chips
      // around the curved mirror-bright cutting face.
      const tooth = (p.length - 0.68*n + 0.016*n*n) % 2.63;
      if (t < 0.74 && v > -0.52 + t*1.74 && tooth < (hit ? 0.40 : 0.94)) continue;
      if (echo && (noise < 0.037*echo || (v < -0.28 && fleck < 0.15))) continue;
      const face = v + (noise-0.5)*0.23 + (fleck-0.5)*0.17;
      let shade = face < -0.88 ? 0 : face < -0.68 ? 2 : face < -0.30 ? 3 :
        face < 0.03 ? 4 : face < 0.44 ? 5 : face < 0.67 ? 6 : 7;
      if (noise < 0.12 && face > -0.65) shade = fleck < 0.42 ? 0 : Math.max(1, shade-3);
      if (v < -0.5 && noise < 0.06) continue;
      dot(Math.round(65+(x-65)*shrink)+dx, Math.round(68+(y-68)*shrink)+dy, palette[shade]);
    }
  }
}

function atFraction(pose, fraction) {
  const path = pose.geometry.path;
  const u = pose.start + (pose.end - pose.start)*fraction;
  let lo = 0, hi = path.length-1;
  while (lo < hi) {
    const mid = (lo+hi) >>> 1;
    if (path[mid].u < u) lo = mid+1;
    else hi = mid;
  }
  return path[lo];
}

// Narrow, leaning tongues with a dark red heel and a stepped golden center.
function fireWake(p, ms, strength, ink) {
  if (!p) return;
  const speed = 0.45 + 1.1 * ink.amount;
  const ramp = ink.ramp;
  for (let i = 0; i < 10; i++) {
    const anchor = atFraction(p, (i + 0.55)/10.5);
    const flutter = Math.sin(speed*ms/70 + 2.1*i);
    const length = Math.round((6 + 12*grain(i, 3) + 3*flutter) * strength * speed);
    const x = anchor.x + p.dx + 1.5*anchor.nx;
    const y = anchor.y + p.dy + 1.5*anchor.ny;
    for (let j = length; j > 0; j--) {
      const t = j/length;
      const px = Math.round(x - (6 + 8*grain(i, 5))*t + (1.6+flutter)*Math.sin(t*6+i)*t);
      const py = Math.round(y + 2*Math.sin(t*4) - j*0.85);
      const spread = Math.round((1-t)**0.8*(2.4+1.8*grain(i, 6)));
      for (let k = -spread; k <= spread; k++) {
        dot(px+k, py, k === -spread && spread > 1 ? ramp[1] : (Math.abs(k) <= spread/2 && t < 0.68 ? ramp[6] : ramp[3]));
      }
    }
    const age = (speed*ms/390 + grain(i, 9)) % 1;
    const ex = Math.round(x - 6 - age*(7+10*grain(i, 12)));
    const ey = Math.round(y + 2 - age*17*speed);
    if (strength > 0.25 && age < strength) {
      dot(ex, ey, age < 0.48 ? ramp[6] : ramp[3]);
      if (i % 4 === 0) dot(ex+1, ey+1, ramp[2]);
    }
  }
}

function particles(p, ms, ink) {
  if (!p || !ink || p.width < 0.14) return;
  if (ink.behavior === 'ember') {
    fireWake(p, ms, p.width, ink);
    return;
  }
  const { ramp, amount } = ink;
  const speed = 0.45 + amount*1.25;
  for (let i = 0; i < 13; i++) {
    const age = (ms*speed/510 + grain(i, 19)) % 1;
    const point = atFraction(p, (i+0.5)/13);
    const side = i%2 ? 1 : -1;
    const reach = side*(4 + age*(5+amount*16));
    let x = Math.round(point.x + p.dx + reach*point.nx);
    let y = Math.round(point.y + p.dy + reach*point.ny);
    if (age > Math.min(1, p.width+0.12)) continue;
    if (ink.behavior === 'shard') {
      // Falling beveled splinters, with a one-pixel glint on the long face.
      y += Math.round(age*age*(8+amount*12));
      const h = 2 + Math.round(3*(1-age));
      for (let j = -h; j <= h; j++) {
        const lean = x + Math.round(j*0.48);
        dot(lean,y+j,ramp[6]);
        if (Math.abs(j) < h/2) dot(lean+1,y+j,ramp[2]);
      }
    } else if (ink.behavior === 'arc') {
      // A connected, stepped discharge with a shorter secondary branch.
      const tick = Math.floor(ms*speed/64);
      const n = 5 + Math.round(amount*10);
      for (let j = 0; j < n; j++) {
        x += side;
        y += j%4 < 2 ? 1 : (grain(i, tick) < 0.5 ? -1 : 0);
        dot(x, y, ramp[j%5 ? 6 : 3]);
        if (j === 3) {
          for (let k = 1; k <= 4; k++) dot(x+side*k, y-k,ramp[3]);
        }
      }
    } else if (ink.behavior === 'spore') {
      x += Math.round(Math.sin(age*5+i)*(2+amount*4));
      y -= Math.round(age*(8+amount*16));
      const r = 1 + Math.round((1-age)*2);
      for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) {
        const dist = Math.hypot(a,b);
        if (dist >= r-1 && dist <= r+0.1) dot(x+a,y+b,ramp[a+b < 0 ? 6 : 2]);
      }
      dot(x-1,y-1,ramp[7]);
    }
  }
}

function strayChips(p, ms) {
  for (let i = 0; i < 7; i++) {
    const life = (ms/315 + fixedGrain(i, 8, p.geometry.seed)) % 1;
    if (life > p.width*0.85 || ms < 100) continue;
    const anchor = atFraction(p, 0.1 + fixedGrain(i, 13, p.geometry.seed)*0.8);
    const offset = (6 + life*6) * (i%3 === 0 ? -1 : 1);
    const x = Math.round(anchor.x + p.dx + offset*anchor.nx - life*3);
    const y = Math.round(anchor.y + p.dy + offset*anchor.ny);
    dot(x, y, life < 0.25 ? 7 : life < 0.46 ? 5 : 2);
  }
}

const TEARS = [[0.21,3,5], [0.55,2,-7], [0.69,4,7], [0.90,2,-5]];
function tear(p, ms, strength, ink) {
  if (!p || strength <= 0 || ms < 158 || ms > 793) return;
  const frame = Math.floor(ms / 65);
  for (let i = 0; i < TEARS.length; i++) {
    const [fraction, height, shift] = TEARS[i];
    const anchor = atFraction(p, fraction);
    const y0 = Math.round(anchor.y + p.dy + (frame%3-1)*2);
    const dx = Math.round(((frame+i)%4 === 0 ? -shift : shift)*strength*2);
    if (!dx) continue;
    for (let y = Math.max(0,y0); y < Math.min(SIZE,y0+Math.ceil(height*strength*2)); y++) {
      const start = y*SIZE;
      row.set(pixels.subarray(start, start+SIZE));
      pixels.fill(0, start, start+SIZE);
      for (let x = 0; x < SIZE; x++) {
        if (!row[x]) continue;
        if (y === y0 && !row[x-1]) dot(x+dx-2,y,ink?.ramp[2] ?? 22);
        if (y === y0 && !row[x+1]) dot(x+dx+2,y,ink?.ramp[5] ?? 23);
        // A missing run of pixels exposes the gap behind each displaced slice.
        if (y !== y0 || (x+frame*3)%17 > 5) dot(x+dx,y,row[x]);
      }
    }
    if ((i+frame)%2 === 0) {
      const x0 = Math.round(anchor.x+p.dx);
      for (let k = 3; k < 9 + 9*grain(i,frame); k++)
        dot(x0+Math.sign(dx)*k, y0, k < 9 ? 7 : 23);
    }
  }
}

function fractures(p, elapsed, ink) {
  // Splinters open out from the negative space at contact.
  const force = Math.sin(Math.PI * clamp((elapsed - 2)/124));
  if (!p || force <= 0.04) return;
  const center = p.geometry.custom ? atFraction(p, 0.81) : { x: 65, y: 65 };
  for (let i = 0; i < 8; i++) {
    const angle = i*Math.PI/4 + (grain(i,4)-0.5)*0.13;
    const reach = Math.round((12+8*grain(i,3))*force);
    for (let j = 0; j < reach; j++) {
      const r = 12 + j + (1-force)*4;
      const x = Math.round(center.x + Math.cos(angle)*r*1.12);
      const y = Math.round(center.y + Math.sin(angle)*r);
      dot(x, y, j < 2 ? (ink?.ramp[3] ?? 25) : 27);
      if (j > reach*0.64 && j < reach*0.90) dot(x, y+1, 26);
    }
  }
}

const STARS = [[0.14,0.67,0.2], [0.34,1.00,0], [0.57,0.67,0.13], [0.83,0.68,0.31]];
function stars(p, ms, impact, count, ink) {
  if (!p) return;
  const attack = ease((ms-120)/185);
  const release = 1-ease((ms-530)/310);
  for (let i = 0; i < count; i++) {
    const [original, scale, phase] = STARS[i%4];
    const fraction = count === 4 ? original : (i+0.5)/count;
    const point = atFraction(p, fraction);
    const x = Math.round(point.x + p.dx + point.nx*8*p.width);
    const y = Math.round(point.y + p.dy + point.ny*8*p.width);
    const flicker = 0.79 + 0.21*Math.cos((ms/320 + phase)*Math.PI*2);
    const power = attack * release * scale * (impact ? 1 : flicker);
    if (power < 0.10) continue;
    const radius = Math.ceil(17*power);
    for (let b = -radius; b <= radius; b++) {
      for (let a = -radius; a <= radius; a++) {
        const r2 = (a*a+b*b)/(radius*radius);
        const pos = (y+b)*SIZE+x+a;
        if (r2 < 1 && pixels[pos] === 0 && (a+b)%2 === 0 && grain(a,b) > 0.24+r2*0.70)
          dot(x+a, y+b, r2 < 0.15 ? 11 : r2 < 0.52 ? 10 : 9);
      }
    }
    const arms = [[1,0,39], [0,1,18], [1,1,8], [1,-1,8]];
    for (const [ax, ay, length] of arms) {
      const reach = Math.round(length*power);
      for (let j = -reach; j <= reach; j++) {
        if (x+ax*j > 124) continue;
        dot(x+ax*j, y+ay*j, Math.abs(j) < reach*0.6 ? 27 : (ink?.ramp[5] ?? (ay === 0 ? 28 : 7)));
      }
    }
    if (power > 0.48) {
      for (let b=-2; b<=2; b++)
        for (let a=-2; a<=2; a++) if (Math.abs(a)+Math.abs(b) <= 2) dot(x+a,y+b,27);
    }
  }
}

function setting(trait, name, fallback, max) {
  const value = trait?.dials?.[name] ?? trait?.params?.[name];
  return Number.isFinite(value) ? Math.max(0, Math.min(max, value)) : fallback;
}

function impactCel(negative) {
  for (let i = 0; i < FIELD; i++) {
    const value = pixels[i];
    if (!value) continue;
    const power = value >= 32 ? value%8 : value <= 8 ? value-1 : value <= 13 ? value-8 : 5;
    const x = i % SIZE, y = Math.floor(i / SIZE);
    const shard = grain((x+(y>>1))>>2, y>>1, 64);
    const split = shard < 0.11 && grain(x,y) > 0.12;
    pixels[i] = split ? (negative ? 27 : 29) : SILVER[negative ? 7-power : power];
  }
}

export function renderPreview(ctx, state = {}) {
  const started = performance.now();
  const time = Number.isFinite(state.timeMs) ? state.timeMs : 0;
  const ms = ((time % CYCLE_MS) + CYCLE_MS) % CYCLE_MS;
  const body = 'body' in state ? state.body : state.bodyId === BODY.id ? BODY : null;
  const geometry = geometryFor(body);
  frameSeed = (body?.seed ?? geometry?.seed) >>> 0;
  const w = body?.stroke?.width;
  const width = Number.isFinite(w) ? Math.max(0.6, Math.min(1.6, w)) : 1;
  const cel = time => pose(time, geometry, width);
  const p = cel(ms);
  const traits = Array.isArray(state.traits) ? state.traits : [];
  const find = id => traits.find(t => t?.id === id);
  const echo = find('afterimage'), glitch = find('glitch-tear');
  const flash = find('impact-frame'), flare = find('cross-flare');
  const tint = material(state.tint ?? state.element, 0, rgba);
  const inkFor = (trait, slot) => material(trait?.element ?? trait?.elementId, slot, rgba);
  const echoInk = inkFor(echo, 1), glitchInk = inkFor(glitch, 2);
  const flashInk = inkFor(flash, 3), flareInk = inkFor(flare, 4);
  const hitAt = flash?.dials ? 900*setting(flash,'timing',348/900,1) : setting(flash,'timing',348,900);
  const elapsed = ms - hitAt;
  const impact = !!flash && elapsed >= 0 && elapsed < 126;
  const flares = flare ? Math.round(setting(flare,'count',4,8)) : 0;
  const echoes = echo ? Math.round(setting(echo,'count',3,8)) : 0;
  pixels.fill(0);

  const spread = setting(echo,'spread',0.5,1);
  const compression = impact ? 0.4 : 1;
  const spacing = compression*(0.2+1.6*spread);
  for (let i = echoes; i > 0; i--) {
    const ghost = cel((ms-i*46*spacing+CYCLE_MS)%CYCLE_MS);
    const close = i === 1;
    const palette = close ? (echoInk?.ramp ?? (impact ? WHITE_HOT : ECHO)) : (echoInk?.dim ?? FAR_ECHO);
    const separation = i <= 3 ? i : 3 + (i-3)*0.5;
    blade(ghost, palette, separation*compression*spread*2);
  }
  if (echoes && echoInk) particles(cel(ms-52), ms, echoInk);
  if (p) {
    if (tint) particles(p, ms, tint);
    const lit = flares && ms > 170 && ms < 770;
    blade(p, tint?.ramp ?? (lit ? WHITE_HOT : ICE), 0, impact);
    if (geometry.custom && (ms < 55 || geometry.distance < 2)) {
      const tip = atFraction(p,0.5);
      dot(Math.round(tip.x), Math.round(tip.y), (tint?.ramp ?? ICE)[6]);
    }
    if (!geometry.custom && !tint && echoes && echoInk) blade(cel(ms-25), echoInk.ramp, 0.36, impact);
    if (!tint) strayChips(p, ms);
  }
  const strength = setting(glitch,'strength',0.5,1);
  if (glitch && strength > 0) {
    if (ms >= 158 && ms <= 793) particles(p, ms, glitchInk);
    tear(p, ms, strength, glitchInk);
  }
  if (impact) {
    impactCel(elapsed < 25);
    particles(p, ms, flashInk);
    fractures(p, elapsed, flashInk);
  }
  if (flares) {
    if (ms > 170 && ms < 770) particles(p, ms, flareInk);
    stars(p, ms, impact, flares, flareInk);
  }

  let buffer = buffers.get(ctx);
  if (!buffer) {
    const image = ctx.createImageData(SIZE, SIZE);
    buffer = { image, words: new Uint32Array(image.data.buffer) };
    buffers.set(ctx, buffer);
  }
  for (let i = 0; i < FIELD; i++) buffer.words[i] = rgba[pixels[i]];
  ctx.putImageData(buffer.image, 0, 0);
  return { frameMs: performance.now() - started };
}

// The graph can call this hook freely. Cels depend solely on the supplied state.
export function resetVfx() { strokes = new WeakMap(); }
