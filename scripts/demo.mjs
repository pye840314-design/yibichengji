// Record a short v1 demo by grabbing frames; encode them afterwards with system ffmpeg.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'skill-fx-v1.html'));
const framesDir = path.join(root, 'screenshots-v1', '_demo-frames');
fs.rmSync(framesDir, { recursive: true, force: true });
fs.mkdirSync(framesDir, { recursive: true });

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const browser = await chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on('pageerror', (e) => console.error('pageerror', e));

let n = 0;
async function hold(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await page.screenshot({
      path: path.join(framesDir, `${String(n).padStart(4, '0')}.jpg`),
      type: 'jpeg',
      quality: 82,
    });
    n++;
    await page.waitForTimeout(90);
  }
}

await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' });
await page.click('body');
await page.click('[data-testid="btn-play"]');
await hold(2000);
await page.click('[data-testid="btn-generate-traits"]');
await hold(1400);
await page.evaluate(() => window.skillFx.connect('afterimage', 'dimensional-slash'));
await hold(900);
await page.evaluate(() => window.skillFx.connect('glitch-tear', 'dimensional-slash'));
await hold(500);
await page.evaluate(() => window.skillFx.connect('impact-frame', 'dimensional-slash'));
await hold(500);
await page.evaluate(() => window.skillFx.connect('cross-flare', 'dimensional-slash'));
await page.click('[data-testid="btn-play"]');
await hold(2200);
await page.evaluate(() => window.skillFx.connect('fire', 'afterimage'));
await page.click('[data-testid="btn-play"]');
await hold(2800);

await browser.close();
server.close();
console.log('frames', n, 'in', framesDir);
