// scripts/smoke-v1.mjs — read-only regression smoke for the FROZEN v1 build skill-fx-v1.html.
//
//   npm run smoke:v1
//
// src/ is now the 一笔成技 alpha, so this only exercises the packed v1 file (never rewrites it).
// Writes logs/smoke-v1-recheck.log and logs/smoke-v1-shots/*.png (screenshots-v1/ stays untouched).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { startServer } from './serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'logs', 'smoke-v1-shots');
const LOG = path.join(ROOT, 'logs', 'smoke-v1-recheck.log');
const PACKED = path.join(ROOT, 'skill-fx-v1.html');
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(path.dirname(LOG), { recursive: true });

const lines = [];
const checks = [];
function log(...a) {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  lines.push(s);
  console.log(s);
}
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
  return !!ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------- page helpers */

const PROBE_TIMES = Array.from({ length: 24 }, (_, i) => i * 55);

/** Freeze the preview at several loop times and collect pixel stats (+ raw data for diffs). */
async function probe(page, keepData = false) {
  return page.evaluate(
    ({ times, keepData }) => {
      const cv = document.querySelector('[data-testid=preview]');
      const ctx = cv.getContext('2d');
      const frames = [];
      for (const t of times) {
        window.skillFx.freeze(t);
        const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
        let lit = 0, warm = 0, cyan = 0, white = 0, rs = 0, gs = 0, bs = 0;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const luma = 0.299 * r + 0.587 * g + 0.114 * b;
          if (luma < 40) continue;
          lit++; rs += r; gs += g; bs += b;
          if (r >= 150 && r > b + 60 && r >= g) warm++;
          if (b >= 130 && b > r + 40) cyan++;
          if (r > 225 && g > 225 && b > 225) white++;
        }
        frames.push({ t, lit, warm, cyan, white, rMean: lit ? rs / lit : 0, bMean: lit ? bs / lit : 0, data: keepData ? Array.from(d) : null });
      }
      window.skillFx.freeze(null);
      return frames;
    },
    { times: PROBE_TIMES, keepData }
  );
}

function sum(frames, k) {
  return frames.reduce((a, f) => a + f[k], 0);
}

function diffPixels(a, b) {
  let n = 0;
  for (let f = 0; f < a.length; f++) {
    const da = a[f].data, db = b[f].data;
    for (let i = 0; i < da.length; i += 4) {
      if (Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) > 45) n++;
    }
  }
  return n;
}

function bestTime(frames, key = 'lit') {
  return frames.reduce((best, f) => (f[key] > best[key] ? f : best), frames[0]).t;
}

async function shot(page, name, freezeAt = null) {
  if (freezeAt != null) await page.evaluate((t) => window.skillFx.freeze(t), freezeAt);
  await sleep(120);
  const file = path.join(SHOTS, name);
  await page.screenshot({ path: file });
  if (freezeAt != null) await page.evaluate(() => window.skillFx.freeze(null));
  log(`  📸 screenshots-v1/${name}`);
}

async function center(page, selector) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no box for ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Real mouse drag between two selectors; optional callback at mid-point. */
async function mouseDrag(page, fromSel, toSel, atMid) {
  const a = await center(page, fromSel);
  const b = await center(page, toSel);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const steps = 16;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await page.mouse.move(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t + Math.sin(t * Math.PI) * 30);
    if (i === Math.round(steps * 0.7) && atMid) await atMid();
  }
  await page.mouse.up();
  await sleep(150);
}

/** Real touch drag through CDP (pointerType 'touch'). */
async function touchDrag(page, cdp, fromSel, toSel) {
  const a = await center(page, fromSel);
  const b = await center(page, toSel);
  const pt = (x, y) => [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(a.x, a.y) });
  for (let i = 1; i <= 14; i++) {
    const t = i / 14;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) });
    await sleep(12);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(150);
}

function watch(page, label) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`[${label}] pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${label}] console.error: ${m.text()}`);
  });
  return errors;
}

const graph = (page) => page.evaluate(() => window.skillFx.getGraph());
const hasConn = (g, from, to) => g.connections.some((c) => c.from === from && c.to === to);

/* ======================================================== main desktop run */

