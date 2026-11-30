// scripts/smoke-alpha.mjs — headless smoke for 一笔成技 alpha (system Chrome via playwright-core).
//
//   npm run smoke   (packs yibichengji-alpha.html first, then runs this)
//
// Runs the dev build (http) and the packed file (file://), desktop mouse + tablet touch.
// Also compares the 「月牙斩」 preset against the FROZEN v1 build skill-fx-v1.html (read-only).
// Writes logs/smoke-alpha.log and screenshots-alpha/*.png. Exit 0 only if every check passes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'screenshots-alpha');
const LOG = path.join(ROOT, 'logs', 'smoke-alpha.log');
const PACKED = path.join(ROOT, 'yibichengji-alpha.html');
const V1 = path.join(ROOT, 'skill-fx-v1.html');
const V1_SHA = 'bd18c14b34f5dd01967868c5e54668124cae8b786d2abf53b029f8ee5ed132f2';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(SHOTS, { recursive: true });

const lines = [];
const checks = [];
function log(...a) {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  lines.push(s);
  console.log(s);
}
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok });
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  return !!ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/* ------------------------------------------------------------ fixtures */

/** An arc drawn left-bottom → top-right in pad space (0..1), with timing. */
function arcFixture(durationMs = 520, steps = 34) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const u = i / steps;
    return { x: 0.18 + 0.62 * u, y: 0.78 - 0.55 * Math.sin((u * Math.PI) / 1.35), t: u * durationMs };
  });
}
/** A zigzag on the left half. */
function zigzagFixture(durationMs = 700) {
  const pts = [[0.12, 0.2], [0.38, 0.38], [0.14, 0.55], [0.4, 0.72], [0.16, 0.9]];
  const out = [];
  for (let s = 0; s < pts.length - 1; s++) {
    for (let k = 0; k < 8; k++) {
      const u = k / 8;
      out.push({ x: pts[s][0] + (pts[s + 1][0] - pts[s][0]) * u, y: pts[s][1] + (pts[s + 1][1] - pts[s][1]) * u, t: ((s + u) / (pts.length - 1)) * durationMs });
    }
  }
  out.push({ x: 0.16, y: 0.9, t: durationMs });
  return out;
}
const toPad = (fix) => fix.map((p) => ({ x: p.x * 128, y: p.y * 128, t: p.t }));

/* ---------------------------------------------------------- page helpers */

function watch(page, label) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`[${label}] pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${label}] console.error: ${m.text()}`));
  return errors;
}

async function boot(page, url) {
  await page.goto(url);
  await page.waitForFunction(() => window.yibi?.ready && window.yibi.frames > 3, null, { timeout: 15000 });
}

/** Freeze at loop times; returns per-frame stats and the union lit mask stats vs a stroke polyline. */
async function probe(page, { points = null, keep = false } = {}) {
  return page.evaluate(
    ({ points, keep }) => {
      const cv = document.querySelector('[data-testid=preview]');
      const ctx = cv.getContext('2d');
      const N = 24;
      const frames = [];
      const union = new Uint8Array(128 * 128);
      let warm = 0, cool = 0, lit = 0, white = 0;
      for (let f = 0; f < N; f++) {
        window.yibi.freeze((f * window.yibi.cycleMs) / N);
        const d = ctx.getImageData(0, 0, 128, 128).data;
        let fl = 0;
        for (let i = 0, p = 0; i < d.length; i += 4, p++) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          if (0.299 * r + 0.587 * g + 0.114 * b < 50) continue;
          union[p] = 1;
          fl++;
          if (r >= 150 && r > b + 50) warm++;
          if (b >= 150 && b > r + 40) cool++;
          if (r > 225 && g > 225 && b > 225) white++;
        }
        lit += fl;
        frames.push(keep ? Array.from(d) : fl);
      }
      window.yibi.freeze(null);
      const out = { lit, warm, cool, white, frames };
      if (points) {
        const segDist = (x, y) => {
          let best = Infinity;
          for (let i = 1; i < points.length; i++) {
            const a = points[i - 1], b = points[i];
            const vx = b.x - a.x, vy = b.y - a.y;
            const L = vx * vx + vy * vy || 1;
            const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / L));
            best = Math.min(best, Math.hypot(x - a.x - vx * t, y - a.y - vy * t));
          }
          return best;
        };
        let near = 0, total = 0, cx = 0, cy = 0;
        for (let p = 0; p < union.length; p++) {
          if (!union[p]) continue;
          const x = p % 128 + 0.5, y = Math.floor(p / 128) + 0.5;
          total++;
          cx += x;
          cy += y;
          if (segDist(x, y) <= 12) near++;
        }
        let covered = 0;
        for (const q of points) {
          let hit = false;
          for (let dy = -5; dy <= 5 && !hit; dy++)
            for (let dx = -5; dx <= 5 && !hit; dx++) {
              const x = Math.round(q.x) + dx, y = Math.round(q.y) + dy;
              if (x >= 0 && y >= 0 && x < 128 && y < 128 && union[y * 128 + x]) hit = true;
            }
          if (hit) covered++;
        }
        out.nearFrac = total ? near / total : 0;
        out.coverage = covered / points.length;
        out.centroid = total ? [cx / total, cy / total] : null;
        out.unionLit = total;
      }
      return out;
    },
    { points, keep }
  );
}

