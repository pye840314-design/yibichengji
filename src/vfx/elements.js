export const ELEMENTS = [
  { id: 'fire', name: '火元素', en: 'Fire', colors: ['#e64325', '#ffb844'], behavior: 'ember', amount: 0.5 },
  { id: 'ice', name: '冰元素', en: 'Ice', colors: ['#438be9', '#8af6ff'], behavior: 'shard', amount: 0.5 },
  { id: 'lightning', name: '雷元素', en: 'Lightning', colors: ['#9060ff', '#ffe867'], behavior: 'arc', amount: 0.5 },
  { id: 'poison', name: '毒元素', en: 'Poison', colors: ['#178568', '#bcf04a'], behavior: 'spore', amount: 0.5 },
];

const base = new Map(ELEMENTS.map(element => [element.id, element]));
const unpack = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v*(1-t) + b[i]*t));
const blank = [9, 13, 22], white = [255, 255, 255];
const slots = [];
const motion = { rise: 'ember', fall: 'shard', spark: 'arc', drift: 'spore' };

// Each connected effect gets its own indexed inks. Cache by colour values so
// live editing either swatch updates even when the UI reuses its descriptor.
export function material(input, slot, rgba) {
  const e = typeof input === 'string' ? base.get(input) : input;
  if (!Array.isArray(e?.colors) || e.colors.length !== 2 ||
      !e.colors.every(s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s))) return null;
  const adapterOrder = Object.hasOwn(motion, e.behavior);
  const behavior = adapterOrder ? motion[e.behavior] : e.behavior ?? 'ember';
  const param = e.param ?? e.amount;
  const amount = Number.isFinite(param) ? Math.min(1, Math.max(0, param)) : 0.5;
  const shadow = e.colors[adapterOrder ? 1 : 0], light = e.colors[adapterOrder ? 0 : 1];
  const key = shadow + light + behavior + amount;
  if (slots[slot]?.key === key) return slots[slot];
  const a = unpack(shadow), b = unpack(light);
  // Put the two parent pigments on adjoining facets. A narrow illuminated seam
  // joins even complementary hues without averaging the whole blade to grey.
  const bridge = mix(a.map((v,i) => Math.max(v, b[i])), white, 0.13);
  const colors = [mix(blank,a,0.32), mix(blank,a,0.63), a, mix(a,bridge,0.28),
    mix(b,bridge,0.42), b, mix(b,white,0.38), mix(b,white,0.84)];
  const start = 32 + slot*16;
  const ramp = colors.map((_, i) => start+i);
  const dim = ramp.map(i => i+8);
  const bytes = Uint8Array.from([...colors, ...colors.map(c => mix(blank,c,0.46))].flatMap(c => [...c, 255]));
  rgba.set(new Uint32Array(bytes.buffer), start);
  slots[slot] = { key, ramp, dim, behavior, amount };
  return slots[slot];
}