async function desktopRun(browser, url, label) {
  log(`\n=== ${label}: ${url} @ 1920×1080 (mouse) ===`);
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const errors = watch(page, label);
  await page.goto(url);
  await page.waitForFunction(() => window.skillFx?.ready && window.skillFx.frames > 5, null, { timeout: 15000 });
  const body = await page.evaluate(() => ({ id: window.skillFx.getGraph().nodes[0].id }));

  // 01 — dry slash
  check(`${label}: opens on 次元斩击 body preview`, (await page.locator('[data-testid=node-body]').innerText()).includes('次元斩击'));
  check(`${label}: badge shows DRY 原始主体`, (await page.locator('[data-testid=badge-live]').innerText()).includes('DRY'));
  check(`${label}: waveform says 主体干声锁定`, (await page.locator('.wave').innerText()).includes('主体干声锁定'));
  const dry = await probe(page, true);
  const dryLit = sum(dry, 'lit');
  log('  dry stats', { lit: dryLit, warm: sum(dry, 'warm'), cyan: sum(dry, 'cyan'), white: sum(dry, 'white') });
  const vfxLooksReal = check(`${label}: VFX renders a real slash (not the stub)`, dryLit > 24 * 120, `lit pixels over ${PROBE_TIMES.length} frames = ${dryLit}`);
  check(`${label}: dry slash reads cyan (cyan > warm)`, sum(dry, 'cyan') > sum(dry, 'warm') * 3, { cyan: sum(dry, 'cyan'), warm: sum(dry, 'warm') });

  // audio unlock with a real click on the preview
  await page.locator('[data-testid=preview]').click();
  await sleep(250);
  const a1 = await page.evaluate(() => ({ unlocked: window.skillFx.audioUnlocked, state: window.skillFx.audioState }));
  check(`${label}: click unlocks AudioContext (running)`, a1.unlocked && a1.state === 'running', a1);
  await page.evaluate(() => {
    window.__bodyRef = window.skillFx.getBodyBuffer();
    window.__bodySum = window.skillFx.getBodyChecksum();
  });
  if (label === 'src') await shot(page, '01-dry-slash.png', bestTime(dry));

  // 02 — generate traits
  await page.locator('[data-testid=btn-generate-traits]').click();
  await sleep(900);
  for (const id of ['node-afterimage', 'node-glitch-tear', 'node-impact-frame', 'node-cross-flare', 'node-fire']) {
    check(`${label}: ${id} visible after 生成特性`, await page.locator(`[data-testid=${id}]`).isVisible());
  }
  const traitsText = await page.locator('[data-testid=graph]').innerText();
  check(`${label}: trait cards show DSP tags`, (traitsText.match(/DSP:/g) || []).length >= 4);
  if (label === 'src') await shot(page, '02-traits-generated.png');

  // 03 — real pointer drag: 残影拖尾 → body
  await mouseDrag(page, '[data-testid=node-afterimage] .port-out', '[data-testid=node-body] .port-in', async () => {
    if (label === 'src') await shot(page, '03-graph-wiring-drag.png');
  });
  let g = await graph(page);
  check(`${label}: mouse drag wires 残影拖尾 → 次元斩击`, hasConn(g, 'afterimage', body.id), g.connections);
  check(`${label}: badge goes LIVE +1`, /LIVE.*\+1/.test(await page.locator('[data-testid=badge-live]').innerText()));
  check(`${label}: wire path drawn`, (await page.locator('.wire .wire-core').count()) === 1);
  if (label === 'src') await shot(page, '03-graph-wired.png');

  // 04 — 极光星芒 changes pixels
  const beforeFlare = await probe(page, true);
  const r1 = await page.evaluate((b) => window.skillFx.connect('cross-flare', b), body.id);
  check(`${label}: connect(cross-flare → body) ok`, r1.ok, r1);
  await sleep(100);
  const afterFlare = await probe(page, true);
  const flareDiff = diffPixels(beforeFlare, afterFlare);
  check(`${label}: preview pixels change after 极光星芒`, flareDiff > 300, `changed pixels across ${PROBE_TIMES.length} frames = ${flareDiff}`);
  check(`${label}: 极光星芒 adds bright white flare pixels`, sum(afterFlare, 'white') > sum(beforeFlare, 'white') + 40, { before: sum(beforeFlare, 'white'), after: sum(afterFlare, 'white') });
  await page.evaluate((b) => {
    window.skillFx.connect('glitch-tear', b);
    window.skillFx.connect('impact-frame', b);
  }, body.id);
  await sleep(300);
  check(`${label}: multiple traits → LIVE +4 特效`, /\+4/.test(await page.locator('[data-testid=badge-live]').innerText()));
  check(`${label}: 4 bottom chips`, (await page.locator('#chips .chip:not(.chip-empty)').count()) === 4);
  if (label === 'src') {
    await page.evaluate((b) => { window.skillFx.disconnect('cross-flare', b); window.skillFx.connect('cross-flare', b); }, body.id); // flare last → gold theme
    const live4 = await probe(page);
    await shot(page, '04-cross-flare-live4.png', bestTime(live4, 'white'));
  }

  // 05 — fire → afterimage → body (clean chain first, for a fair colour test)
  await page.evaluate(() => window.skillFx.clearConnections());
  await page.evaluate((b) => window.skillFx.connect('afterimage', b), body.id);
  await sleep(100);
  const cyanTrail = await probe(page);
  await mouseDrag(page, '[data-testid=node-fire] .port-out', '[data-testid=node-afterimage] .port-in');
  g = await graph(page);
  check(`${label}: mouse drag wires 火元素 → 残影拖尾`, hasConn(g, 'fire', 'afterimage'), g.connections);
  check(`${label}: VFX state gets afterimage.elementId = fire`, g.bodyTraits.some((t) => t.id === 'afterimage' && t.elementId === 'fire'), g.bodyTraits);
  const fireTrail = await probe(page);
  const warmBefore = sum(cyanTrail, 'warm');
  const warmAfter = sum(fireTrail, 'warm');
  const dryWarm = sum(dry, 'warm');
  log('  fire stats', { dryWarm, warmBefore, warmAfter, rMeanDry: avg(dry, 'rMean'), rMeanFire: avg(fireTrail, 'rMean') });
  check(`${label}: fire trail is clearly orange/red vs dry cyan slash`, warmAfter > 300 && warmAfter > 4 * (dryWarm + 20) && warmAfter > 4 * (warmBefore + 20), { dryWarm, warmBefore, warmAfter });
  check(`${label}: mean red rises with fire`, avg(fireTrail, 'rMean') > avg(dry, 'rMean') + 25, { dry: avg(dry, 'rMean').toFixed(1), fire: avg(fireTrail, 'rMean').toFixed(1) });
  check(`${label}: badge shows 火元素注入`, (await page.locator('[data-testid=badge-live]').innerText()).includes('火元素'));
  const msText = await page.locator('[data-testid=ms-readout]').innerText();
  check(`${label}: ms readout shows measured ms / 接入火元素`, /\d+(\.\d+)?ms/.test(msText) && msText.includes('接入火元素'), msText);
  const ms = await page.evaluate(() => ({ last: window.skillFx.getLastFrameMs(), avg: window.skillFx.getAvgFrameMs() }));
  check(`${label}: getLastFrameMs() is a real measurement`, Number.isFinite(ms.last) && ms.last >= 0 && ms.last < 1000, ms);
  check(`${label}: waveform note 待命，连线启动音效 (when idle)`, await page.waitForFunction(() => document.getElementById('wave-status').textContent.includes('待命，连线启动音效'), null, { timeout: 4000 }).then(() => true, () => false));

  await page.evaluate((b) => ['glitch-tear', 'impact-frame', 'cross-flare'].forEach((t) => window.skillFx.connect(t, b)), body.id);
  await sleep(200);
  if (label === 'src') {
    const fire4 = await probe(page);
    await shot(page, '05-fire-afterimage.png', bestTime(fire4, 'warm'));
  }

  // audio: body identity + layering
  await page.locator('[data-testid=btn-play]').click();
  await sleep(150);
  const ad = await page.evaluate(() => ({
    same: window.__bodyRef === window.skillFx.getBodyBuffer(),
    sumSame: window.__bodySum === window.skillFx.verifyBodyChecksum(),
    id: window.skillFx.bodySfxId,
    dbg: (({ state, playCount, lastPlayUsedBodyBuffer, lastPlay }) => ({ state, playCount, lastPlayUsedBodyBuffer, layers: lastPlay?.layers, audible: lastPlay?.audible }))(window.skillFx.getAudioDebug())
  }));
  check(`${label}: body SFX buffer is the same object after all wiring`, ad.same, ad.id);
  check(`${label}: body SFX samples unchanged (checksum)`, ad.sumSame);
  check(`${label}: play() used the locked body buffer`, ad.dbg.lastPlayUsedBodyBuffer && ad.dbg.audible, ad.dbg);
  check(`${label}: trait + fire SFX layered on top`, ['afterimage', 'cross-flare', 'element:fire'].every((k) => ad.dbg.layers?.includes(k)), ad.dbg.layers);

  // cut a wire via the chip
  await page.locator('#chips .chip[data-trait=glitch-tear]').click();
  g = await graph(page);
  check(`${label}: chip click disconnects a trait`, !hasConn(g, 'glitch-tear', body.id));

  const vfxErrors = await page.evaluate(() => window.skillFx.vfxErrors);
  check(`${label}: renderPreview never threw`, vfxErrors.length === 0, vfxErrors[0]?.slice(0, 200));
  check(`${label}: no page errors / console errors`, errors.length === 0, errors.slice(0, 5));
  await context.close();
  return vfxLooksReal;
}