function diffFrames(a, b) {
  let n = 0;
  for (let f = 0; f < a.length; f++) {
    for (let i = 0; i < a[f].length; i += 4) {
      if (Math.abs(a[f][i] - b[f][i]) + Math.abs(a[f][i + 1] - b[f][i + 1]) + Math.abs(a[f][i + 2] - b[f][i + 2]) > 45) n++;
    }
  }
  return n;
}

async function shot(page, name, freezeFrac = null) {
  if (freezeFrac != null) await page.evaluate((f) => window.yibi.freeze(window.yibi.cycleMs * f), freezeFrac);
  await sleep(150);
  await page.screenshot({ path: path.join(SHOTS, name) });
  if (freezeFrac != null) await page.evaluate(() => window.yibi.freeze(null));
  log(`  📸 screenshots-alpha/${name}`);
}

async function center(page, sel) {
  const b = await page.locator(sel).first().boundingBox();
  if (!b) throw new Error(`no box for ${sel}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Real mouse stroke on the pad from a 0..1 fixture (respecting its timing). */
async function mouseStroke(page, fix) {
  const box = await page.locator('[data-testid=pad]').boundingBox();
  const at = (p) => ({ x: box.x + p.x * box.width, y: box.y + p.y * box.height });
  const a = at(fix[0]);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  let last = fix[0].t;
  for (const p of fix.slice(1)) {
    const q = at(p);
    await sleep(Math.max(0, p.t - last));
    last = p.t;
    await page.mouse.move(q.x, q.y);
  }
  await page.mouse.up();
  await sleep(120);
}

async function mouseDrag(page, fromSel, toSel) {
  const a = await center(page, fromSel);
  const b = await center(page, toSel);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 14; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 14, a.y + ((b.y - a.y) * i) / 14 + Math.sin((i / 14) * Math.PI) * 20);
  await page.mouse.up();
  await sleep(160);
}

async function touchPath(cdp, pts) {
  const tp = (p) => [{ x: p.x, y: p.y, id: 1, radiusX: 5, radiusY: 5, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: tp(pts[0]) });
  for (const p of pts.slice(1)) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: tp(p) });
    await sleep(14);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(160);
}

/** Click a range input at a value (real pointer on the track). */
async function setRange(page, sel, value) {
  const box = await page.locator(sel).boundingBox();
  const { min, max } = await page.locator(sel).evaluate((el) => ({ min: Number(el.min), max: Number(el.max) }));
  const thumb = 8; // half thumb width
  const u = (value - min) / (max - min);
  await page.mouse.click(box.x + thumb + u * (box.width - 2 * thumb), box.y + box.height / 2);
  await sleep(120);
}

/* ======================================================== 月牙斩 regression */

async function crescentFramesV1(browser) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(pathToFileURL(V1).href);
  await page.waitForFunction(() => window.skillFx?.ready && window.skillFx.frames > 3, null, { timeout: 15000 });
  const frames = await page.evaluate(() => {
    const cv = document.querySelector('[data-testid=preview]');
    const ctx = cv.getContext('2d');
    const out = [];
    for (let f = 0; f < 18; f++) {
      window.skillFx.freeze(f * 60);
      out.push(Array.from(ctx.getImageData(0, 0, 128, 128).data));
    }
    return out;
  });
  await page.close();
  return frames;
}

async function crescentFramesAlpha(page) {
  return page.evaluate(() => {
    window.yibi.loadPreset();
    window.yibi.clearConnections();
    const cv = document.querySelector('[data-testid=preview]');
    const ctx = cv.getContext('2d');
    const out = [];
    for (let f = 0; f < 18; f++) {
      window.yibi.freeze(f * 60);
      out.push(Array.from(ctx.getImageData(0, 0, 128, 128).data));
    }
    window.yibi.freeze(null);
    return out;
  });
}

function exactMatch(a, b) {
  let same = 0, total = 0;
  for (let f = 0; f < a.length; f++)
    for (let i = 0; i < a[f].length; i += 4) {
      total++;
      if (a[f][i] === b[f][i] && a[f][i + 1] === b[f][i + 1] && a[f][i + 2] === b[f][i + 2]) same++;
    }
  return same / total;
}

/* ============================================================ desktop run */

async function desktopRun(browser, url, label, v1Frames, full) {
  log(`\n=== ${label}: ${url} @ 1920×1080 (mouse) ===`);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const errors = watch(page, label);
  await boot(page, url);
  const S = (name) => (full ? name : null);

  // 1) blank 画一笔
  const blank = await page.evaluate(() => ({ body: window.yibi.getBody(), title: document.getElementById('hero-title').textContent }));
  check(`${label}: opens on a blank pad (no body)`, blank.body === null);
  check(`${label}: 「画一笔」 hint visible`, (await page.locator('[data-testid=pad-hint]').isVisible()) && (await page.locator('[data-testid=pad-hint]').innerText()).includes('画一笔'));
  check(`${label}: does not open on 次元斩击 / 月牙斩`, !/次元斩击|月牙斩/.test(blank.title + (await page.locator('[data-testid=skill-name]').inputValue())), blank.title);
  if (S(1)) await shot(page, '01-blank-draw-hint.png');

  // 2) a real mouse stroke → body + auto-play
  await mouseStroke(page, arcFixture(520));
  const b1 = await page.evaluate(() => window.yibi.getBody());
  check(`${label}: mouse stroke creates a stroke body`, b1?.kind === 'stroke' && b1.points.length >= 8, b1 && { name: b1.name, pts: b1.points.length });
  const ap = await page.evaluate(() => window.yibi.getAudioDebug());
  check(`${label}: stroke end auto-plays the attack (audible, locked buffer)`, ap.lastAutoPlay?.key === b1.key && ap.lastAutoPlay.audible && ap.lastAutoPlay.usedCurrentBodyBuffer && ap.lastPlay.reason === 'stroke-end', ap);
  check(`${label}: audio unlocked by the first pointerdown`, ap.state === 'running', ap.state);
  const pAlong = await probe(page, { points: b1.points });
  log('  stroke pixels', { lit: pAlong.lit, nearFrac: pAlong.nearFrac.toFixed(3), coverage: pAlong.coverage.toFixed(3), centroid: pAlong.centroid });
  check(`${label}: drawn stroke produces pixels along the stroke`, pAlong.unionLit > 250 && pAlong.nearFrac > 0.8 && pAlong.coverage > 0.8, { nearFrac: pAlong.nearFrac, coverage: pAlong.coverage, lit: pAlong.unionLit });
  check(`${label}: auto-name from the stroke`, /斩|刺|轮/.test(await page.locator('[data-testid=skill-name]').inputValue()), await page.locator('[data-testid=skill-name]').inputValue());
  if (S(1)) await shot(page, '02-stroke-playing.png', 0.42);

  // a different stroke → pixels follow it
  const zz = await page.evaluate((pts) => (window.yibi.drawStroke(pts), window.yibi.getBody()), toPad(zigzagFixture()));
  const pZ = await probe(page, { points: zz.points });
  check(`${label}: a different stroke moves the pixels with it`, pZ.nearFrac > 0.75 && pZ.coverage > 0.75 && pZ.centroid[0] < pAlong.centroid[0] - 15, { nearFrac: pZ.nearFrac, coverage: pZ.coverage, centroidX: [pAlong.centroid[0], pZ.centroid[0]].map((v) => v.toFixed(1)) });
  await page.evaluate(() => window.yibi.undo());
  check(`${label}: ↶ 上一笔 restores the previous body`, (await page.evaluate(() => window.yibi.getBody().key)) === b1.key);

  // fast vs slow: same arc, different timing → different dry SFX
  const fs2 = await page.evaluate(({ fast, slow }) => {
    window.yibi.drawStroke(fast);
    const a = { ...window.yibi.getBody(), sum: window.yibi.getBodyChecksum(), share: window.yibi.exportShare() };
    window.yibi.drawStroke(slow);
    const b = { ...window.yibi.getBody(), sum: window.yibi.getBodyChecksum(), share: window.yibi.exportShare() };
    window.yibi.undo();
    window.yibi.undo();
    return { a: { sum: a.sum, dur: a.sfxParams.durationMs, speed: a.sfxParams.speedNorm, swing: a.sfxParams.swing, share: a.share.length }, b: { sum: b.sum, dur: b.sfxParams.durationMs, speed: b.sfxParams.speedNorm, swing: b.sfxParams.swing }, sameShare: a.share === b.share };
  }, { fast: toPad(arcFixture(180)), slow: toPad(arcFixture(1600)) });
  check(`${label}: same arc fast vs slow → different dry SFX + share data`, fs2.a.sum !== fs2.b.sum && fs2.a.dur < fs2.b.dur && fs2.a.speed > fs2.b.speed && !fs2.sameShare, fs2);
  check(`${label}: back on the drawn body after undo`, (await page.evaluate(() => window.yibi.getBody().key)) === b1.key);

  // lock: remember the body buffer before any wiring
  await page.evaluate(() => {
    window.__ref = window.yibi.getBodyBuffer();
    window.__sum = window.yibi.getBodyChecksum();
  });

  // 3) fusion by real drag: 火 onto 冰 → 霜焰 ; then 霜焰 + 雷
  const tintStats = {};
  for (const id of ['fire', 'ice']) {
    await page.evaluate((id) => window.yibi.connect(id, 'body'), id);
    tintStats[id] = await probe(page);
  }
  await page.evaluate(() => window.yibi.clearConnections());
  await mouseDrag(page, '[data-testid=node-fire] .swatch', '[data-testid=node-ice]');
  const els = await page.evaluate(() => window.yibi.getElements().map((e) => ({ id: e.id, name: e.name, colors: e.colors })));
  const ff = els.find((e) => e.id === 'fx-fire-ice');
  check(`${label}: drag 火 onto 冰 fuses 霜焰`, ff?.name === '霜焰', ff);
  const g1 = await page.evaluate(() => window.yibi.getGraph());
  check(`${label}: fusion is tried on the preview straight away`, g1.tint === 'fx-fire-ice', g1.tint);
  tintStats.frostfire = await probe(page);
  const T = tintStats;
  log('  tint colours', Object.fromEntries(Object.entries(T).map(([k, v]) => [k, { warm: v.warm, cool: v.cool, lit: v.lit }])));
  check(`${label}: 霜焰 shows both parents' colours (blend, not one hue)`, T.frostfire.warm > 0.2 * T.fire.warm && T.frostfire.cool > 0.2 * T.ice.cool && T.frostfire.warm > 200 && T.frostfire.cool > 200, { frostfire: [T.frostfire.warm, T.frostfire.cool], fire: [T.fire.warm, T.fire.cool], ice: [T.ice.warm, T.ice.cool] });
  check(`${label}: 霜焰 differs from pure 火 and pure 冰`, T.frostfire.cool > T.fire.cool * 1.5 + 50 && T.frostfire.warm > T.ice.warm * 1.5 + 50);
  const f2 = await page.evaluate(() => window.yibi.fuse('fx-fire-ice', 'lightning'));
  check(`${label}: fusion can be fused again (霜焰 + 雷)`, f2.ok && f2.name === '雷霜焰', f2);
  await page.evaluate(() => window.yibi.connect('fx-fire-ice', 'body'));
  check(`${label}: 图鉴 counter tracks discoveries`, /图鉴 2\/11/.test(await page.locator('[data-testid=dex]').innerText()), await page.locator('[data-testid=dex]').innerText());
  if (S(1)) await shot(page, '03-fusion-frostfire.png', 0.42);

  // 自建元素 with a behaviour parameter
  check(`${label}: 「自建元素」 entry exists`, await page.locator('[data-testid=btn-custom-element]').isVisible());
  await page.locator('[data-testid=btn-custom-element]').click();
  check(`${label}: 自建元素 panel opens`, await page.locator('[data-testid=panel-custom]').isVisible());
  await page.locator('[data-testid=custom-name]').fill('赤岚');
  await page.locator('[data-testid=custom-c0]').evaluate((el) => { el.value = '#5a1030'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('[data-testid=custom-c1]').evaluate((el) => { el.value = '#ff6ad5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('[data-testid=custom-behavior-ember]').click();
  await setRange(page, '[data-testid=custom-amount]', 0.9);
  if (S(1)) await shot(page, '07-custom-element-editor.png', 0.42);
  await page.locator('[data-testid=custom-create]').click();
  await sleep(200);
  const custom = await page.evaluate(() => window.yibi.getElements().find((e) => e.origin === 'custom' && e.name === '赤岚'));
  check(`${label}: 自建元素 created with colours + behaviour + amount`, custom && custom.colors[1] === '#ff6ad5' && custom.behavior === 'ember' && custom.amount > 0.8, custom && { colors: custom.colors, behavior: custom.behavior, amount: custom.amount });
  const amt = await page.evaluate(async () => {
    const lo = window.yibi.createElement({ name: '缓烬', colors: ['#5a1030', '#ff6ad5'], behavior: 'ember', amount: 0.05 });
    const hi = window.yibi.createElement({ name: '喷烬', colors: ['#5a1030', '#ff6ad5'], behavior: 'ember', amount: 0.95 });
    return { lo, hi };
  });
  await page.evaluate((id) => window.yibi.connect(id, 'body'), amt.lo);
  const aLo = await probe(page, { keep: true });
  await page.evaluate((id) => window.yibi.connect(id, 'body'), amt.hi);
  const aHi = await probe(page, { keep: true });
  const amtDiff = diffFrames(aLo.frames, aHi.frames);
  check(`${label}: behaviour parameter changes the particles (slow rise → fast jet)`, amtDiff > 150, `changed pixels = ${amtDiff}`);
  await page.evaluate(() => window.yibi.connect('fx-fire-ice', 'body'));

  // 4) traits with knobs: real drag + real slider
  await mouseDrag(page, '[data-testid=node-afterimage] .port-out', '[data-testid=node-body] .port-in');
  let g = await page.evaluate(() => window.yibi.getGraph());
  check(`${label}: drag 残影拖尾 → 主体`, g.bodyTraits.some((t) => t.id === 'afterimage'));
  await setRange(page, '[data-testid=knob-afterimage-count]', 1);
  const k1 = await probe(page, { keep: true });
  await setRange(page, '[data-testid=knob-afterimage-count]', 5);
  const k5 = await probe(page, { keep: true });
  const st = await page.evaluate(() => window.yibi.getEngineState().traits.find((t) => t.id === 'afterimage').params);
  check(`${label}: knob drives the engine params`, st.count === 5, st);
  const knobDiff = diffFrames(k1.frames, k5.frames);
  check(`${label}: 残影数 knob changes the pixels`, knobDiff > 150, `changed pixels = ${knobDiff}`);
  await page.evaluate(() => {
    window.yibi.connect('cross-flare', 'body');
    window.yibi.connect('ice', 'glitch-tear');
    window.yibi.connect('glitch-tear', 'body');
  });
  const f0 = await probe(page, { keep: true });
  await setRange(page, '[data-testid=knob-cross-flare-count]', 8);
  const f8 = await probe(page, { keep: true });
  check(`${label}: 星芒数 knob changes the pixels`, diffFrames(f0.frames, f8.frames) > 100, `changed = ${diffFrames(f0.frames, f8.frames)}`);
  // save under the player's own name (real UI)
  await page.locator('[data-testid=save-trait-afterimage]').click();
  await page.locator('[data-testid=save-name-afterimage]').fill('我的残影');
  await page.locator('[data-testid=save-confirm-afterimage]').click();
  await sleep(200);
  const saved = await page.evaluate(() => window.yibi.getTraits().find((t) => t.custom && t.name === '我的残影'));
  check(`${label}: trait saved under the player's name with its dials`, saved && saved.type === 'afterimage' && saved.dials.count === 5, saved);
  check(`${label}: saved trait node is on the graph`, saved && (await page.locator(`[data-testid=node-${saved.id}]`).isVisible()));
  if (S(1)) await shot(page, '04-trait-knobs.png', 0.42);

  // body dry buffer: same object + checksum after all the wiring
  const lock = await page.evaluate(() => ({ same: window.__ref === window.yibi.getBodyBuffer(), sum: window.__sum === window.yibi.getBodyChecksum(), verify: window.__sum === window.yibi.verifyBodyChecksum() }));
  check(`${label}: body dry buffer is the same object after wiring`, lock.same);
  check(`${label}: body dry checksum unchanged (re-hashed)`, lock.sum && lock.verify);
  await page.locator('[data-testid=btn-play]').click();
  await sleep(100);
  const pl = await page.evaluate(() => window.yibi.getAudioDebug());
  check(`${label}: replay uses the locked body + layered trait/element SFX`, pl.lastPlay.usedCurrentBodyBuffer && pl.lastPlay.audible && pl.lastPlay.layers.length >= 4, { layers: pl.lastPlay.layers.length });

  // 5) naming, rename, mutate
  const autoName = await page.evaluate(() => window.yibi.autoName());
  check(`${label}: chain auto-name (元素·特性·主体)`, /^霜焰·.+·.*(斩|刺|轮)$/.test(autoName), autoName);
  await page.locator('[data-testid=skill-name]').fill('赤霜一闪');
  check(`${label}: player can rename`, (await page.evaluate(() => window.yibi.getName())) === '赤霜一闪');
  await page.locator('[data-testid=btn-autoname]').click();
  check(`${label}: ↺ restores the auto name`, (await page.evaluate(() => window.yibi.getName())) === autoName);
  const beforeMut = await probe(page, { keep: true });
  await page.locator('[data-testid=btn-mutate]').click();
  await sleep(200);
  const mut = await page.evaluate(() => ({ body: window.yibi.getBody(), name: window.yibi.getName(), g: window.yibi.getGraph() }));
  const afterMut = await probe(page, { keep: true });
  check(`${label}: 🎲 变异 makes a sibling (new stroke + 二式 name)`, mut.body.key !== b1.key && mut.body.gen === 1 && mut.name.endsWith('二式'), { name: mut.name, gen: mut.body.gen });
  check(`${label}: 变异 nudges colours (mutant tint) and pixels`, mut.g.tint?.startsWith('m-') && diffFrames(beforeMut.frames, afterMut.frames) > 200, { tint: mut.g.tint });
  await page.evaluate(() => window.yibi.undo());

  // 6) share: export → fresh page import → export again
  await page.locator('[data-testid=skill-name]').fill('霜焰回旋');
  const share = await page.evaluate(() => ({ code: window.yibi.exportShare(), body: window.yibi.getBody(), sum: window.yibi.getBodyChecksum(), state: window.yibi.getEngineState() }));
  check(`${label}: share code exported`, share.code?.startsWith('YBCJ1.'), `${share.code?.length} chars`);
  const fresh = await context.newPage();
  const errs2 = watch(fresh, `${label}-restore`);
  await fresh.goto(`${url.split('#')[0]}#s=${share.code}`);
  await fresh.waitForFunction(() => window.yibi?.getBody?.(), null, { timeout: 15000 });
  const rt = await fresh.evaluate(() => ({ code: window.yibi.exportShare(), body: window.yibi.getBody(), sum: window.yibi.getBodyChecksum(), state: window.yibi.getEngineState(), name: window.yibi.getName() }));
  check(`${label}: share round trip — import equals export`, rt.code === share.code, rt.code === share.code ? 'identical' : 'codes differ');
  check(`${label}: restored stroke points + seed are identical`, JSON.stringify(rt.body.points) === JSON.stringify(share.body.points) && rt.body.seed === share.body.seed);
  check(`${label}: restored dry SFX is identical (params + checksum)`, rt.sum === share.sum && JSON.stringify(rt.body.sfxParams) === JSON.stringify(share.body.sfxParams), { a: share.sum, b: rt.sum });
  check(`${label}: restored elements / traits / dials identical`, JSON.stringify(rt.state.traits) === JSON.stringify(share.state.traits) && JSON.stringify(rt.state.element) === JSON.stringify(share.state.element));
  check(`${label}: restored custom name`, rt.name === '霜焰回旋', rt.name);
  if (S(1)) await shot(fresh, '05-share-restore.png', 0.42);
  check(`${label}: restore page has no errors`, errs2.length === 0, errs2.slice(0, 3));
  await fresh.close();
  // in-page import of a different code via the modal UI
  await page.locator('[data-testid=btn-share]').click();
  const modalCode = await page.locator('[data-testid=share-code]').inputValue();
  check(`${label}: share modal shows the same code`, modalCode === share.code);
  await page.locator('#share-close').click();

  // collection (localStorage)
  const cid = await page.evaluate(() => window.yibi.saveToCollection());
  await page.reload();
  await page.waitForFunction(() => window.yibi?.ready, null, { timeout: 15000 });
  const afterReload = await page.evaluate(() => ({ list: window.yibi.listCollection(), body: window.yibi.getBody(), saved: window.yibi.getTraits().some((t) => t.custom && t.name === '我的残影'), fused: window.yibi.getElements().some((e) => e.id === 'fx-fire-ice') }));
  check(`${label}: reload opens blank again (no auto-restore)`, afterReload.body === null);
  check(`${label}: collection persists across reload`, afterReload.list.some((e) => e.id === cid));
  check(`${label}: library keeps fusions + saved traits`, afterReload.fused && afterReload.saved);
  const loaded = await page.evaluate((id) => window.yibi.loadFromCollection(id), cid);
  check(`${label}: load from collection restores the skill`, loaded.ok && (await page.evaluate(() => window.yibi.getName())) === '霜焰回旋');

  // 月牙斩 preset vs v1
  const alphaCrescent = await crescentFramesAlpha(page);
  const match = exactMatch(v1Frames, alphaCrescent);
  check(`${label}: 「月牙斩」 preset matches v1 dry slash pixels`, match >= 0.995, `${(match * 100).toFixed(3)}% identical over 18 frames`);
  const preset = await page.evaluate(() => window.yibi.getBody());
  check(`${label}: 月牙斩 keeps the v1 dry sound patch`, preset.kind === 'preset' && preset.sfxParams.patch === 'crescent-v1');
  if (S(1)) await shot(page, '06-crescent-preset.png', 0.28);

  const ms = await page.evaluate(() => ({ last: window.yibi.getLastFrameMs(), text: document.querySelector('[data-testid=ms-readout]').textContent }));
  check(`${label}: ms readout is a real measurement`, Number.isFinite(ms.last) && ms.last >= 0 && /\d+(\.\d+)?ms/.test(ms.text), ms);
  const vfxErrors = await page.evaluate(() => window.yibi.vfxErrors);
  check(`${label}: engine never threw`, vfxErrors.length === 0, vfxErrors[0]?.slice(0, 200) ?? '');
  check(`${label}: no page errors / console errors`, errors.length === 0, errors.slice(0, 5));
  await context.close();
}

/* ============================================================== tablet */

async function tabletRun(browser, url, label, viewport) {
  log(`\n=== ${label}: ${url} @ ${viewport.width}×${viewport.height} (touch) ===`);
  const context = await browser.newContext({ viewport, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = watch(page, label);
  await boot(page, url);
  const cdp = await context.newCDPSession(page);
  const box = await page.locator('[data-testid=pad]').boundingBox();
  const fix = arcFixture(450, 22).map((p) => ({ x: box.x + p.x * box.width, y: box.y + p.y * box.height }));
  await touchPath(cdp, fix);
  const body = await page.evaluate(() => window.yibi.getBody());
  check(`${label}: finger stroke on the pad creates a body`, body?.kind === 'stroke', body?.name);
  check(`${label}: touch unlocked audio`, await page.evaluate(() => window.yibi.audioUnlocked));
  // touch-drag 冰 onto 火 → 霜焰
  const a = await center(page, '[data-testid=node-ice] .swatch');
  const b = await center(page, '[data-testid=node-fire]');
  await touchPath(cdp, Array.from({ length: 13 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 12, y: a.y + ((b.y - a.y) * i) / 12 })));
  check(`${label}: touch-drag 冰 onto 火 fuses 霜焰`, await page.evaluate(() => window.yibi.getElements().some((e) => e.id === 'fx-fire-ice')));
  // touch-drag 雷 onto the preview → 试色
  const c = await center(page, '[data-testid=node-lightning] .swatch');
  const d = await center(page, '[data-testid=preview]');
  await touchPath(cdp, Array.from({ length: 13 }, (_, i) => ({ x: c.x + ((d.x - c.x) * i) / 12, y: c.y + ((d.y - c.y) * i) / 12 })));
  check(`${label}: touch-drag 雷 onto the preview tints it`, (await page.evaluate(() => window.yibi.getGraph().tint)) === 'lightning');
  // tap-to-connect a trait
  await page.locator('[data-testid=node-cross-flare] .node-name').tap();
  await sleep(100);
  await page.locator('[data-testid=node-body] .card-head .card-meta').tap();
  await sleep(150);
  check(`${label}: tap-to-connect 极光星芒 → 主体`, (await page.evaluate(() => window.yibi.getGraph().bodyTraits.map((t) => t.id))).includes('cross-flare'));
  const lay = await page.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect();
    return { vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth, body: r('[data-testid=node-body]').bottom, tr: r('.col-traits').right, bl: r('[data-testid=node-body]').left };
  });
  check(`${label}: no horizontal overflow`, lay.sw <= lay.vw + 1, lay);
  check(`${label}: body card fits the viewport`, lay.body <= lay.vh + 1, lay);
  check(`${label}: traits column does not overlap the body`, lay.tr < lay.bl, lay);
  await shot(page, `${label}-${viewport.width}x${viewport.height}.png`, 0.42);
  check(`${label}: no page errors / console errors`, errors.length === 0, errors.slice(0, 5));
  await context.close();
}

/* =================================================================== main */

const started = Date.now();
log(`一笔成技 alpha smoke · ${new Date().toISOString()}`);
let server, browser;
try {
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}`);
  if (!fs.existsSync(PACKED)) throw new Error('yibichengji-alpha.html missing — run `npm run pack`');
  check('frozen v1 skill-fx-v1.html is byte-identical (before)', sha256(V1) === V1_SHA);
  server = await startServer(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=user-gesture-required'] });
  log(`chrome ${browser.version()}`);
  const v1Frames = await crescentFramesV1(browser);
  await desktopRun(browser, `${base}/src/index.html`, 'src', v1Frames, true);
  await desktopRun(browser, pathToFileURL(PACKED).href, 'packed', v1Frames, false);
  await tabletRun(browser, pathToFileURL(PACKED).href, 'tablet-packed', { width: 1194, height: 834 });
  await tabletRun(browser, `${base}/src/index.html`, 'tablet-src', { width: 1024, height: 768 });
} catch (err) {
  check('smoke ran to completion', false, String(err?.stack || err));
} finally {
  await browser?.close();
  server?.close();
}
check('frozen v1 skill-fx-v1.html is byte-identical (after)', sha256(V1) === V1_SHA);

const failed = checks.filter((c) => !c.ok);
log(`\n${checks.length - failed.length}/${checks.length} checks passed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
log(failed.length ? `RESULT: FAIL (${failed.length})` : 'RESULT: PASS');
fs.writeFileSync(LOG, lines.join('\n') + '\n');
process.exit(failed.length ? 1 : 0);
