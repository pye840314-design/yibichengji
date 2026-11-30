# 一笔成技 — engine API and contributor notes

This document describes the pixel VFX engine API (`src/vfx/index.js`) and the visual and audio rules every contribution should keep. For how to run, use and test the app, see `README.md`.

## Layout

- `src/vfx/**` is the pixel VFX engine. It renders 128×128 frames and has no knowledge of the UI.
- Everything else in `src/` is the app: the drawing pad, the node graph, element recipes, audio, saves and share encoding. The app imports the engine from `./vfx/index.js` only.
- `skill-fx-v1.html` is the frozen v1 build (次元斩击 node demo). Nothing in this repo rewrites it, and `scripts/pack.mjs` refuses to write to it. The smoke tests check that it stays byte-identical.
- `yibichengji-alpha.html` is the packed alpha build, produced by `npm run pack`.

Keep the engine API backward-compatible. Saved skills and share codes depend on it. If a change needs a new field, add it, and keep accepting the old shape.

## VFX API (`src/vfx/index.js`)

| Export | Contract |
| --- | --- |
| `BODY` | The first-class 月牙斩 preset. Retains `id: 'dimensional-slash'` for saved v1 references, with `size: 128`. |
| `TRAITS` | The four v1 IDs, Chinese/English labels and DSP descriptions. Each includes `dials` metadata keyed by parameter name with numeric `min, max, step, default`. Pass numeric values in a connected trait’s `params`. |
| `ELEMENTS` | Fire, ice, lightning and poison descriptors (`id: 'fire' / 'ice' / 'lightning' / 'poison'`), including the editable colours and particle settings below. |
| `CYCLE_MS` | 1080 ms per repeating visual attack. |
| `createStrokeBody(points, { seed } = {})` | Finalize one cleaned pad stroke synchronously on pointer-up. Returns a JSON-safe body, or `null` for a tap or fewer than two distinct positions. |
| `renderPreview(ctx, state)` | Draw one opaque 128×128 frame. Returns `{ frameMs }` measured with `performance.now()`, including preparation on first use. |
| `resetVfx()` | Optional cache reset. Replay uses the same body and seed. |

### Draw and replay

```js
// Pad coordinates are in 128×128 space. t is a monotonic timestamp in ms.
const body = createStrokeBody(cleanedPoints); // [{ x, y, t }, ...]
if (body) {
  const replayStart = performance.now(); // the preview shell owns the clock
  renderPreview(ctx, { body, timeMs: 0 });
  // On subsequent animation frames use timeMs: now - replayStart.
}
```

Omitting elements and traits gives the full attack in the default cyan/white pen. `body: null` draws an empty cel. For 月牙斩 pass `body: BODY` or `body: { preset: 'crescent' }` or the v1 `bodyId: 'dimensional-slash'`. Explicit `body` takes priority over `bodyId`. The preset’s dry cel uses its fixed v1 seed of zero. An optional preset seed varies the attached effects.

Save the returned stroke body as-is: `{ version: 1, kind: 'stroke', points: [{ x, y, t }], seed, sfx }`.

- Points preserve finalized pad geometry and relative elapsed milliseconds, including pauses. The attack reveal follows the relative timing of the stroke.
- The unsigned 32-bit seed is derived from the samples unless supplied.
- `sfx` has `lengthPx, durationMs, meanSpeedPxPerSec, corners` (array of `{ t, angleDeg }` for sharp turns). The app uses these fields and the seed to synthesize and lock the dry audio once per body, and versions the synth patch in its share format.
- Restore with `renderPreview(ctx, { body: JSON.parse(saved), timeMs })`, without cleaning or timing the stroke again.
- Reuse the same body object across frames. Create a new points array after geometry edits.
- Final coordinates use quarter pixels and relative times use whole milliseconds, matching the app’s share encoder.
- The fit reserves a ten-pixel margin for the tapered blade, preserving aspect and the placement of strokes already within that margin.

