// src/app.js — 一笔成技 alpha: 画一笔 → 炼成 → 旋钮 → 命名 / 变异 → 收藏 / 分享.
// Graph stays 元素 → 特性 → 主体. Debug API on window.yibi (used by the smoke test).

import { BODY, createStrokeBody, renderPreview, CYCLE_MS } from './vfx/index.js';
import { AudioEngine } from './audio.js';
import { STROKE_PATCH } from './dsp.js';
import { GraphModel, GraphView } from './graph.js';
import { Preview } from './preview.js';
import { cleanStroke, analyzeStroke, strokeName, mutateStroke, hashOf, randomSeed, TEMPO_LABEL, rng } from './stroke.js';
import {
  BASE_ELEMENTS, BEHAVIORS, FUSION_COUNT, TRAIT_TYPES, TRAIT_BY_ID,
  fuse, customElement, engineElement, defaultDials, normDial, formatDial, chainName, shiftHue
} from './catalog.js';
import { encodeShare, decodeShare, collection, library } from './share.js';

const $ = (id) => document.getElementById(id);
const BODY_NODE = 'body';
const DEFAULT_ACCENT = '#ff5a43';

function h(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of [].concat(children)) if (c != null) n.append(c);
  return n;
}

const ui = {
  graph: $('graph'), step: $('step'), title: $('hero-title'), sub: $('hero-sub'),
  elementsList: $('elements-list'), traitsList: $('traits-list'), dex: $('dex'),
  bodyCard: $('body-card'), name: $('skill-name'), btnAutoname: $('btn-autoname'),
  pad: $('pad'), preview: $('preview'), ink: $('ink'), padHint: $('pad-hint'), badge: $('badge'),
  btnUndo: $('btn-undo'), btnPreset: $('btn-preset'), btnMutate: $('btn-mutate'), btnSave: $('btn-save'),
  waveStatus: $('wave-status'), ms: $('ms-readout'), btnPlay: $('btn-play'), waveform: $('waveform'),
  strokeInfo: $('stroke-info'), chips: $('chips'), audioHint: $('audio-hint'), toast: $('toast'),
  colCount: $('col-count'), btnCollection: $('btn-collection'), btnShare: $('btn-share'),
  panelCustom: $('panel-custom'), drawer: $('drawer'), drawerList: $('drawer-list'), shareModal: $('share-modal')
};

/* ================================================================== state */

const S = {
  body: null, // { kind, engine, name, key, gen, analysis?, sfx }
  history: [],
  elements: new Map(), // id → element spec
  traits: new Map(), // node id → { id, type, name, dials, custom }
  nameCustom: null,
  draftTint: null,
  lastTrait: null,
  lastAutoPlay: null
};

const audio = new AudioEngine();
audio.installUnlock(window);

const model = new GraphModel(BODY_NODE);
const view = new GraphView(ui.graph, model, {
  bodyNode: ui.bodyCard,
  drop: (from, to) => drop(from, to),
  onReject: (r) => r && toast(r, 'warn'),
  onCut: () => toast('已断开连线'),
  wireColor: (c) => wireColor(c),
  nodeColor: (id) => nodeColor(id)
});

const preview = new Preview({
  wrap: ui.pad,
  canvas: ui.preview,
  ink: ui.ink,
  waveCanvas: ui.waveform,
  audio,
  getState: () => engineState(),
  canDraw: () => !view.armed && !view.drag,
  onStroke: (raw) => strokeEnded(raw, 'pointer'),
  onTap: () => S.body && play('tap')
});

/* ============================================================ engine glue */

function engineState() {
  if (!S.body) return null;
  const tintId = model.tint();
  const tint = S.draftTint ?? (tintId ? S.elements.get(tintId) : null);
  return {
    body: S.body.engine,
    element: engineElement(tint),
    traits: model.bodyTraits().map((id) => {
      const t = S.traits.get(id);
      const elId = model.elementOf(id);
      return { id: t.type, element: engineElement(elId ? S.elements.get(elId) : null), params: { ...t.dials } };
    })
  };
}

/* ================================================================= bodies */

function strokeBody(engine, gen = 0) {
  const analysis = analyzeStroke(engine.points);
  const key = `stroke:p${STROKE_PATCH}:${hashOf([engine.points, engine.seed])}`;
  const locked = audio.lockStroke(key, engine);
  return { kind: 'stroke', engine, name: strokeName(analysis), key, gen, analysis, sfx: locked.params };
}

function crescentBody(gen = 0) {
  const locked = audio.lockCrescent();
  return { kind: 'preset', preset: 'crescent', engine: BODY, name: BODY.name, key: locked.key, gen, sfx: locked.params };
}

function setBody(body, { remember = true, keepName = false } = {}) {
  if (remember && S.body) S.history = [...S.history.slice(-19), S.body];
  S.body = body;
  // make the cached locked buffer current again (no re-synthesis for a known key)
  if (body.kind === 'stroke') audio.lockStroke(body.key, body.engine);
  else audio.lockCrescent();
  if (!keepName) S.nameCustom = null;
  preview.graphChanged();
  render();
}

