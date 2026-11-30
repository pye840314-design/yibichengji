// src/catalog.js — 炼成 (element fusion) table, element / trait presentation,
// and chain naming. Engine-facing shapes follow CONTRACT.md:
//   element = { colors: [shadow, light], behavior: 'ember'|'shard'|'arc'|'spore', amount: 0..1 }

import { ELEMENTS as ENGINE_ELEMENTS, TRAITS as ENGINE_TRAITS } from './vfx/index.js';

/* ---------------------------------------------------------------- elements */

export const BEHAVIORS = {
  ember: { label: '余烬上浮', range: ['缓缓上浮', '急速喷升'] },
  shard: { label: '冰晶迸落', range: ['细雪轻落', '冰棱暴坠'] },
  arc: { label: '电弧跳跃', range: ['零星电火', '狂暴雷链'] },
  spore: { label: '毒泡飘散', range: ['薄雾弥漫', '毒泡翻涌'] }
};

const BASE_META = {
  fire: { short: '火', glyph: '焰', chain: '烈焰', icon: '🔥' },
  ice: { short: '冰', glyph: '霜', chain: '寒霜', icon: '❄️' },
  lightning: { short: '雷', glyph: '雷', chain: '惊雷', icon: '⚡' },
  poison: { short: '毒', glyph: '瘴', chain: '剧毒', icon: '🧪' }
};

/** The four base elements: engine-tuned colours + app presentation. */
export const BASE_ELEMENTS = ENGINE_ELEMENTS.map((e) => ({
  id: e.id,
  name: e.name,
  en: e.en,
  colors: [...e.colors],
  behavior: e.behavior,
  amount: e.amount ?? 0.5,
  leaves: [e.id],
  origin: 'base',
  ...BASE_META[e.id]
}));
const BASE_ORDER = BASE_ELEMENTS.map((e) => e.id);

/**
 * Hand-tuned fusions keyed by the sorted set of base leaves. Colours are picked
 * so both parents stay readable (one parent's shadow + the other's light),
 * never an average that turns to mud.
 */
const FUSIONS = {
  'fire+ice': { name: '霜焰', en: 'Frostfire', colors: ['#3f7fe8', '#ff9a4a'], behavior: 'ember', amount: 0.6 },
  'fire+lightning': { name: '雷焰', en: 'Stormfire', colors: ['#d23a1e', '#fff06a'], behavior: 'arc', amount: 0.65 },
  'fire+poison': { name: '瘴焰', en: 'Blightfire', colors: ['#1d7a4a', '#ffb23a'], behavior: 'ember', amount: 0.55 },
  'ice+lightning': { name: '霜雷', en: 'Frostbolt', colors: ['#5a4ef0', '#d8fbff'], behavior: 'arc', amount: 0.5 },
  'ice+poison': { name: '寒毒', en: 'Rime Venom', colors: ['#14706a', '#b8fff0'], behavior: 'shard', amount: 0.45 },
  'lightning+poison': { name: '瘴雷', en: 'Miasma Bolt', colors: ['#6a2ee0', '#c6ff48'], behavior: 'arc', amount: 0.6 },
  'fire+ice+lightning': { name: '雷霜焰', en: 'Tri-Storm', colors: ['#3b5be6', '#ffd24a'], behavior: 'arc', amount: 0.72 },
  'fire+ice+poison': { name: '蚀霜焰', en: 'Corrode Frost', colors: ['#1f7a66', '#ffc890'], behavior: 'spore', amount: 0.55 },
  'fire+lightning+poison': { name: '瘴雷焰', en: 'Plague Storm', colors: ['#8a1f6e', '#ffe85a'], behavior: 'arc', amount: 0.78 },
  'ice+lightning+poison': { name: '寒瘴雷', en: 'Venom Gale', colors: ['#3534c0', '#c8fff0'], behavior: 'spore', amount: 0.5 },
  'fire+ice+lightning+poison': { name: '混元四象', en: 'Primal Four', colors: ['#7a22d0', '#fff2b8'], behavior: 'arc', amount: 0.88 }
};
export const FUSION_COUNT = Object.keys(FUSIONS).length;

const leafKey = (leaves) => [...new Set(leaves)].sort((a, b) => BASE_ORDER.indexOf(a) - BASE_ORDER.indexOf(b)).join('+');

export function fusionId(leaves) {
  return `fx-${leafKey(leaves).replace(/\+/g, '-')}`;
}

/**
 * Fuse two element specs. Returns a new element spec (not yet registered).
 * Table fusions for base-only leaf sets; custom elements blend by rule.
 */
