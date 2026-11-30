// src/share.js — share codes (copy / URL hash) and the localStorage collection.
//
// A share code carries everything needed to regenerate the same skill:
//   * the finalized stroke exactly as the engine returned it (points with x,y,t + seed)
//   * the dry-SFX patch version, so the same dry buffer can be re-synthesized
//   * every element spec used (base / fused / custom, full colours + behaviour)
//   * the trait chain with dial values, the preview tint, the name and generation
// Codes are not promised to be short. Format: "YBCJ1." + base64url(JSON).

const PREFIX = 'YBCJ1.';
export const FORMAT = { f: 'yibichengji', v: 1 };

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Points → compact integer triples [x*4, y*4, t]. */
function packPoints(points) {
  return points.map((p) => [Math.round(p.x * 4), Math.round(p.y * 4), Math.round(p.t)]);
}
function unpackPoints(arr) {
  return arr.map(([x, y, t]) => ({ x: x / 4, y: y / 4, t }));
}

export function encodeShare(payload) {
  const wire = { ...FORMAT, ...payload };
  if (wire.body?.kind === 'stroke') wire.body = { ...wire.body, points: packPoints(wire.body.points) };
  return PREFIX + b64urlEncode(JSON.stringify(wire));
}

/** @returns {{ ok: true, payload } | { ok: false, reason: string }} */
export function decodeShare(code) {
  try {
    let s = String(code ?? '').trim();
    const hashAt = s.indexOf('#s=');
    if (hashAt >= 0) s = s.slice(hashAt + 3);
    if (s.startsWith('s=')) s = s.slice(2);
    s = decodeURIComponent(s);
    if (!s.startsWith(PREFIX)) return { ok: false, reason: '不是一笔成技的分享码' };
    const wire = JSON.parse(b64urlDecode(s.slice(PREFIX.length)));
    if (wire.f !== FORMAT.f) return { ok: false, reason: '分享码格式不对' };
    if (wire.v > FORMAT.v) return { ok: false, reason: '分享码来自更新的版本' };
    const body = wire.body;
    if (!body || (body.kind !== 'stroke' && body.kind !== 'preset')) return { ok: false, reason: '分享码缺少主体' };
    if (body.kind === 'stroke') {
      if (!Array.isArray(body.points) || body.points.length < 2) return { ok: false, reason: '分享码的笔迹损坏' };
      body.points = unpackPoints(body.points);
    }
    return { ok: true, payload: wire };
  } catch {
    return { ok: false, reason: '分享码无法解析' };
  }
}

/* -------------------------------------------------------------- storage */

const KEY_COLLECTION = 'yibichengji.collection.v1';
const KEY_LIBRARY = 'yibichengji.library.v1';

function read(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** Saved skills: [{ id, name, code, thumb, at }] newest first. */
export const collection = {
  list: () => read(KEY_COLLECTION, []),
  save(entry) {
    const list = collection.list().filter((e) => e.code !== entry.code);
    list.unshift({ id: `k${Date.now().toString(36)}`, at: Date.now(), ...entry });
    write(KEY_COLLECTION, list.slice(0, 60));
    return list[0];
  },
  remove(id) {
    write(KEY_COLLECTION, collection.list().filter((e) => e.id !== id));
  }
};

/** Player library: discovered fusions, custom elements, saved traits. */
export const library = {
  get: () => read(KEY_LIBRARY, { elements: [], traits: [] }),
  set: (lib) => write(KEY_LIBRARY, lib)
};