function strokeEnded(raw, source) {
  const clean = cleanStroke(raw);
  if (!clean.ok) {
    toast(clean.reason, 'warn');
    return { ok: false, reason: clean.reason };
  }
  const engine = createStrokeBody(clean.points);
  if (!engine) {
    toast('笔画无效，再画一次', 'warn');
    return { ok: false, reason: 'engine rejected stroke' };
  }
  setBody(strokeBody(engine));
  play('stroke-end'); // 落笔即出招 — default pen colour unless a tint is wired
  toast(`成招：${S.body.name}`, 'ok');
  return { ok: true, source, key: S.body.key };
}

/* =============================================================== elements */

function addElement(spec, { persist = false, animate = true } = {}) {
  if (S.elements.has(spec.id)) return view.nodeEls.get(spec.id);
  S.elements.set(spec.id, spec);
  const removable = spec.origin !== 'base';
  const sub = `${BEHAVIORS[spec.behavior]?.label ?? spec.behavior}${spec.origin === 'fusion' ? ` · ${spec.leaves.map((l) => S.elements.get(l)?.short ?? '✦').join('+')}` : spec.origin === 'custom' ? ' · 自建' : ''}`;
  const card = h('article', {
    class: `node node-element ${animate ? 'pop-in' : ''} origin-${spec.origin}`,
    'data-kind': 'element',
    'data-testid': `node-${spec.id}`,
    style: `--c1:${spec.colors[0]};--c2:${spec.colors[1]};--c:${spec.colors[1]}`,
    tabindex: '0',
    title: '拖到元素上炼成 · 拖到预览上试色 · 拖到特性上注入'
  }, [
    h('span', { class: 'swatch', text: spec.icon ?? '' }),
    h('div', { class: 'el-main' }, [h('span', { class: 'node-name', text: spec.name }), h('span', { class: 'el-sub', text: sub })]),
    removable ? h('button', { class: 'el-del', type: 'button', title: '移除', text: '×', onclick: (e) => { e.stopPropagation(); removeElement(spec.id); } }) : null,
    h('div', { class: 'port port-out', 'data-dir': 'out' })
  ]);
  ui.elementsList.append(card);
  view.register(spec.id, card);
  model.addNode({ id: spec.id, kind: 'element' });
  if (persist) persistLibrary();
  updateDex();
  return card;
}

function removeElement(id) {
  model.removeNode(id);
  view.unregister(id);
  S.elements.delete(id);
  persistLibrary();
  updateDex();
  render();
}

function updateDex() {
  const known = [...S.elements.values()].filter((e) => e.origin === 'fusion' && e.id.startsWith('fx-')).length;
  ui.dex.textContent = `图鉴 ${known}/${FUSION_COUNT}`;
}

function doFuse(fromId, toId) {
  const a = S.elements.get(fromId), b = S.elements.get(toId);
  if (!a || !b) return { ok: false, reason: '元素不存在' };
  const res = fuse(a, b);
  if (!res.ok) {
    toast(res.reason, 'warn');
    return res;
  }
  const existed = S.elements.has(res.element.id);
  if (!existed) addElement(res.element, { persist: true });
  pulse(res.element.id);
  audio.blip('fuse');
  toast(existed ? `已炼成过：${res.element.name}` : `炼成！${a.name} + ${b.name} = ${res.element.name}`, 'fire');
  // show it straight away on the current attack
  if (S.body) model.connect(res.element.id, BODY_NODE);
  return { ok: true, id: res.element.id, name: res.element.name, existed };
}

/* ================================================================= traits */