The app can also pass its own body directly: `body: { id, preset: null, stroke: { points, width: 1 }, seed }`. The engine applies the same fit on first use. Width is a 0.6–1.6 multiplier, default 1. With this form, store the input points, width, seed and format version in the share payload. Both forms accept millisecond timestamps.

### Colour and connections

```js
const frostfire = {
  colors: ['#428cff', '#ff8748'], behavior: 'ember', amount: 0.75
};
renderPreview(ctx, {
  body, timeMs: 438,
  element: frostfire,                       // dropping onto the preview
  traits: [
    { id: 'afterimage', element: 'ice', params: { count: 3, spread: 0.65 } },
    { id: 'glitch-tear', params: { strength: 0.3 } },
    { id: 'impact-frame', params: { timing: 410 } },
    { id: 'cross-flare', params: { count: 4 } }
  ]
});
```

Top-level `element` and `trait.element` take a base ID, an entry from `ELEMENTS`, or a hand-built/fused descriptor.

- Supply two six-digit hex colours in **shadow, light** order. Both hues appear on the blade.
- Behaviour is one of `ember` (rising embers), `shard` (falling ice splinters), `arc` (forked lightning) or `spore` (drifting bubbles).
- `amount` is 0–1, default 0.5, and controls travel or reach.
- A trait-local element colours that trait and emits particles with that effect.
- The v1 field `trait.elementId` also accepts a base ID.

| Trait ID | Numeric `params` | Defaults |
| --- | --- | --- |
| `afterimage` | Integer `count` 0–8, `spread` 0–1 | 3, 0.5 |
| `glitch-tear` | `strength` 0–1 | 0.5 |
| `impact-frame` | `timing` 0–900 ms, flash onset | 348 |
| `cross-flare` | Integer `count` 0–8 | 4 |

An alternative adapter shape is also accepted. It uses top-level `tint`, numeric `trait.dials` (its `timing` is **normalized** 0–1, spanning 0–900 ms), and element descriptors with `behavior: 'rise' / 'fall' / 'spark' / 'drift'`, `param` and `colors: [hot, deep]`. These four behaviour names select the adapter's reversed swatch order. The exported catalog uses the primary shape above.

## Visual rules

- Pixel art, 128×128 source, scaled up with `image-rendering: pixelated`. No smoothing and no sub-pixel blur in the output.
- The default body is a cyan/white crescent of pixels, thick in the middle and tapered at the ends (see `screenshots-v1/01-dry-slash.png`).
- 月牙斩 is a first-class preset. It must stay pixel-identical to the v1 build; `npm run smoke` checks this (see `screenshots-alpha/06-crescent-preset.png`).
- Afterimage: trailing ghost copies of the slash.
- GlitchTear: horizontal slice offsets and tears.
- ImpactFrame: a brief high-contrast black/white flash on the hit.
- CrossFlare: white plus-shaped starbursts on the blade (see `screenshots-v1/04-cross-flare-live4.png`).
- Fire → Afterimage → Body: the afterimage trail turns fire orange/amber (see `screenshots-v1/05-fire-afterimage.png`).
- Connecting a trait must clearly change the pixels. Connecting CrossFlare must clearly add the starburst, and fire into afterimage must clearly turn the trail to fire. Effects should look finished, not like a grey placeholder.

## Audio rules

- One locked dry SFX per body (主体干声锁定). The same buffer and the same synth patch are used for that body forever.
- Traits and elements may layer their own SFX on top, on a separate bus. They must not replace, retune or rebuild the body buffer.
- The AudioContext unlocks on the first user click or pointerdown.
- The waveform under the preview shows the body's dry signal (it may be recoloured to the current theme). Label it 主体干声锁定 / 待命，连线启动音效 as appropriate.
- The 月牙斩 preset keeps the v1 crescent patch verbatim.

## Original work

All UI, code, pixel effects and synthesized sounds in this repo are original. Contributions must be too:

- You may study techniques from open-source projects with compatible licenses, but do not copy code or assets from a commercial tool.
- Do not add third-party characters, IP, logos, watermarks or assets of unclear license.
- Sounds are synthesized in code; do not add sampled audio unless its license is clearly compatible with MIT.
