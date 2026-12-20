# Changelog

## 0.12.0

Photoshop's own AI. The plugin changed: reload it.

- New `generate`, only for when the user says to generate: the instructions, the guide and the tool itself tell the model to
  work on a real photo with the other tools, to ask when those can't do it, and never to generate text. No API key: it runs in Photoshop and spends credits of the Adobe account signed in there.
  - `fill` (1 credit): something new by prompt, or without one what is there is removed, inside `bounds` or the selection.
  - `expand` (1): more picture around the canvas, e.g. a square photo to a story.
  - `image` (1): a picture from text.
  - `harmonize` (5): a cut-out takes on the light, colour and shadow of the layers below.
  - `upscale` (5-10): the whole picture 2x or 4x, flattened into a new document; Photoshop 27.2+.
  - `variation` (free): a generation has 3 results; `preview variations` shows them side by side, `pick` chooses one.
- Every paid call needs `credits_ok: true`, the user's yes; without it nothing runs, a whole batch included. Results give
  the `credits` used and the session's total (from Adobe's rates: Photoshop gives plugins no balance).
- Only `upscale` is in Adobe's UXP docs. The others use the descriptors of the actions Adobe ships with Photoshop 28.1,
  so a Photoshop update can change them.
- Errors Photoshop gives without a message show what they hold instead of "[object Object]".

## 0.11.0

The plugin changed: reload it.

- `cutout` is gone. Cut out with `select` (shape `subject`, or `object` inside `bounds`) and `mask_layer_id`, as before:
  the photo stays whole and its edge can be fixed on the mask. The guide's photo topic has the steps.

## 0.10.0

What a designer and a retoucher still missed, as options on the tools there are. The plugin changed: reload it.

- `set_text` `styles`: parts of a text with their own font, size, colour, tracking, height or strike-through.
- `add_shape` type `path`: any curved shape from SVG path data, with holes, fitted into `bounds`.
- `paint`: `clone` and `heal` from a clean place; strokes curve through their points, `taper` thins their ends.
- `apply_filter`: `camera_raw` (exposure, highlights, shadows, temperature, clarity, dehaze ...; also as a smart filter)
  and `liquify` (push, grow, shrink).
- `canvas` `convert`: CMYK, RGB, Lab or greyscale and ICC profiles, layers kept. `export`: TIFF and PDF.
- `preview` of the whole document is at most 384 px while working (zooms 640, tiled 768). `final: true` gives the large one, 1024 px, for the
  end. In a real session nearly every preview had asked for 900-1100 px, over 5 times the tokens.
- The instructions no longer ask for a preview after changes the results already confirm (moves, sizes, wording).

## 0.9.0

Fewer previews and no outside scripts for cut-outs. The plugin changed: reload it.

- New `cutout`: a person or object from a photo file or a layer, cut at full size; `box` picks one object. On a plain
  background the background's colour is taken out of the edge. Refuses when Photoshop takes the whole picture.
- `select` shape `object`: the thing inside `bounds`.
- `review` also finds text mostly hidden behind a picture and cut-outs that end in a straight line; many small or
  near-the-edge texts are one line, and tiny decoration no longer has to line up.
- `preview` of a whole document stops at 768 px: zoom with `bounds` for detail.
- `get_document` gives the number of open documents when there are more than three; `documents: true` lists them.

## 0.8.1

The plugin changed: reload it.