function addTraitNode(t, { animate = false, persist = false } = {}) {
  const type = TRAIT_BY_ID[t.type];
  S.traits.set(t.id, t);
  const knobs = type.dials.map((d) => {
    const out = h('output', { text: formatDial(t.type, d, t.dials[d.key]) });
    const input = h('input', {
      type: 'range', min: d.min, max: d.max, step: d.step, value: t.dials[d.key],
      'data-dial': d.key, 'data-testid': `knob-${t.id}-${d.key}`, 'aria-label': d.label
    });
    input.addEventListener('input', () => {
      t.dials[d.key] = normDial(d, input.value);
      out.textContent = formatDial(t.type, d, t.dials[d.key]);
      if (t.custom) persistLibrary();
      render();
    });
    input.addEventListener('change', () => model.bodyTraits().includes(t.id) && play('knob'));
    return h('label', { class: 'knob no-drag' }, [h('span', { class: 'knob-label', text: d.label }), input, out]);
  });
  const saveRow = h('div', { class: 'save-row no-drag', hidden: true });
  const saveInput = h('input', { maxlength: '8', placeholder: '给它起个名字', 'data-testid': `save-name-${t.id}` });
  const saveBtn = h('button', { type: 'button', text: '保存', 'data-testid': `save-confirm-${t.id}` });
  saveRow.append(saveInput, saveBtn);
  const doSave = () => {
    const id = saveTrait(t.id, saveInput.value);
    if (id) {
      saveRow.hidden = true;
      saveInput.value = '';
    }
  };
  saveBtn.addEventListener('click', doSave);
  saveInput.addEventListener('keydown', (e) => e.key === 'Enter' && doSave());

  const card = h('article', {
    class: `node node-trait ${animate ? 'pop-in' : ''} ${t.custom ? 'is-custom' : ''}`,
    'data-kind': 'trait',
    'data-testid': `node-${t.id}`,
    style: `--c:${type.color}`,
    tabindex: '0'
  }, [
    h('div', { class: 'port port-in diamond', 'data-dir': 'in', title: '元素输入' }),
    h('header', { class: 'node-head' }, [
      h('span', { class: 'node-icon', text: type.icon }),
      h('span', { class: 'node-name', text: t.name }),
      h('span', { class: 'node-en', text: t.custom ? `${type.short} · 我的` : type.en }),
      h('button', { class: 'mini-btn', type: 'button', title: '按自己的名字保存这组旋钮', text: '存为', 'data-testid': `save-trait-${t.id}`, onclick: () => { saveRow.hidden = !saveRow.hidden; if (!saveRow.hidden) saveInput.focus(); } }),
      t.custom ? h('button', { class: 'mini-btn', type: 'button', title: '删除', text: '×', onclick: () => removeTrait(t.id) }) : null
    ]),
    h('div', { class: 'el-slot', text: '◇ 拖入元素' }),
    h('div', { class: 'knobs' }, knobs),
    saveRow,
    h('div', { class: 'port port-out', 'data-dir': 'out', title: '拖到主体' })
  ]);
  ui.traitsList.append(card);
  view.register(t.id, card);
  model.addNode({ id: t.id, kind: 'trait' });
  if (persist) persistLibrary();
  return card;
}

function setDial(nodeId, key, value) {
  const t = S.traits.get(model.resolve(nodeId));
  const d = t && TRAIT_BY_ID[t.type].dials.find((x) => x.key === key);
  if (!d) return false;
  t.dials[key] = normDial(d, value);
  const card = view.nodeEls.get(t.id);
  const input = card?.querySelector(`input[data-dial="${key}"]`);
  if (input) {
    input.value = t.dials[key];
    input.nextElementSibling.textContent = formatDial(t.type, d, t.dials[key]);
  }
  if (t.custom) persistLibrary();
  render();
  return t.dials[key];
}

function saveTrait(nodeId, name) {
  const t = S.traits.get(model.resolve(nodeId));
  const n = String(name ?? '').trim().slice(0, 8);
  if (!t) return null;
  if (!n) {
    toast('先给它起个名字', 'warn');
    return null;
  }
  const id = `st-${hashOf([t.type, n])}`;
  if (S.traits.has(id)) {
    const existing = S.traits.get(id);
    for (const [k, v] of Object.entries(t.dials)) setDial(id, k, v);
    pulse(id);
    toast(`已更新：${existing.name}`, 'ok');
    return id;
  }
  addTraitNode({ id, type: t.type, name: n, dials: { ...t.dials }, custom: true }, { animate: true, persist: true });
  pulse(id);
  toast(`已保存特性「${n}」`, 'ok');
  return id;
}

function removeTrait(id) {
  model.removeNode(id);
  view.unregister(id);
  S.traits.delete(id);
  persistLibrary();
  render();
}

/* ============================================================== wiring */

function drop(from, to) {
  const fk = model.kindOf(from), tk = model.kindOf(to);
  if (fk === 'element' && tk === 'element') return doFuse(from, to);
  if (tk === 'body' && !S.body) {
    toast('先在画板上画一笔', 'warn');
    return { ok: false };
  }
  const res = model.connect(from, to);
  if (!res.ok) toast(res.reason, 'warn');
  return res;
}

model.onChange((ev) => {
  preview.graphChanged();
  if (ev.type === 'connect') {
    if (model.kindOf(ev.to) === 'body' && model.kindOf(ev.from) === 'trait') S.lastTrait = ev.from;
    const warm = model.kindOf(ev.from) === 'element';
    audio.blip(warm ? 'warm' : 'cool');
    pulse(ev.to);
    if (S.body) play('wire');
    const fromName = model.kindOf(ev.from) === 'element' ? S.elements.get(ev.from)?.name : S.traits.get(ev.from)?.name;
    const toName = ev.to === BODY_NODE ? (model.kindOf(ev.from) === 'element' ? '预览（试色）' : '主体') : S.traits.get(ev.to)?.name;
    toast(`已接入：${fromName} → ${toName}`, warm ? 'fire' : 'ok');
  }
  if (ev.type === 'disconnect' && S.lastTrait && !model.isConnected(S.lastTrait, BODY_NODE)) S.lastTrait = model.bodyTraits().at(-1) ?? null;
  render();
});

function wireColor(c) {
  if (model.kindOf(c.from) === 'element') return S.elements.get(c.from)?.colors[1] ?? '#fff';
  const el = model.elementOf(c.from);
  if (el) return S.elements.get(el)?.colors[1] ?? '#fff';
  return TRAIT_BY_ID[S.traits.get(c.from)?.type]?.color ?? '#fff';
}