export function fuse(a, b) {
  const leaves = [...new Set([...a.leaves, ...b.leaves])];
  const key = leafKey(leaves);
  const allBase = leaves.every((l) => BASE_ORDER.includes(l));
  if (leaves.length < 2) return { ok: false, reason: `${a.name}与自身相同，换一个元素试试` };
  if (allBase && FUSIONS[key]) {
    const f = FUSIONS[key];
    return {
      ok: true,
      element: { id: fusionId(leaves), ...f, colors: [...f.colors], leaves: leaves.sort((x, y) => BASE_ORDER.indexOf(x) - BASE_ORDER.indexOf(y)), origin: 'fusion', glyph: f.name.slice(-1), chain: f.name }
    };
  }
  // A custom element is involved: shadow from the dropped one, light from the target.
  const name = uniqChars(`${a.glyph}${b.glyph}`).slice(0, 4);
  const colors = [a.colors[0], b.colors[1]];
  return {
    ok: true,
    element: {
      id: `fc-${hash2(colors.join('') + key)}`,
      name: name.length > 1 ? name : `${name}·炼`,
      en: 'Fusion',
      colors,
      behavior: b.behavior,
      amount: round2((a.amount + b.amount) / 2),
      leaves: leaves.sort(),
      origin: 'fusion',
      glyph: name.slice(-1),
      chain: name
    }
  };
}

/** A hand-built element (自建元素). */
export function customElement({ name, colors, behavior, amount }) {
  const n = (name || '').trim().slice(0, 6) || '自建';
  const spec = { colors: [colors[0].toLowerCase(), colors[1].toLowerCase()], behavior, amount: round2(amount) };
  const id = `c-${hash2(n + spec.colors.join('') + behavior + spec.amount)}`;
  return { id, name: n, en: 'Custom', ...spec, leaves: [id], origin: 'custom', glyph: n.slice(-1), chain: n };
}

/** Engine descriptor for an element spec. */
export function engineElement(e) {
  return e ? { colors: e.colors, behavior: e.behavior, amount: e.amount } : null;
}

/* ------------------------------------------------------------------ traits */

const TRAIT_META = {
  afterimage: { short: '残影', icon: '👻', color: '#4fd4ff', dialLabels: { count: '残影数', spread: '扩散' } },
  'glitch-tear': { short: '裂隙', icon: '📺', color: '#36e0a6', dialLabels: { strength: '故障强度' } },
  'impact-frame': { short: '冲击', icon: '⬛', color: '#eef2f8', dialLabels: { timing: '闪帧时机' } },
  'cross-flare': { short: '星芒', icon: '💎', color: '#ffd23f', dialLabels: { count: '星芒数' } }
};

export const TRAIT_TYPES = ENGINE_TRAITS.map((t) => ({
  id: t.id,
  name: t.name,
  en: t.en,
  dsp: t.dsp,
  ...TRAIT_META[t.id],
  dials: Object.entries(t.dials ?? {}).map(([key, d]) => ({
    key,
    label: TRAIT_META[t.id]?.dialLabels?.[key] ?? key,
    min: d.min,
    max: d.max,
    step: d.step,
    default: d.default
  }))
}));
export const TRAIT_BY_ID = Object.fromEntries(TRAIT_TYPES.map((t) => [t.id, t]));

export function defaultDials(type) {
  return Object.fromEntries(TRAIT_BY_ID[type].dials.map((d) => [d.key, normDial(d, d.default)]));
}

/** Snap a dial value to its step and range (deterministic for share codes). */
export function normDial(d, v) {
  const x = Math.min(d.max, Math.max(d.min, Number(v)));
  const steps = Math.round((x - d.min) / d.step);
  const decimals = Math.max(0, Math.min(4, -Math.floor(Math.log10(d.step) + 1e-9)));
  return Number((d.min + steps * d.step).toFixed(decimals));
}

export function formatDial(type, d, v) {
  if (type === 'impact-frame' && d.key === 'timing') {
    const u = (v - d.min) / (d.max - d.min || 1);
    return u < 0.34 ? '早' : u > 0.66 ? '晚' : '中';
  }
  if (d.step >= 1) return String(v);
  return `${Math.round(((v - d.min) / (d.max - d.min || 1)) * 100)}%`;
}

/* ------------------------------------------------------------------ naming */

/** e.g. 霜焰·残影·弧光斩 ; generation 2+ adds ·二式 */
export function chainName({ element, traitShort, bodyName, gen = 0 }) {
  const parts = [element?.chain ?? null, traitShort ?? null, bodyName].filter(Boolean);
  const name = parts.join('·');
  return gen > 0 ? `${name}·${GEN_NAMES[Math.min(gen, GEN_NAMES.length - 1)]}` : name;
}
const GEN_NAMES = ['', '二式', '三式', '四式', '五式', '六式', '七式', '八式', '九式', '极式'];

/* ------------------------------------------------------------------ colour */

export function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
export function rgbToHex(rgb) {
  return `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}
/** Rotate hue (degrees) keeping lightness roughly — used by 🎲 变异. */
export function shiftHue(hex, deg) {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0;
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  h = (h * 60 + deg + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbToHex([(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255]);
}

/* ------------------------------------------------------------------- utils */

function uniqChars(s) {
  return [...new Set([...s])].join('');
}
function round2(v) {
  return Math.round(v * 100) / 100;
}
function hash2(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
