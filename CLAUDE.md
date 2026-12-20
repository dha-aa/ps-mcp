# CLAUDE.md

MCP server driving a live Photoshop through a UXP plugin. Architecture, setup and tools: `README.md`.

## Commands

```bash
npm run build     # src/ -> dist/ (server), plugin-src/ -> plugin/js/main.js (plugin)
npm test          # build + node --test test/*.test.ts
npm run typecheck
```

## Layout

- `src/index.ts` entry · `src/server.ts` `createServer(bridge)` + `SERVER_INSTRUCTIONS` · `src/config.ts` env vars ·
  `src/errors.ts` `PsToolError` · `src/bridge.ts` `WsBridge` (listens, writes the bridge file, pending map, timeouts
  send `cancel`, warns when the plugin build differs from `plugin/js/build.json`) · `src/sandbox.ts` ·
  `src/images.ts` (path or base64 -> file + size) · `src/palette.ts` (k-means) · `src/docs.ts` (UXP docs cache/search) ·
  `src/guide.ts` (what `guide` serves: `TOOL_MAP`, recipes, `signature()` from the schemas, `DESIGN_RULES`) ·
  `src/suggest.ts` ("did you mean") · `src/svgpath.ts` (SVG path data -> Bezier subpaths) · `src/review.ts` (the rules `review` checks, on layer data + a thumbnail) ·
  `src/changes.ts` (boxes changed since the last preview).
- `src/tools/registry.ts` `ToolRegistry.bridged` / `.tool` (annotations, compact JSON, 25k cap, error format,
  `WithImages`). Tools by group in `src/tools/`: `document`, `actions`, `edit` (text, select, colours, export, record),
  `layers` (set_layer, layer_ops, canvas, comps, history), `looks` (filters, fills, adjustments, styles), `retouch` (mask, paint, add_shape), `generate` (Adobe's AI: spends the user's credits, so `credits_ok` is required), `docs`; shared
  schemas in `schemas.ts`. `batch` runs any tool through `ToolRegistry.specs` (schema + handler), so new tools work in it
  without extra code; stopped batches are kept in memory for `resume`. MCP SDK **v2** (`@modelcontextprotocol/server`, `zod/v4`); every schema is a
  `z.strictObject` (a static test checks).
- `plugin-src/*.ts` the plugin: script files with no imports, compiled to `build/plugin/` and joined in `MODULES`
  order (`scripts/build-plugin.ts`, which also stamps `PLUGIN_BUILD`) into `plugin/js/main.js`. `core.ts` first
  (helpers, `modal`, `fail`, `constant`, `centreAt`, the `commands` table), `bridge.ts` last. `env.d.ts` declares
  only the UXP / Photoshop APIs used; `test/fake-ps.ts` fakes exactly those. `plugin/` is what UXP Developer Tools
  loads (`js/` is generated and gitignored).
- `src/slim.ts`: the advertised tool list is slimmed (zod still validates in full) and SDK validation errors become
  BAD_ARGS; it wraps the SDK's tools/list and tools/call handlers (`adaptToolHandlers`).
- Tests: `test/tools-document.test.ts`, `tools-edit.test.ts`, `tools-layers-looks.test.ts`, `tools-retouch.test.ts`, `full.test.ts`, `review.test.ts` (commands in a vm via
  `test/plugin-harness.ts`), `e2e.test.ts` (built server over stdio + real plugin over WebSocket), `docs.test.ts`,
  `batch.test.ts`, `generate.test.ts`, `guide.test.ts`, `slim.test.ts`, `registry.test.ts`, `static.test.ts`. Real Photoshop: `npm run live` (`test/live.ts`, every tool,
  with read-backs; `--credits` adds `generate`, which costs the user: ask first) and `scripts/call.ts` (ad-hoc steps). `npm run check-api` checks `env.d.ts` against the docs.

## Rules

- Adding a tool: a schema in `src/tools/`, a command of the same name in `plugin-src/`, tests, `EXPECTED_TOOLS` in
  `test/e2e.test.ts`, a step in `test/live.ts`, `TOOL_MAP` in `src/guide.ts`, the README table and a CHANGELOG line.