function nodeColor(id) {
  if (model.kindOf(id) === 'element') return S.elements.get(id)?.colors[1] ?? '#fff';
  return TRAIT_BY_ID[S.traits.get(id)?.type]?.color ?? DEFAULT_ACCENT;
}

/* ================================================================== play */

/** Dial values as the audio layers want them: counts raw, the rest 0..1. */
function audioDials(t) {
  const out = {};
  for (const d of TRAIT_BY_ID[t.type].dials) {
    const v = t.dials[d.key];
    out[d.key] = d.step >= 1 ? v : (v - d.min) / (d.max - d.min || 1);
  }
  return out;
}

function currentLayers() {
  if (!S.body) return [];
  const layers = [];
  const els = new Map();
  const tint = S.draftTint ?? S.elements.get(model.tint());
  if (tint) els.set(tint.id ?? 'draft', tint);
  for (const id of model.bodyTraits()) {
    const t = S.traits.get(id);
    const l = audio.traitLayer(t.type, audioDials(t));
    if (l) layers.push(l);
    const el = model.elementOf(id);
    if (el) els.set(el, S.elements.get(el));
  }
  for (const e of els.values()) {
    const l = audio.elementLayer(engineElement(e));
    if (l) layers.push(l);
  }
  return layers;
}

function play(reason = 'play') {
  if (!S.body) return null;
  const info = audio.play(currentLayers(), reason);
  preview.replay(Math.max(CYCLE_MS, (audio.bodyBuffer?.duration ?? 1) * 1000));
  ui.pad.classList.remove('flash');
  void ui.pad.offsetWidth;
  ui.pad.classList.add('flash');
  if (reason === 'stroke-end') S.lastAutoPlay = { at: performance.now(), key: S.body.key, audible: info.audible, bodyBuffer: info.bodyBuffer };
  return info;
}

/* ================================================================ naming */

function autoName() {
  if (!S.body) return '';
  const tint = S.elements.get(model.tint());
  const traits = model.bodyTraits();
  const firstEl = traits.map((id) => model.elementOf(id)).find(Boolean);
  const element = tint ?? (firstEl ? S.elements.get(firstEl) : null);
  const last = S.lastTrait && traits.includes(S.lastTrait) ? S.lastTrait : traits.at(-1);
  const t = last ? S.traits.get(last) : null;
  const traitShort = t ? (t.custom ? t.name : TRAIT_BY_ID[t.type].short) : null;
  return chainName({ element, traitShort, bodyName: S.body.name, gen: S.body.gen });
}

function currentName() {
  return S.nameCustom ?? autoName();
}

ui.name.addEventListener('input', () => {
  S.nameCustom = ui.name.value.trim() || null;
  renderHero();
  ui.btnAutoname.hidden = !S.nameCustom;
});
ui.btnAutoname.addEventListener('click', () => {
  S.nameCustom = null;
  render();
});

/* ================================================================ mutate */

function mutate() {
  if (!S.body) return null;
  const seed = randomSeed();
  const r = rng(seed);
  let next;
  if (S.body.kind === 'stroke') {
    const m = mutateStroke(S.body.engine.points, seed);
    const engine = m.ok ? createStrokeBody(m.points, { seed }) : null;
    next = engine ? strokeBody(engine, S.body.gen + 1) : null;
  }
  if (!next) next = S.body.kind === 'preset' ? crescentBody(S.body.gen + 1) : { ...S.body, gen: S.body.gen + 1 };
  // colours: a hue-nudged sibling of the current tint
  const tint = S.elements.get(model.tint());
  // dials: nudge every connected trait
  for (const id of model.bodyTraits()) {
    const t = S.traits.get(id);
    for (const d of TRAIT_BY_ID[t.type].dials) {
      const span = d.max - d.min;
      const delta = d.step >= 1 ? Math.round((r() - 0.5) * 2.4) : (r() - 0.5) * 0.3 * span;
      setDial(id, d.key, t.dials[d.key] + delta);
    }
  }
  setBody(next);
  if (tint) {
    const base = tint.mutantOf ?? tint.id;
    const src = S.elements.get(base) ?? tint;
    const deg = (r() < 0.5 ? -1 : 1) * (14 + r() * 30);
    const spec = {
      ...src,
      id: `m-${base}`,
      name: `${src.name.slice(0, 4)}·异`,
      chain: `异${src.chain ?? src.name}`,
      colors: [shiftHue(src.colors[0], deg), shiftHue(src.colors[1], deg * 0.7)],
      amount: Math.round(Math.min(1, Math.max(0, src.amount + (r() - 0.5) * 0.3)) * 100) / 100,
      origin: 'mutant',
      leaves: [`m-${base}`],
      glyph: '异',
      mutantOf: base,
      icon: '🎲'
    };
    if (S.elements.has(spec.id)) {
      S.elements.set(spec.id, spec);
      const card = view.nodeEls.get(spec.id);
      card.style.setProperty('--c1', spec.colors[0]);
      card.style.setProperty('--c2', spec.colors[1]);
      card.style.setProperty('--c', spec.colors[1]);
    } else addElement(spec);
    model.connect(spec.id, BODY_NODE);
  }
  play('mutate');
  toast(`🎲 变异：${currentName()}`, 'ok');
  return { ok: true, key: S.body.key, name: currentName() };
}