- `set_style` selects its layer first: with no layer selected Photoshop refuses any effect change ("Set is not
  currently available").
- `open_image` refuses a file that is already open with unsaved edits (Photoshop returns that same document, so layers
  piled up on the old ones); `reuse: true` goes on in it. An unedited open file comes back with `already_open`.

## 0.8.0

Checking the work for fewer tokens. The plugin changed: reload it.

- `review`: finds text that is cut off, off the canvas, near the edge, small, low in contrast, covered or overlapping,
  uneven gaps and near-miss alignment, without an image.
- `preview`: 512 px by default (was 768, so less than half the tokens); `changed: true` shows only what changed since the
  last one; several `bounds`, or `comps: true` for every saved version, come tiled in one image.

## 0.7.0

A designer's daily work: masks, retouching, shapes, layout, mockups, grading. The plugin changed: reload it.

- `mask`: add, gradient fade, invert, density / feather / on-off, apply, delete.
- `paint`: colour, erase, hide / reveal (on the mask) and remove (content-aware), in a brush stroke, a rect / ellipse /
  polygon or the selection.
- `add_shape`: vector rectangles (rounded corners), ellipses, polygons and lines; solid, gradient and / or outlined.
- `align`: line layers up on the canvas or each other, and space them evenly or by a fixed gap.
- `select`: by colour, and the sky.
- `set_layer`: `corners` (perspective fit, pixel layers), `skew`, `blend_if`.
- `layer_ops`: `smart_object`, `replace_contents` (mockups).
- `apply_filter` `smart: true`: a filter that stays editable.
- `add_adjustment`: colour balance, exposure, channel mixer, selective colour.
- `guide` topics `retouch` and `layout`.

## 0.6.1

- `preview` `bounds` showed the wrong region when it also had to shrink it (Photoshop's `getPixels` gets `sourceBounds`
  with `targetSize` wrong); the plugin now shrinks the region itself. A layer preview's `bounds` are in canvas pixels.

## 0.6.0

The plugin changed: reload it in UXP Developer Tools.

- `preview` takes `bounds`: zoom in on a region instead of asking for a larger image.
- `set_text` takes `box` (a paragraph that wraps in a frame, in px; lines that don't fit are reported as
  `text_hidden` with the height they need, because Photoshop hides them silently) and `warp` (arc, flag, wave ...).
- `comps`: save, update, apply, list and delete layer comps (versions of a design in one document).
- `canvas` ops `save` (PSD / PSB / TIFF already on disk) and `close` (needs `document_id`; unsaved changes only with
  `discard: true`). Neither can open a dialog.
- `batch`: up to 50 tool calls in one, with `"$name.id"` / `"$1.id"` references, shared `defaults`, every step checked
  before any runs, and `preview` allowed as a step. A failed step stops it; `resume` sends only the fix, because the
  server keeps the other steps and results.
- `guide` (needs no Photoshop): a map of every tool, recipes whose examples are checked against the schemas, and any
  tool's arguments as a signature generated from its schema, enough to call it through `batch`.
- Server instructions: call `guide` first, work in batches, don't re-read results, and design rules.
- `preview` defaults to 768 px (was 1024): about 44% fewer image tokens.
- The advertised schemas lose more noise (types implied by enums, array minimums, `set_style`'s repeated blend lists);
  fractional numbers in results are rounded to 6 digits.
- A wrong argument name gets "did you mean layer_id?".
- Live suite: masks an unlocked layer (Photoshop 28.1 refuses one on a locked layer).

## 0.5.6

- `set_style` gets `bevel` (style, technique, size, depth, angle, altitude, colours) and `gradient_overlay`: metal
  type without raw descriptors (both proven live on the Jungle Quest poster). Shadow / glow `spread` is a percentage
  (it was sent in pixels).
- `set_layer above / below` keeps a clipped layer clipped: Photoshop releases the clip when a layer moves.

## 0.5.5

- `set_layer clip` changes nothing when the layer already is (un)clipped: Photoshop threw "Release Clipping Mask is
  not currently available".
- `place_image` takes `above`, like the other tools that make layers.

## 0.5.4

- Every batchPlay call checks its results: Photoshop does not throw when a descriptor fails, it returns
  `{_obj: "error", message}` in its place (seen live), so `batch_play` reported success for failed steps and the
  plugin's own descriptors (place, select subject, masks, fills, styles, flip, merge) could fail silently. Now the
  call fails with the step and Photoshop's message, and a `batch_play` is rolled back as a whole.

## 0.5.3

- `place_image` finds the placed layer by comparing layer ids, and fails if none appeared: Photoshop places nothing,
  without an error, for a file it can't read (seen live with an Unsplash JPEG), and the selected layer used to be
  moved, scaled and renamed as if it were the image. `open_image` fails clearly too. The hint says how to re-save.

## 0.5.2

- `set_layer`, `apply_filter` and `layer_ops` select their layer first: Photoshop's lock follows the selection, so
  unlocking a layer that wasn't selected silently did nothing (and a locked layer ignores opacity). Unlock comes
  before the other changes, lock after; the result says whether the layer is locked.
- Rasterizing is checked: a layer that stays a smart object fails with a hint instead of the filter silently
  becoming a smart filter.
- New layers / groups with `above` stay at that level even when a group is selected (Photoshop nests them inside).

## 0.5.1

- `layer_ops` new_layer / new_group with `above`: Photoshop puts a new pixel layer or group on top whatever is
  selected (seen live), so the layer is moved explicitly.
- Live suite: selection bounds are clipped to the canvas; the filter step reports the layer kind after rasterize.

## 0.5.0

- The advertised tool list is slimmed (~9.1k -> ~6.0k tokens per request); zod still validates the full schemas.
- Schema errors come back as `{error:{code:"BAD_ARGS",message,hint}}` like every other error.
- `batch_play`: every `_path` must be inside the allowed folders; the plugin turns it into a session token, so
  saving and opening through descriptors works inside the sandbox only.
- `get_document`: `max_layers` (default 300; the rest are counted) and `parent_id` for big PSDs.
- Minimum Photoshop 26.9 (setting `activeLayers` needs it); tested on 27.10.
- `npm run live` checks every tool against real Photoshop (`--record` adds record_actions);
  `npm run check-api` checks the declared API against Adobe's reference; `npm run package` builds a `.ccx`.
- LICENSE (MIT), CI workflow, tests named by tool group.

## 0.4.1

- `history` activates its document first: Photoshop answers history for the active document only.
- `set_layer flip` uses the flip action descriptor (`constants.FlipAxis` is missing in Photoshop 27.10).
- `set_text` and new layers / groups take `above`; the instructions explain where new layers go.

## 0.4.0

- Layers: `set_layer`, `layer_ops`. Document: `canvas`, `history`. Looks: `apply_filter`, `add_fill`,
  `add_adjustment`, `set_style`. Docs: `uxp_docs` (Adobe's reference, cached).
- `set_text` re-centres until the stale bounds Photoshop reports after a resize are correct.

## 0.3.0

- `set_text`, `find_fonts`, `select`, `sample_colors`, `export`, `record_actions`.
- Plugin split into files joined at build time, with a build hash: a missed reload is reported in every result.
- `batch_play` returns only new information (Photoshop echoes descriptors); a too-large result from a change says
  it ran.

## 0.2.0

- `batch_play`. `place_image` scales without an anchor (Photoshop rejects every anchor value).

## 0.1.0

- Server, WebSocket bridge, UXP plugin; `get_document`, `create_document`, `open_image`, `place_image`, `preview`.