- Generative AI is not encouraged: the model works on real photos with the editing tools, and uses `generate` only when the user
  says to; if nothing else can do the job it tells the user and lets them decide. Never for text. Keep that in its description, the instructions and the guide.
- Watch the token cost: `npm test` prints the size of tools/list. Share schemas (`src/tools/schemas.ts`), keep
  descriptions short, never repeat in a description what the schema says.
- Every batchPlay goes through `play(descriptors, what)`; every Photoshop change goes through `modal(name, doc, fn)` (executeAsModal + one history step, rolled back on
  error). Reads stay outside it. To look at something that needs a change first: `dryRun`
  (rolled back, selection restored).
- Photoshop enums are always `ps.constants.X` values (`constant(group, name)`), never strings.
- Plugin errors are `fail(code, message, hint)`; `toErr` maps Photoshop's errors (`number 9` -> `BUSY`).
- Path arguments are checked on the server (`assertAllowed`) before they reach the plugin.
- Results leave out defaults; destructive results say what went (`deleted`, `flattened`, `merged`).
- One version in `package.json`, `plugin/manifest.json` and `PLUGIN_VERSION` (static test). Bump it when the plugin
  changes so the panel shows which build runs.
- When real Photoshop behaves differently from `test/fake-ps.ts`, fix the fake first, then the code; check a fix with
  a mutation (the test must fail without it).
- A green `npm test` does not prove it works in Photoshop: run `npm run live` before calling a change done.
- `batch_play` file references go through the sandbox (`checkDescriptorPaths`) and become session tokens in the plugin.

## Photoshop quirks (found live, PS 27.10 / UXP 9.4)

- `Layer.scale(w, h, anchor)` rejects every anchor tried (`"middleCenter"`, `constants.AnchorPosition.MIDDLECENTER`):
  scale without one, then `translate` to the exact centre.
- batchPlay echoes each descriptor back: `batch_play` keeps only `get` results and ids of layers made.
- batchPlay does NOT throw when a descriptor fails: it returns `{_obj: "error", message, result}` in its place.
  Every call goes through `play()` (core.ts), which fails on it; never call `ps.action.batchPlay` directly.
- Duplicating a layer that has clipped layers above it can leave them unclipped, and moving a clipped layer releases
  its clip (seen live): `set_layer` re-clips after a move.
- Select Subject on a photo of leaves on black selects the whole layer; Blend If (`blendRange`) drops dark pixels.
- `createTextLayer` ignores `name` and names the layer after its contents: set `layer.name` afterwards.
- A fill / gradient layer made while a selection is active gets it as its mask (shapes: select, then make the layer).
- UXP Developer Tools' Reload only picks up builds made before it; the server compares `plugin/js/build.json` with
  the plugin's hello and warns in every result. Turn on Watch in UDT while developing.
- The sandbox's temp folder is the server's `os.tmpdir()` (macOS `/var/folders/...`), not `/private/tmp`.
- After a text change (size, contents) a layer's `bounds` stay stale until it moves: `centreAt` re-reads and corrects.
- Docs pages escape markup (`\<span ...\>`, `\<br/\>`) and wrap types as `` `<void>` ``: `clean()` (src/docs.ts) handles both.
- `constants.FlipAxis` does not exist (the docs list it): flip with the `flip` action descriptor (`set_layer`).
- `Document.historyStates` / `activeHistoryState` answer for the ACTIVE document, whichever document they are read
  from: `history` activates its document first, or undo would act on another document.
- `createPixelLayer` / `createLayerGroup` put the new layer on top whatever is selected (`createTextLayer` and fill
  layers follow the selection): `layer_ops` moves it when `above` is given.
- Photoshop 28.1 refuses to add a mask to a locked layer ("Make is not currently available"); 27.10 allowed it.
- Text boxes and warps are set through the text layer's `textKey` (`setTextKey`, text.ts). A box's `textShape` bounds are
  in POINTS (px * 72 / resolution) from `textClickPoint` (percent of the canvas). Lines that don't fit are hidden with
  no error: `hiddenText` measures in a taller box. An unknown `warpStyle` (`warpFishEye`) silently becomes `warpNone`.
- `imaging.getPixels` with `sourceBounds` AND `targetSize` returns the wrong region at some scales, and its returned
  `sourceBounds` are in scaled pixels: `preview` reads the region at full size and shrinks it itself (`shrinkPixels`).