/* ========================================================== share / save */

function usedElements() {
  const ids = [];
  const tint = model.tint();
  if (tint) ids.push(tint);
  for (const t of model.bodyTraits()) {
    const e = model.elementOf(t);
    if (e && !ids.includes(e)) ids.push(e);
  }
  return ids.map((id) => {
    const e = S.elements.get(id);
    return { id: e.id, name: e.name, en: e.en ?? '', colors: [...e.colors], behavior: e.behavior, amount: e.amount, leaves: [...e.leaves], origin: e.origin, glyph: e.glyph ?? '', chain: e.chain ?? e.name, icon: e.icon ?? '' };
  });
}

function sharePayload() {
  if (!S.body) return null;
  const b = S.body;
  const body = b.kind === 'stroke'
    ? { kind: 'stroke', version: b.engine.version, points: b.engine.points.map((p) => ({ x: p.x, y: p.y, t: p.t })), seed: b.engine.seed, sfxPatch: STROKE_PATCH, gen: b.gen }
    : { kind: 'preset', preset: 'crescent', gen: b.gen };
  return {
    name: currentName(),
    nameCustom: !!S.nameCustom,
    body,
    elements: usedElements(),
    tint: model.tint(),
    traits: model.bodyTraits().map((id) => {
      const t = S.traits.get(id);
      return { node: id, type: t.type, name: t.name, custom: !!t.custom, dials: { ...t.dials }, element: model.elementOf(id) };
    })
  };
}

function exportShare() {
  const p = sharePayload();
  return p ? encodeShare(p) : null;
}

function importShare(code, { quiet = false } = {}) {
  const dec = decodeShare(code);
  if (!dec.ok) {
    if (!quiet) toast(dec.reason, 'warn');
    return dec;
  }
  const p = dec.payload;
  let body;
  if (p.body.kind === 'stroke') {
    if (p.body.sfxPatch > STROKE_PATCH) return { ok: false, reason: '分享码的干声版本更新，请升级' };
    const engine = createStrokeBody(p.body.points, { seed: p.body.seed });
    if (!engine) return { ok: false, reason: '笔迹无法还原' };
    body = strokeBody(engine, p.body.gen ?? 0);
  } else body = crescentBody(p.body.gen ?? 0);

  for (const e of p.elements ?? []) {
    if (!S.elements.has(e.id)) addElement({ ...e }, { persist: e.origin !== 'mutant' });
    else if (e.origin === 'mutant' || e.origin === 'custom') S.elements.set(e.id, { ...S.elements.get(e.id), ...e });
  }
  const conns = [];
  for (const t of p.traits ?? []) {
    if (!TRAIT_BY_ID[t.type]) continue;
    let id = t.custom ? t.node : t.type;
    if (t.custom && !S.traits.has(id)) addTraitNode({ id, type: t.type, name: t.name, dials: { ...defaultDials(t.type) }, custom: true }, { persist: true });
    for (const [k, v] of Object.entries(t.dials ?? {})) setDial(id, k, v);
    conns.push({ from: id, to: BODY_NODE });
    if (t.element && S.elements.has(t.element)) conns.push({ from: t.element, to: id });
  }
  if (p.tint && S.elements.has(p.tint)) conns.push({ from: p.tint, to: BODY_NODE });
  setBody(body);
  S.lastTrait = conns.filter((c) => c.to === BODY_NODE && model.kindOf(c.from) === 'trait').at(-1)?.from ?? null;
  model.setConnections(conns);
  S.nameCustom = p.nameCustom ? p.name : null;
  render();
  play('import');
  if (!quiet) toast(`已还原：${currentName()}`, 'ok');
  return { ok: true, name: currentName(), key: S.body.key };
}

function thumbnail() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  try {
    const st = engineState();
    renderPreview(ctx, { ...st, timeMs: CYCLE_MS * 0.42 });
  } catch {
    /* thumbnail is cosmetic */
  }
  return c.toDataURL('image/png');
}

function saveToCollection() {
  const code = exportShare();
  if (!code) return null;
  const entry = collection.save({ name: currentName(), code, thumb: thumbnail() });
  refreshCollection();
  toast(`⭐ 已收藏：${entry.name}`, 'ok');
  return entry.id;
}

function refreshCollection() {
  const list = collection.list();
  ui.colCount.textContent = String(list.length);
  ui.drawerList.replaceChildren(
    ...(list.length
      ? list.map((e) =>
          h('div', { class: 'drawer-item', 'data-testid': 'collection-item' }, [
            h('img', { src: e.thumb, alt: '', width: '64', height: '64' }),
            h('div', { class: 'drawer-meta' }, [h('b', { text: e.name }), h('small', { text: new Date(e.at).toLocaleString('zh-CN', { hour12: false }) })]),
            h('button', { class: 'pill-btn', type: 'button', text: '载入', onclick: () => { importShare(e.code); ui.drawer.hidden = true; } }),
            h('button', { class: 'icon-btn', type: 'button', text: '×', title: '删除', onclick: () => { collection.remove(e.id); refreshCollection(); } })
          ])
        )
      : [h('p', { class: 'panel-tip', text: '还没有收藏。画一招后点 ⭐ 收藏。' })])
  );
}

