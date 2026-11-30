// Run with node --test src/vfx/engine.test.mjs (no DOM or dependencies).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BODY, CYCLE_MS, ELEMENTS, createStrokeBody, renderPreview, resetVfx } from './index.js';

const ctx = {
  createImageData(w,h) {
    assert.deepEqual([w,h], [128,128]);
    return { data: new Uint8ClampedArray(w*h*4) };
  },
  putImageData(image,x,y) {
    assert.deepEqual([x,y], [0,0]);
    this.data = image.data;
  }
};

const samples = [{ x: 17, y: 91, t: 10 }, { x: 52, y: 63, t: 110 },
  { x: 37, y: 34, t: 210 }, { x: 110, y: 21, t: 310 }];
const body = createStrokeBody(samples, { seed: 17 });
const base = { body, timeMs: 482 };
const rgb = (bytes,i) => (bytes[i]<<16) | (bytes[i+1]<<8) | bytes[i+2];

function frame(state) {
  const { frameMs } = renderPreview(ctx, state);
  assert.ok(Number.isFinite(frameMs) && frameMs >= 0);
  return Buffer.from(ctx.data);
}
function inks(bytes) {
  const colors = new Set();
  for (let i = 0; i < bytes.length; i += 4) colors.add(rgb(bytes,i));
  return colors;
}

test('all 1080 integer-ms dry crescent frames match the archived v1 renderer', () => {
  const hash = createHash('sha256');
  for (let timeMs = 0; timeMs < CYCLE_MS; timeMs++) hash.update(frame({ body: BODY, timeMs }));
  assert.equal(hash.digest('hex'), 'ca09e79f8c87674a5e6ed30c8298f072cac31efaeb52593c4f449ce5628d155b');
  assert.deepEqual(frame({ body: BODY, timeMs: 490 }), frame({ bodyId: 'dimensional-slash', timeMs: 490 }));
});

test('blank, first cel, path placement and twin tapered ends', () => {
  const blank = frame({ timeMs: 0, body: null, bodyId: BODY.id });
  assert.deepEqual([...inks(blank)], [0x090d16]);
  assert.equal(createStrokeBody([]), null);
  assert.equal(createStrokeBody([{x:0,y:0,t:0}, {x:0,y:0,t:10}]), null);
  const line = createStrokeBody([{x:0,y:62,t:0}, {x:127,y:62,t:300}]);
  assert.ok(line.points.every(p => p.x >= 10 && p.x <= 117));
  assert.ok(!frame({ body: line, timeMs: 0 }).equals(blank));
  const bytes = frame({ ...base, body: line });
  const column = x => Array.from({length:128}, (_,y) => rgb(bytes,4*(128*y+x))).filter(n => n !== 0x090d16).length;
  assert.ok(column(64) > column(12)+5 && column(64) > column(115)+5);
  for (const p of body.points) {
    const bytes = frame(base);
    let nearest = Infinity;
    for (let i = 0; i < 128*128; i++) {
      if (rgb(bytes,4*i) !== 0x090d16) nearest = Math.min(nearest,Math.hypot(i%128-p.x,(i>>7)-p.y));
    }
    assert.ok(nearest < 3, 'ink near each input point');
  }
});

test('timed geometry, dry-sound inputs, deterministic JSON restore and loop', () => {
  const slow = createStrokeBody(samples.map(p => ({ ...p, t: p.t*2 })), { seed: 17 });
  assert.equal(body.sfx.lengthPx, slow.sfx.lengthPx);
  assert.equal(slow.sfx.durationMs, body.sfx.durationMs*2);
  assert.ok(body.sfx.meanSpeedPxPerSec > slow.sfx.meanSpeedPxPerSec);
  assert.equal(body.sfx.corners.length, 2);
  const pause = createStrokeBody([samples[0], {...samples[0],t:270}, {...samples[1],t:280},
    {...samples[2],t:290}, samples[3]], { seed: 17 });
  assert.ok(!frame({ body, timeMs: 155 }).equals(frame({ body: pause, timeMs: 155 })));
  assert.deepEqual(frame(base), frame({ ...base, body: slow }));
  const spec = { ...base, element:'ice', traits:[{id:'afterimage',element:'fire'}, {id:'cross-flare'}] };
  const saved = JSON.stringify(spec);
  const reference = frame(spec);
  resetVfx();
  assert.deepEqual(frame(JSON.parse(saved)), reference);
  assert.deepEqual(frame({...spec, timeMs:spec.timeMs+CYCLE_MS}),reference);
  assert.equal(JSON.stringify(spec), saved);
});

test('element swatches, all four particle motions and amount', () => {
  const pixels = new Set();
  for (const e of ELEMENTS) {
    const descriptor = { ...e, colors:['#428cff','#ff8748'] };
    const bytes = frame({ ...base, element:descriptor });
    const colors = inks(bytes);
    assert.ok(colors.has(0x428cff) && colors.has(0xff8748));
    pixels.add(createHash('sha256').update(bytes).digest('hex'));
    assert.ok(!frame({ ...base, element:{ ...descriptor, amount:0 } }).equals(
      frame({ ...base, element:{ ...descriptor, amount:1 } })));
    assert.deepEqual(frame({ ...base, element:e }),frame({ ...base, element:e.id }));
  }
  assert.equal(pixels.size, 4);
});

test('each dial changes its own effect, including impact onset; zero disables count or strength', () => {
  const effect = (id,params,timeMs=482) => frame({body,timeMs,traits:[{id,params}]});
  for (const [id, field, max] of [['afterimage','count',8],['glitch-tear','strength',1],['cross-flare','count',8]]) {
    assert.deepEqual(effect(id,{[field]:0}), frame(base));
    assert.ok(!effect(id,{[field]:max}).equals(frame(base)));
  }
  assert.ok(!effect('afterimage',{count:3,spread:0}).equals(effect('afterimage',{count:3,spread:1})));
  assert.ok(!effect('impact-frame',{timing:470}).equals(frame(base)));
  assert.deepEqual(effect('impact-frame',{timing:700}), frame(base));
  assert.ok(!effect('impact-frame',{timing:700},720).equals(frame({...base,timeMs:720})));
  for (const id of ['afterimage','glitch-tear','impact-frame','cross-flare']) {
    const graph = { body, timeMs:415, traits:[{id}] };
    assert.ok(!frame(graph).equals(frame({...graph,traits:[{id,element:'poison'}]})));
  }
});

test('app adapter and primary shape render identical pixels', () => {
  const stroke = { stroke:{ points:samples, width:1 }, seed:17 };
  const element = { colors:['#438be9','#fba456'], behavior:'ember', amount:0.72 };
  const tint = { colors:[...element.colors].reverse(), behavior:'rise', param:0.72 };
  const traits = [{id:'impact-frame',params:{timing:450}}, {id:'cross-flare', element}];
  const adapter = [{id:'impact-frame',dials:{timing:0.5}}, {id:'cross-flare', element:tint}];
  for (const timeMs of [0,188,434,494,603]) {
    assert.deepEqual(frame({body,element,traits,timeMs}),frame({body:stroke,tint,traits:adapter,timeMs}));
  }
  assert.ok(!frame({...base,body:stroke}).equals(frame({...base,body:{...stroke,stroke:{points:samples,width:1.6}}})));
});
