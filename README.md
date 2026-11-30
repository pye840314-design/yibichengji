# 一笔成技 · 画一笔，成一技（alpha）

一笔成技 is a pixel-art skill-VFX workshop. A player **draws one stroke** on a 128×128 pad, and the stroke becomes the attack's shape and motion. They **fuse elements** (炼成) to colour it, **turn knobs** on traits to shape it, then name it, mutate it, save it and share it. There is no AI in the core: the drawing, fusing and mutating loop is the product.

The graph is still **元素 Element → 特性 Trait → 主体 Body**.

Original work: the UI, code, pixel effects and synthesized sounds were all made for this project. No third-party IP or assets are used.

## Open it

- **Double-click `yibichengji-alpha.html`** at the repo root. It is a single file with everything inlined, and it needs no network or server.
- Dev mode (ES modules from `src/`):
  ```bash
  npm run serve        # → http://127.0.0.1:5173/src/index.html
  ```
- **The v1 build is still `skill-fx-v1.html`** (次元斩击 node demo). It is frozen and nothing in this repo rewrites it. `npm run smoke:v1` re-checks it without writing to it.

## Use it

**画一笔 (draw).** The app opens on a blank pad that says 「画一笔」. Press and drag one stroke with a mouse, pen or finger.
- The stroke is cleaned automatically: it is smoothed, resampled, fitted inside the pad, and tiny scribbles are scaled up. The engine draws it thick in the middle and thin at the ends.
- **The moment you lift the pen, the full attack plays** in the default pen colour.
- **The stroke's dry sound is synthesized once and then locked (主体干声锁定):**
  - pen speed sets the whoosh pitch;
  - stroke duration sets the whoosh length;
  - the speed profile shapes the envelope;
  - x position pans it left and right;
  - each sharp corner adds a metallic hit;
  - stroke length sets how deep the final crack is.
- The same arc drawn fast or slow can look alike but sounds different.
- A tap on the preview replays the attack. ↶ 上一笔 brings back the previous stroke. 🌙 月牙斩 loads the v1 crescent slash as a preset, with v1's exact look and dry sound.

**炼成 (elements).** There are four base elements: 火, 冰, 雷 and 毒. Each has two colours and a particle behaviour (rising embers, falling ice shards, jumping arcs, drifting spores).
- **Drag an element onto the preview** to recolour the attack immediately (试色).
- **Drag an element onto another element** to fuse them: 火 + 冰 = 霜焰, and 霜焰 + 雷 = 雷霜焰. Fusions can be fused again. There are 11 hand-tuned fusions, and the 图鉴 counter tracks how many you have found.
- **＋ 自建元素** builds your own element: two colours, a behaviour, and one behaviour parameter (for embers, 缓缓上浮 ⟷ 急速喷升). The preview updates live while you edit.
- Drag an element onto a trait's ◇ input to style only that trait.

**旋钮 (traits).** 残影拖尾 has 残影数 and 扩散 knobs. 空间故障撕裂 has 故障强度, 黑白冲击帧 has 闪帧时机, and 极光星芒 has 星芒数.
- Drag a trait onto the body's port, or tap the trait and then tap the body.
- **存为** saves the trait's current knob settings under a name you choose, as a new node.
- Clicking a wire or a chip disconnects it.

**命名 / 变异 (naming and mutation).**
- The name is built from the chain, e.g. 霜焰·残影·弧光斩. Rename it in the card header, and ↺ brings the automatic name back.
- **🎲 变异** creates a sibling variant: the stroke is nudged, the knobs move a little, and the tint's hue shifts. The variant is named …·二式, …·三式 and so on.

**收藏 / 分享 (save and share).**
- **⭐ 收藏** saves the skill to 📚 收藏夹, which lives in this browser's localStorage. Fusions, custom elements and saved traits are kept there too.
- **🔗 分享 / 导入** shows a share code and a link (`#s=…`). Opening the link, or pasting the code, restores exactly the same skill: the finalized stroke points and timing, the seed, the dry-sound patch version, every element spec, the trait chain with its knob values, the tint and the name.
- The code is not short, and we don't promise that it is.

## Honest limits

- A scribble stays a scribble. Cleanup smooths and fits the stroke but doesn't make it beautiful. Presets and 🎲 help.
- A body is **one stroke plus particles**, not an arbitrary sprite. You can't draw "a dragon". Multi-stroke bodies are out of scope.
- No AI, no accounts and no server. Saves live only in this browser; share codes are how you move a skill to another device.
- No GIF or sprite-sheet export yet.
- The visual loop is a fixed 1080 ms, while the dry sound's length follows the stroke, so audio and visuals line up at the hit rather than frame by frame.

## Files

- `src/app.js`: the app controller, naming, mutation, share and collection flows, and the `window.yibi` debug API used by the tests.
- `src/stroke.js`: pad cleanup, stroke analysis (shape and tempo naming), and stroke mutation.
- `src/catalog.js`: the base elements, the fusion table, custom elements, trait knob metadata, and chain naming.
- `src/dsp.js` and `src/audio.js`:
  - the stroke-driven dry synth, plus the v1 crescent patch kept verbatim;
  - per-body lock: one buffer per body, never rebuilt;
  - trait and element layers driven by their settings, on a separate bus;
  - audio unlocks on the first pointerdown.
- `src/graph.js`: the 元素 → 特性 → 主体 graph and wiring by mouse, pen or touch.
- `src/preview.js`: the pad, ink, the 128×128 preview (`image-rendering: pixelated`), the real measured ms, and the waveform.
- `src/share.js`: share codes (`YBCJ1.` + base64url JSON) and localStorage.
- `src/vfx/**`: the pixel engine, written by Codex; see `CONTRACT.md`.
- `scripts/pack.mjs`: writes `yibichengji-alpha.html` and refuses to touch `skill-fx-v1.html`.
- `scripts/smoke-alpha.mjs`: the alpha smoke test. `scripts/smoke-v1.mjs`: the read-only v1 check.

## Test

```bash
npm install            # playwright-core only; uses /usr/bin/google-chrome (no browser download)
mkdir -p logs          # smoke logs go here (git-ignored)
npm run smoke          # pack + alpha smoke → logs/smoke-alpha.log, screenshots-alpha/*.png
```

The smoke test runs the dev build and the packed file, at desktop size with the mouse and at 1194×834 / 1024×768 with touch. It checks that:
- the app opens on the blank 画一笔 pad;
- a real drawn stroke puts pixels along that stroke, and plays automatically when the pen lifts;
- fast and slow versions of the same arc produce different dry sounds;
- fused elements show both parents' colours, and fusions can be fused again;
- 自建元素 and its behaviour parameter work;
- knobs change the pixels, and traits save under a custom name;
- each body's dry buffer is the same object with the same checksum after wiring;
- a share code survives a round trip (import then export gives an identical code, stroke and dry sound);
- the collection survives a reload;
- 「月牙斩」 is pixel-identical to the frozen v1 build;
- `skill-fx-v1.html` is byte-identical before and after;
- there are no page or console errors.

## Later

- Multi-stroke bodies
- GIF / sprite-sheet export
- More base elements (虚空 …) and preset packs
- Optional, player-supplied-key AI flavour text (never required)

## Credits and license

The UI and audio were written with Claude Code, and the pixel engine (`src/vfx/**`) with Codex.

MIT License, © 2026 晓烨. See `LICENSE`.