function persistLibrary() {
  library.set({
    elements: [...S.elements.values()].filter((e) => e.origin === 'fusion' || e.origin === 'custom'),
    traits: [...S.traits.values()].filter((t) => t.custom)
  });
}

/* ======================================================= 自建元素 panel */

const custom = { behavior: 'ember' };
const behaviorSeg = $('custom-behavior');
for (const [key, b] of Object.entries(BEHAVIORS)) {
  behaviorSeg.append(h('button', { type: 'button', class: 'seg-btn', 'data-b': key, 'data-testid': `custom-behavior-${key}`, text: b.label, onclick: () => { custom.behavior = key; syncCustom(); } }));
}

function customDraft() {
  return customElement({
    name: $('custom-name').value || '自建',
    colors: [$('custom-c0').value, $('custom-c1').value],
    behavior: custom.behavior,
    amount: Number($('custom-amount').value)
  });
}

function syncCustom() {
  for (const b of behaviorSeg.children) b.classList.toggle('is-on', b.dataset.b === custom.behavior);
  const [lo, hi] = BEHAVIORS[custom.behavior].range;
  $('custom-lo').textContent = lo;
  $('custom-hi').textContent = hi;
  $('custom-amount-label').textContent = `行为强度 · ${lo} ⟷ ${hi}`;
  $('custom-swatch').style.background = `linear-gradient(135deg, ${$('custom-c0').value}, ${$('custom-c1').value})`;
  S.draftTint = ui.panelCustom.hidden ? null : customDraft();
  render();
}

function openCustom(open = true) {
  ui.panelCustom.hidden = !open;
  if (open && !$('custom-name').value) $('custom-name').value = `自建${'岚霞曜魄烬澜'[Math.floor(Math.random() * 6)]}`;
  syncCustom();
}

function createCustomElement(opts) {
  const spec = opts ? customElement(opts) : customDraft();
  if (!S.elements.has(spec.id)) addElement(spec, { persist: true });
  pulse(spec.id);
  S.draftTint = null;
  ui.panelCustom.hidden = true;
  toast(`炼成自建元素：${spec.name}`, 'fire');
  if (S.body) model.connect(spec.id, BODY_NODE);
  render();
  return spec.id;
}

$('btn-custom-element').addEventListener('click', () => openCustom(ui.panelCustom.hidden));
$('custom-close').addEventListener('click', () => openCustom(false));
$('custom-create').addEventListener('click', () => createCustomElement());
for (const id of ['custom-c0', 'custom-c1', 'custom-amount', 'custom-name']) $(id).addEventListener('input', syncCustom);
$('custom-amount').addEventListener('change', () => S.body && play('draft'));

/* ================================================================ render */

function accent() {
  const tint = S.draftTint ?? S.elements.get(model.tint());
  if (tint) return tint.colors[1];
  const traits = model.bodyTraits();
  const el = traits.map((id) => model.elementOf(id)).find(Boolean);
  if (el) return S.elements.get(el).colors[1];
  if (traits.length) return TRAIT_BY_ID[S.traits.get(S.lastTrait ?? traits.at(-1))?.type]?.color ?? DEFAULT_ACCENT;
  return S.body ? '#8fe8ff' : DEFAULT_ACCENT;
}

function renderHero() {
  const n = model.bodyTraits().length;
  if (!S.body) {
    ui.step.textContent = '第一步 · 画一笔';
    ui.title.textContent = '画一笔，成一技';
    ui.sub.textContent = '在画板上按住划一笔 —— 笔势即招式，笔速即声音';
  } else if (!n && !model.tint()) {
    ui.step.textContent = '第二步 · 试色与炼成';
    ui.title.textContent = currentName();
    ui.sub.textContent = '把元素拖到预览上试色 · 元素拖到元素上炼成 · 特性接入主体';
  } else {
    ui.step.textContent = '第三步 · 旋钮调招';
    ui.title.textContent = currentName();
    ui.sub.textContent = `主体干声已锁定 · 叠加 ${currentLayers().length} 层音画 · 🎲 变异出姐妹招`;
  }
}