function avg(frames, k) {
  return frames.reduce((a, f) => a + f[k], 0) / frames.length;
}

/* ===================================================== tablet / touch runs */

async function tabletRun(browser, url, label, viewport) {
  log(`\n=== ${label}: ${url} @ ${viewport.width}×${viewport.height} (touch) ===`);
  const context = await browser.newContext({ viewport, hasTouch: true, isMobile: false, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = watch(page, label);
  await page.goto(url);
  await page.waitForFunction(() => window.skillFx?.ready && window.skillFx.frames > 5, null, { timeout: 15000 });
  const bodyId = await page.evaluate(() => window.skillFx.getGraph().nodes[0].id);
  const cdp = await context.newCDPSession(page);

  await page.locator('[data-testid=btn-generate-traits]').tap();
  await sleep(900);
  const a = await page.evaluate(() => ({ unlocked: window.skillFx.audioUnlocked, state: window.skillFx.audioState }));
  check(`${label}: tap unlocks audio`, a.unlocked, a);

  // layout: everything on screen, no overlap between trait column and body card
  const boxes = await page.evaluate(() => {
    const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; };
    return { traits: r('#col-traits'), elements: r('#col-elements'), body: r('[data-testid=node-body]'), port: r('[data-testid=node-body] .port-in'), vw: innerWidth, vh: innerHeight, sw: document.documentElement.scrollWidth };
  });
  check(`${label}: no horizontal overflow`, boxes.sw <= boxes.vw + 1, boxes);
  check(`${label}: columns do not overlap the body`, boxes.traits.r < boxes.body.l && boxes.elements.r < boxes.traits.l, boxes);
  check(`${label}: body preview fits the viewport height`, boxes.body.b <= boxes.vh + 2, { bottom: boxes.body.b, vh: boxes.vh });
  const portSize = await page.evaluate(() => {
    const p = document.querySelector('[data-testid=node-afterimage] .port-out');
    const s = getComputedStyle(p, '::before');
    return p.getBoundingClientRect().width - 2 * parseFloat(s.left);
  });
  check(`${label}: port touch target ≥ 40px`, portSize >= 40, `${portSize.toFixed(0)}px`);

  // touch drag: fire → afterimage
  await touchDrag(page, cdp, '[data-testid=node-fire] .port-out', '[data-testid=node-afterimage] .port-in');
  let g = await graph(page);
  check(`${label}: touch drag wires 火元素 → 残影拖尾`, hasConn(g, 'fire', 'afterimage'), g.connections);
  // tap-to-connect: tap 残影拖尾, then tap the body
  await page.locator('[data-testid=node-afterimage] .node-name').tap();
  await sleep(120);
  await page.locator('[data-testid=node-body] .card-head').tap();
  await sleep(200);
  g = await graph(page);
  check(`${label}: tap-to-connect wires 残影拖尾 → 次元斩击`, hasConn(g, 'afterimage', bodyId), g.connections);
  // touch drag: cross-flare card → body card
  await touchDrag(page, cdp, '[data-testid=node-cross-flare] .node-head', '[data-testid=preview]');
  g = await graph(page);
  check(`${label}: touch drag 极光星芒 card → preview`, hasConn(g, 'cross-flare', bodyId), g.connections);
  await sleep(300);
  const fire = await probe(page);
  await shot(page, `${label}-${viewport.width}x${viewport.height}.png`, bestTime(fire, 'warm'));
  check(`${label}: no page errors / console errors`, errors.length === 0, errors.slice(0, 5));
  await context.close();
}

/* ===================================================================== main */

const started = Date.now();
log(`skill-fx v1 smoke · ${new Date().toISOString()}`);
let server;
let browser;
let vfxReal = true;
try {
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  if (!fs.existsSync(PACKED)) throw new Error('skill-fx-v1.html (frozen v1) missing');
  server = await startServer(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=user-gesture-required'] });
  log(`chrome ${browser.version()}`);
  vfxReal = (await desktopRun(browser, pathToFileURL(PACKED).href, 'packed')) && vfxReal;
  await tabletRun(browser, pathToFileURL(PACKED).href, 'packed-tablet', { width: 1194, height: 834 });
} catch (err) {
  check('smoke ran to completion', false, String(err?.stack || err));
} finally {
  await browser?.close();
  server?.close();
}

const failed = checks.filter((c) => !c.ok);
log(`\n${checks.length - failed.length}/${checks.length} checks passed in ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (!vfxReal) log('NOTE: src/vfx/index.js still looks like the stub — VFX colour/pixel checks cannot pass until Codex lands the renderer.');
log(failed.length ? `RESULT: FAIL (${failed.length})` : 'RESULT: PASS');
fs.writeFileSync(LOG, lines.join('\n') + '\n');
process.exit(failed.length ? 1 : 0);