- A `transform` descriptor's `quadrilateral` is ignored in every form tried: `fitCorners` uses a custom warp with 16 mesh
  points. It is exact on pixel layers; on a smart object it lands elsewhere (so pixels only).
- Painting acts on the selected CHANNEL: after work on a mask, select the RGB channel again (`onMask` does).
- `userMaskFeather` takes a plain number; with a pixel unit it becomes 0. `channelMixer`: a channel left out becomes 0.
- `colorRange` samples the visible image but is unavailable unless a pixel layer is selected.
- A shape layer ignores the `name` in its `make` descriptor: set `layer.name`. A polygon shape is made from the work path.
- Blend If's last value is written as `desaturate` (the string for its code), and it can't be read back.
- `layer.translate` does nothing, silently, on a shape layer that isn't selected: `selectLayer` first. In a descriptor's
  `grayscale` colour `gray` is ink: 0 is white, 100 black.
- With no layer selected, setting `layerEffects` fails ("Set is not currently available") even with an explicit target.
- `app.open` on a file that is already open returns the same document with its edits, not a fresh copy.
- Object Selection by box is `set` selection to a rectangle with `deepSelect: true` (undocumented, 28.1). Select Subject
  takes everything on a shrunk, flipped or partly off-canvas layer: select and mask first, scale or flip after.
- A smart object made from a clipped photo and its base has the base's `bounds`, but its transform spans the whole
  hidden photo: position it by `bounds`, not `placedBox`.
- Camera Raw runs from batchPlay (`Adobe Camera Raw Filter`, keys in `RAW_KEYS`), also as a smart filter; `$GrnA` (grain)
  does nothing, temperature needs `$WBal` `$Cst `, and a whole-number `$Ex12` is ignored (send 1.0001); an all-grey
  picture keeps its white balance. `getPixels` of a
  layer is trimmed to its content: `withRoom` before moving pixels past it. Text parts: `textStyleRange` in textKey, sizes in points; no
  `underline` value tried is accepted (it stays off, silently).
- `stroke` of the work path with the brush works (`using: {_class: "paintbrushTool"}`) but has no pressure: `paint` draws
  its own tapered stroke. `convertMode` needs `merge: false, rasterize: false` or Photoshop asks.
- `putPixels` with `replace: false` still overwrites its whole rectangle, transparent pixels included: blend first (`laidOver`).
- Selection bounds are clipped to the canvas.
- `layer.allLocked` only takes effect on the SELECTED layer (otherwise silently nothing); a locked layer silently
  ignores opacity and is not rasterized; a filter on a smart object becomes a smart filter without an error.
  Commands that change a layer call `selectLayer` first; `rasterizeChecked` verifies the result.
- A file Photoshop can't read (an Unsplash JPEG macOS opens fine) is placed as nothing and opened as undefined,
  with no error: `place_image` finds its layer by new id, `open_image` checks the document; re-saving fixes it.
- A new pixel layer / group goes inside the selected group (on top of it), else on top of the document.
- New layers go above the selected layer; a layer moved down stays selected, so later layers land under what is
  above it. Tools that make layers take `above`; the server instructions tell the model.
- Adjustment descriptors (levels, curves, hue/sat, brightness/contrast, black & white) store exactly what
  `add_adjustment` sends (read back live with batch_play `get`).
- Generative AI (28.1, seen live 2026-12-20): `syntheticFill` and `syntheticGenHarmonize` run from batchPlay without a dialog,
  the descriptors being those in Adobe's `Required/Essentials.atn`; they wait for Adobe's server (5-60 s: `GENERATE_TIMEOUT_MS`).
  Both make a smart object above the layer; Harmonize's `bounds` are the whole canvas and the cut-out stays visible under it.
  `Document.generativeUpscale` takes the whole composite, not "the selected layers" as the docs say. The AI sees only the
  target layer and those below it (`pictureAt` finds the photo). A generation has 3 results: `selectGeneratedVariation`
  `index` 0-2, on the selected layer, free. Parameters of every command, undocumented ones included, are in the dictionary
  inside the Photoshop binary (`strings`, search `/syntheticFill [(`).