function render() {
  const a = accent();
  document.documentElement.style.setProperty('--accent', a);
  preview.setAccent(a);
  preview.penColor = a;
  const has = !!S.body;
  const n = model.bodyTraits().length;
  const tint = S.draftTint ?? S.elements.get(model.tint());
  ui.graph.dataset.state = !has ? 'blank' : n || tint ? 'live' : 'dry';
  ui.padHint.hidden = has;
  ui.btnUndo.disabled = !S.history.length;
  ui.btnMutate.disabled = !has;
  ui.btnSave.disabled = !has;
  ui.btnPlay.disabled = !has;
  if (document.activeElement !== ui.name) ui.name.value = has ? currentName() : '';
  ui.btnAutoname.hidden = !S.nameCustom;

  if (!has) ui.badge.textContent = '画板 · 128×128';
  else if (n) ui.badge.textContent = `LIVE · +${n} 特效${tint ? ` · ${tint.name}` : ''}`;
  else if (tint) ui.badge.textContent = `试色 · ${tint.name}`;
  else ui.badge.textContent = 'DRY · 主体干声';
  ui.badge.classList.toggle('is-live', has && (n > 0 || !!tint));

  if (!has) ui.strokeInfo.textContent = '还没有笔迹 —— 画一笔，系统据笔速 / 笔长 / 折角合成主体干声并锁定';
  else if (S.body.kind === 'preset') ui.strokeInfo.textContent = '预设 · 月牙斩 · 原版干声（三连破空斩 + 空间裂口重击）';
  else {
    const p = S.body.sfx;
    ui.strokeInfo.textContent = `笔长 ${Math.round(p.lengthPx)}px · 笔时 ${p.durationMs}ms · ${TEMPO_LABEL[S.body.analysis.tempo]} · 折角 ${p.corners.length} · 种子 ${(S.body.engine.seed >>> 0).toString(16)}`;
  }
  renderHero();
  renderChips();
  renderLive();
}

function renderLive() {
  ui.ms.textContent = S.body ? `⚡ ${preview.avgFrameMs >= 10 ? preview.avgFrameMs.toFixed(0) : preview.avgFrameMs.toFixed(2)}ms · 实时渲染` : '⚡ --';
  let status;
  if (!S.body) status = '待命 · 画一笔即出招';
  else if (!audio.unlocked) status = '待命 · 轻触解锁音频';
  else if (preview.isPlaying) status = `监听中 · 主体${currentLayers().length ? ` + ${currentLayers().length} 层` : '干声'}`;
  else status = '待命 · 点预览重放';
  if (ui.waveStatus.textContent !== status) ui.waveStatus.textContent = status;
  ui.bodyCard.classList.toggle('is-playing', preview.isPlaying);
  ui.audioHint.classList.toggle('is-hidden', audio.unlocked);
}

function renderChips() {
  ui.chips.replaceChildren();
  const tintId = model.tint();
  const traits = model.bodyTraits();
  if (!S.body || (!tintId && !traits.length)) {
    ui.chips.append(h('span', { class: 'chip chip-empty', text: S.body ? '◇ 招式链为空 · 拖元素到预览 / 拖特性到左侧端口' : '◇ 画一笔后开始组合' }));
    return;
  }
  if (tintId) {
    const e = S.elements.get(tintId);
    ui.chips.append(h('button', { class: 'chip no-drag', type: 'button', style: `--c:${e.colors[1]}`, 'data-chip': tintId, title: '点击移除试色', onclick: () => model.disconnect(tintId, BODY_NODE) }, [`🎨 ${e.name}`, h('span', { class: 'chip-x', text: '×' })]));
  }
  for (const id of traits) {
    const t = S.traits.get(id);
    const el = model.elementOf(id);
    const e = el ? S.elements.get(el) : null;
    ui.chips.append(h('button', { class: 'chip no-drag', type: 'button', style: `--c:${e ? e.colors[1] : TRAIT_BY_ID[t.type].color}`, 'data-chip': id, title: '点击断开', onclick: () => model.disconnect(id, BODY_NODE) }, [`${TRAIT_BY_ID[t.type].icon} ${e ? `${e.name}·` : ''}${t.custom ? t.name : TRAIT_BY_ID[t.type].short}`, h('span', { class: 'chip-x', text: '×' })]));
  }
}

let toastTimer = 0;
function toast(text, tone = 'info') {
  ui.toast.textContent = text;
  ui.toast.dataset.tone = tone;
  ui.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('is-on'), 2400);
}

function pulse(id) {
  const card = view.nodeEls.get(id);
  if (!card) return;
  card.classList.remove('pulse');
  void card.offsetWidth;
  card.classList.add('pulse');
  card.scrollIntoView?.({ block: 'nearest' });
}

/* ================================================================ events */

ui.btnPlay.addEventListener('click', () => play('button'));
ui.btnPreset.addEventListener('click', () => {
  setBody(crescentBody());
  play('preset');
  toast('预设：月牙斩（v1 原版外观与干声）', 'ok');
});
ui.btnMutate.addEventListener('click', () => mutate());
ui.btnUndo.addEventListener('click', () => undo());
ui.btnSave.addEventListener('click', () => saveToCollection());
ui.btnCollection.addEventListener('click', () => {
  refreshCollection();
  ui.drawer.hidden = !ui.drawer.hidden;
});
$('drawer-close').addEventListener('click', () => (ui.drawer.hidden = true));
ui.btnShare.addEventListener('click', () => openShare());
$('share-close').addEventListener('click', () => (ui.shareModal.hidden = true));
ui.shareModal.addEventListener('click', (e) => e.target === ui.shareModal && (ui.shareModal.hidden = true));
$('share-copy').addEventListener('click', () => copy($('share-code').value, '分享码已复制'));
$('share-link').addEventListener('click', () => copy(shareLink($('share-code').value), '链接已复制'));
$('share-import').addEventListener('click', () => {
  const r = importShare($('share-input').value);
  if (r.ok) ui.shareModal.hidden = true;
});

function undo() {
  const prev = S.history.pop();
  if (!prev) return null;
  setBody(prev, { remember: false });
  play('undo');
  return prev.key;
}

function openShare() {
  const code = exportShare();
  $('share-code').value = code ?? '（先画一笔，才有可分享的招式）';
  ui.shareModal.hidden = false;
}

function shareLink(code) {
  return `${location.href.split('#')[0]}#s=${code}`;
}

async function copy(text, msg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(msg, 'ok');
  } catch {
    const ta = $('share-code');
    ta.select();
    toast('请手动复制（已选中）', 'warn');
  }
}

document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.target.closest('input, textarea, button')) {
    e.preventDefault();
    play('key');
  }
});
audio.onChange(() => renderLive());
new ResizeObserver(() => view.drawWires()).observe(ui.graph);
for (const list of [ui.elementsList, ui.traitsList]) list.addEventListener('scroll', () => view.drawWires(), { passive: true });

let lastLive = 0;
preview.onFrame = (now) => {
  view.drawWires();
  if (now - lastLive > 200) {
    lastLive = now;
    renderLive();
  }
};

/* ================================================================== boot */

for (const e of BASE_ELEMENTS) addElement(e, { animate: false });
for (const t of TRAIT_TYPES) addTraitNode({ id: t.id, type: t.id, name: t.name, dials: defaultDials(t.id), custom: false });
const lib = library.get();
for (const e of lib.elements ?? []) if (e?.id && Array.isArray(e.colors)) addElement(e, { animate: false });
for (const t of lib.traits ?? []) if (t?.id && TRAIT_BY_ID[t.type]) addTraitNode({ ...t, dials: { ...defaultDials(t.type), ...t.dials }, custom: true });
refreshCollection();
render();
preview.start();

function bootFromHash() {
  const m = location.hash.match(/s=([^&]+)/);
  if (m) importShare(m[1]);
}
bootFromHash();
window.addEventListener('hashchange', bootFromHash);

/* ============================================================== debug API */

window.yibi = {
  version: 'alpha',
  get ready() {
    return true;
  },
  get frames() {
    return preview.frames;
  },
  get vfxErrors() {
    return [...preview.errors];
  },
  get audioUnlocked() {
    return audio.unlocked;
  },
  get audioState() {
    return audio.state;
  },
  unlockAudio: () => audio.unlock(),
  /** Feed raw pad samples [{x,y,t}] through the same pipeline as a real pen. */
  drawStroke: (points) => strokeEnded(points, 'api'),
  loadPreset: () => (setBody(crescentBody()), play('preset'), S.body.key),
  mutate,
  undo,
  fuse: doFuse,
  createElement: (opts) => createCustomElement(opts),
  openCustom: (open = true) => openCustom(open),
  connect: (from, to) => drop(model.resolve(from), model.resolve(to)),
  disconnect: (from, to) => model.disconnect(from, to),
  clearConnections: () => model.clear(),
  setDial,
  saveTrait,
  exportShare,
  importShare,
  sharePayload,
  rename: (name) => ((S.nameCustom = String(name).trim() || null), render(), currentName()),
  getName: currentName,
  autoName,
  getBody: () =>
    S.body && {
      kind: S.body.kind,
      key: S.body.key,
      name: S.body.name,
      gen: S.body.gen,
      points: S.body.engine.points?.map((p) => ({ ...p })) ?? null,
      seed: S.body.engine.seed ?? null,
      sfxParams: S.body.sfx,
      tempo: S.body.analysis?.tempo ?? null
    },
  getBodyBuffer: () => audio.bodyBuffer,
  getBodyChecksum: () => audio.current?.checksum ?? null,
  verifyBodyChecksum: () => audio.verifyChecksum(),
  getAudioDebug: () => ({
    state: audio.state,
    playCount: audio.playCount,
    lastPlay: audio.lastPlay && { ...audio.lastPlay, bodyBuffer: undefined, usedCurrentBodyBuffer: audio.lastPlay.bodyBuffer === audio.bodyBuffer },
    lastAutoPlay: S.lastAutoPlay && { ...S.lastAutoPlay, bodyBuffer: undefined, usedCurrentBodyBuffer: S.lastAutoPlay.bodyBuffer === audio.bodyBuffer },
    lockedBodies: audio.bodies.size
  }),
  getGraph: () => model.toJSON(),
  getElements: () => [...S.elements.values()].map((e) => ({ ...e })),
  getTraits: () => [...S.traits.values()].map((t) => ({ ...t, dials: { ...t.dials } })),
  getEngineState: () => engineState(),
  play,
  getLastFrameMs: () => preview.lastFrameMs,
  getAvgFrameMs: () => preview.avgFrameMs,
  freeze: (t) => (t == null ? preview.unfreeze() : preview.freeze(t)),
  cycleMs: CYCLE_MS,
  saveToCollection,
  listCollection: () => collection.list().map(({ thumb, ...e }) => e),
  loadFromCollection: (id) => {
    const e = collection.list().find((x) => x.id === id);
    return e ? importShare(e.code) : { ok: false };
  }
};
