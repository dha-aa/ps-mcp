// Live suite against real Photoshop (not part of npm test): npm run live   (node test/live.ts --yes [--record] [--credits])
// Needs Photoshop with the plugin loaded and its panel open. Creates documents named "mcp-live*"; closes none.
// Every tool gets a step that checks what Photoshop really did (read back, not just "no error"). --record also
// checks record_actions: it asks you to do one thing in Photoshop by hand. --credits also runs generate: it spends
// credits of the Adobe account signed in to Photoshop.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { pngBytes, writePng } from "./png.ts";

if (!process.argv.includes("--yes")) {
  console.error("This creates documents in the running Photoshop. Run with --yes (npm run live).");
  process.exit(2);
}

// Inside the default sandbox (home), so the server accepts the paths.
const dir = join(homedir(), ".photoshop-mcp", "live");
mkdirSync(dir, { recursive: true });
const ref = writePng(join(dir, "ref-800x600.png"), 800, 600);

const client = new Client({ name: "live", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [new URL("../dist/index.js", import.meta.url).pathname], env: { ...getDefaultEnvironment(), TMPDIR: process.env.TMPDIR ?? "", PS_MCP_CONNECT_WAIT_MS: "8000" } }),
);

type Json = any;
let failed = 0;
let passed = 0;
async function call(name: string, args: Record<string, unknown> = {}): Promise<{ json: Json; isError: boolean; content: Json[]; warning?: string }> {
  const r = (await client.callTool({ name, arguments: args }, { timeout: 320_000 })) as { content: Json[]; isError?: boolean };
  const texts = r.content.filter((c) => c.type === "text").map((c) => c.text as string);
  const parse = (t: string) => {
    try {
      return JSON.parse(t);
    } catch {
      return t;
    }
  };
  const warning = texts.map(parse).find((x) => x && x.warning)?.warning;
  return { json: parse(texts[0] ?? "{}"), isError: r.isError === true, content: r.content, warning };
}
async function must(name: string, args: Record<string, unknown> = {}): Promise<Json> {
  const r = await call(name, args);
  if (r.isError) throw new Error(`${name}: ${JSON.stringify(r.json)}`);
  return r.json;
}
async function step(name: string, fn: () => Promise<string | void>) {
  try {
    const note = await fn();
    passed++;
    console.log(`PASS ${name}${note ? "  " + note : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}  ${e instanceof Error ? e.message : JSON.stringify(e)}`);
  }
}
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}
const near = (a: number[], b: number[], tol = 1) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
const centre = (b: number[]) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const names = async (doc: number) => ((await must("get_document", { document_id: doc, depth: 1 })).document.layers as Json[]).map((l) => l.name);
const stored = async (doc: number, layer: number) =>
  (await must("batch_play", { document_id: doc, descriptors: [{ _obj: "get", _target: [{ _ref: "property", _property: "adjustment" }, { _ref: "layer", _id: layer }, { _ref: "document", _id: doc }] }] })).results[0].adjustment[0];

let doc = 0;
let photo = 0;
let text = 0;

// ---------------------------------------------------------------- connection and documents
await step("connect, plugin build matches the server", async () => {
  const r = await call("get_document");
  ok(!r.isError || r.json.error.code !== "BRIDGE_DOWN", "Photoshop is not connected: open the Photoshop MCP panel");
  ok(!r.warning, r.warning ?? "");
});
await step("create_document", async () => {
  doc = (await must("create_document", { width: 800, height: 600, name: "mcp-live" })).document.id;
  ok(doc > 0, "no id");
});
await step("place_image fit none / contain / cover, from a path and from base64", async () => {
  const a = await must("place_image", { path: ref, document_id: doc, fit: "none", x: 400, y: 300, name: "ref-none" });
  ok(near(a.box, [0, 0, 800, 600]), "none box " + JSON.stringify(a.box));
  const b = await must("place_image", { path: ref, document_id: doc, opacity: 40, locked: true, name: "Photo" });
  ok(near(b.box, [0, 0, 800, 600]), "contain box " + JSON.stringify(b.box));
  photo = b.layer.id;
  const c = await must("place_image", { data: pngBytes(200, 100).toString("base64"), document_id: doc, fit: "cover", name: "from-data" });
  ok(near(c.box, [-200, 0, 1000, 600]), "cover box " + JSON.stringify(c.box));
});
await step("get_document shows opacity, lock, kinds; max_layers counts the rest", async () => {
  const d = (await must("get_document", { document_id: doc })).document;
  const p = d.layers.find((l: Json) => l.id === photo);
  ok(p && p.opacity === 40 && p.locked === true && p.kind === "smartObject", JSON.stringify(p));
  const small = await must("get_document", { document_id: doc, max_layers: 1 });
  ok(small.document.layers_not_shown >= 3 && small.hint, JSON.stringify(small).slice(0, 200));
});
await step("preview: a real JPEG at the asked size; one layer", async () => {
  const r = await call("preview", { document_id: doc, max_edge: 320 });
  const img = r.content.find((c) => c.type === "image");
  ok(img && Buffer.from(img.data, "base64").subarray(0, 2).toString("hex") === "ffd8", "not a JPEG");
  ok(r.json.width === 320 && r.json.height === 240, JSON.stringify(r.json));
  ok(!(await call("preview", { document_id: doc, layer_id: photo, max_edge: 200 })).isError, "layer preview failed");
});

// ---------------------------------------------------------------- text, selection, colours
await step("find_fonts and set_text: font used, name kept, centred; edit after resize stays centred", async () => {
  ok((await must("find_fonts", { query: "impact", limit: 3 })).total >= 1, "Impact not found");
  const t = await must("set_text", { document_id: doc, text: "HELLO\nWORLD", font: "Impact", size: 80, color: [1, 0.5, 0], caps: "all", align: "center", leading: 76, name: "Title" });
  ok(t.font === "Impact" && t.layer.name === "Title", JSON.stringify(t));
  text = t.layer.id;
  const e = await must("set_text", { document_id: doc, layer_id: text, size: 40, x: 200, y: 150 });
  ok(near(centre(e.bounds), [200, 150]), "centre " + JSON.stringify(centre(e.bounds)));
  const s = await must("set_text", { document_id: doc, layer_id: text, font: "NoSuchFont-Bold" });
  ok(typeof s.font_substituted === "string", "missing font not reported");
});
await step("select: shapes and modes, subject into a mask, a layer's pixels, none", async () => {
  ok(near((await must("select", { document_id: doc, shape: "rect", bounds: [10, 20, 110, 120] })).selection, [10, 20, 110, 120]), "rect");
  // Photoshop clips the selection's bounds to the canvas (top -5 -> 0).
  const e = (await must("select", { document_id: doc, shape: "ellipse", bounds: [200, 0, 300, 50], mode: "add", expand: 5 })).selection;
  ok(near(e, [5, 0, 305, 125], 2), "ellipse add + expand " + JSON.stringify(e));
  // Photoshop 28.1 refuses a mask on a locked layer (27.10 made it).
  await must("set_layer", { document_id: doc, layer_id: photo, locked: false });
  const m = await must("select", { document_id: doc, shape: "subject", layer_id: photo, mask_layer_id: photo });
  await must("set_layer", { document_id: doc, layer_id: photo, locked: true });
  ok(m.mask_on === photo, JSON.stringify(m));
  ok((await must("select", { document_id: doc, shape: "layer", layer_id: text })).selection, "layer pixels");
  ok((await must("select", { document_id: doc, shape: "none" })).selection === null, "none");
});
await step("sample_colors: points and palette", async () => {
  const c = await must("sample_colors", { document_id: doc, points: [[5, 5]], palette: 4 });
  ok(c.points[0].hex && c.palette.length >= 1, JSON.stringify(c).slice(0, 200));
});

// ---------------------------------------------------------------- layers, looks
let red = 0;
await step("add_fill solid and shaped gradient; set_layer properties (blend constants)", async () => {
  red = (await must("add_fill", { document_id: doc, type: "solid", color: [0.9, 0.2, 0.2], name: "Red", opacity: 60, blend: "multiply" })).layer.id;
  const g = await must("add_fill", { document_id: doc, type: "gradient", gradient: "radial", colors: [{ color: [1, 1, 0] }, { color: [1, 0, 0.5], opacity: 0 }], shape: "ellipse", bounds: [100, 100, 300, 300], name: "Sun" });
  ok(near(g.layer.bounds, [100, 100, 300, 300]), "shaped fill bounds " + JSON.stringify(g.layer.bounds));
  const s = await must("set_layer", { document_id: doc, layer_id: red, opacity: 70, blend: "soft_light", fill_opacity: 80 });
  ok(s.opacity === 70 && s.blend === "softLight", JSON.stringify(s));
});
await step("set_layer transforms keep the centre; flip (no FlipAxis in Photoshop 27.10)", async () => {
  const before = centre((await must("get_document", { document_id: doc })).document.layers.find((l: Json) => l.id === text).bounds);
  const r = await must("set_layer", { document_id: doc, layer_id: text, scale: 150, rotate: 10, flip: "horizontal" });
  ok(near(centre(r.bounds), before, 1.5), `centre moved ${JSON.stringify(before)} -> ${JSON.stringify(centre(r.bounds))}`);
  await must("set_layer", { document_id: doc, layer_id: text, flip: "both" });
});
await step("stacking: front, back, above, below; new text and layers take above", async () => {
  await must("set_layer", { document_id: doc, layer_id: red, order: "front" });
  ok((await names(doc))[0] === "Red", "front");
  await must("set_layer", { document_id: doc, layer_id: red, below: photo });
  const n = await names(doc);
  ok(n.indexOf("Red") === n.indexOf("Photo") + 1, "below: " + n.join(","));
  const t = await must("set_text", { document_id: doc, text: "LOW", size: 20, above: red, name: "Low" });
  const n2 = await names(doc);
  ok(n2.indexOf("Low") === n2.indexOf("Red") - 1, "text above: " + n2.join(","));
  const l = await must("layer_ops", { document_id: doc, op: "new_layer", name: "Paint", above: t.layer.id });
  const n3 = await names(doc);
  ok(n3.indexOf("Paint") === n3.indexOf("Low") - 1, "new layer above: " + n3.join(","));
  await must("layer_ops", { document_id: doc, op: "delete", layer_ids: [l.layer.id, t.layer.id] });
});
await step("layer_ops: duplicate, group, merge, rasterize", async () => {
  const d = await must("layer_ops", { document_id: doc, op: "duplicate", layer_ids: [text], name: "Title copy" });
  const g = await must("layer_ops", { document_id: doc, op: "group", layer_ids: [text, d.layers[0].id], name: "Texts" });
  ok(g.layer.kind === "group", JSON.stringify(g));
  const p = await must("layer_ops", { document_id: doc, op: "new_layer", name: "Paint" });
  const m = await must("layer_ops", { document_id: doc, op: "merge", layer_ids: [p.layer.id, red], name: "Merged" });
  ok(m.layer.name === "Merged", JSON.stringify(m));
});
await step("apply_filter: smart object refused with a hint, then rasterize + blur / noise / unsharp", async () => {
  const r = await call("apply_filter", { document_id: doc, layer_id: photo, filter: "gaussian_blur", radius: 2 });
  ok(r.isError && r.json.error.code === "BAD_ARGS" && /rasterize/.test(r.json.error.hint), JSON.stringify(r.json));
  await must("set_layer", { document_id: doc, layer_id: photo, locked: false });
  const r1 = await must("apply_filter", { document_id: doc, layer_id: photo, filter: "gaussian_blur", radius: 2, rasterize: true });
  ok(r1.layer.kind === "pixel", "after rasterize + blur the layer is " + JSON.stringify(r1.layer));
  await must("apply_filter", { document_id: doc, layer_id: photo, filter: "add_noise", amount: 5, monochromatic: true });
  await must("apply_filter", { document_id: doc, layer_id: photo, filter: "unsharp_mask", amount: 80, radius: 1.5, threshold: 2 });
});
await step("add_adjustment: Photoshop stores exactly the values sent", async () => {
  const lv = (await must("add_adjustment", { document_id: doc, type: "levels", input: [15, 240], gamma: 1.1 })).layer.id;
  const cv = (await must("add_adjustment", { document_id: doc, type: "curves", points: [[0, 20], [128, 120], [255, 240]] })).layer.id;
  const hs = (await must("add_adjustment", { document_id: doc, type: "hue_saturation", hue: 10, saturation: -30 })).layer.id;
  const bc = (await must("add_adjustment", { document_id: doc, type: "brightness_contrast", brightness: 10, contrast: 20 })).layer.id;
  for (const type of ["vibrance", "black_white", "photo_filter", "gradient_map", "posterize", "threshold", "invert"]) await must("add_adjustment", { document_id: doc, type, opacity: 5 });
  const l = (await stored(doc, lv)).adjustment[0];
  ok(near(l.input, [15, 240]) && Math.abs(l.gamma - 1.1) < 0.01, "levels " + JSON.stringify(l));
  ok((await stored(doc, cv)).adjustment[0].curve[1].vertical === 120, "curves");
  ok((await stored(doc, hs)).adjustment[0].saturation === -30, "hue/sat");
  const b = await stored(doc, bc);
  ok(b.brightness === 10 && b.center === 20, "brightness/contrast " + JSON.stringify(b));
});
await step("set_style: add, keep, turn off, clear", async () => {
  const a = await must("set_style", { document_id: doc, layer_id: text, stroke: { size: 4, color: [0, 0, 0] }, drop_shadow: { opacity: 50 } });
  ok(a.effects.join() === "stroke,drop_shadow", JSON.stringify(a.effects));
  const b = await must("set_style", { document_id: doc, layer_id: text, outer_glow: { size: 20 }, inner_glow: { size: 5 }, color_overlay: { color: [0, 0.5, 1], opacity: 40 } });
  ok(b.effects.length === 5, JSON.stringify(b.effects));
  ok((await must("set_style", { document_id: doc, layer_id: text, drop_shadow: false })).effects.indexOf("drop_shadow") < 0, "off");
  ok((await must("set_style", { document_id: doc, layer_id: text, stroke: { size: 2 }, clear: true })).effects.join() === "stroke", "clear");
});

// ---------------------------------------------------------------- history, canvas, export, docs
await step("history acts on its own document even when another is active", async () => {
  const other = (await must("create_document", { width: 50, height: 50, name: "mcp-live-other" })).document.id;
  const l = await must("history", { document_id: doc, op: "list", limit: 3 });
  ok(/set_style/.test(l.states[l.states.length - 1].name), "listed another document's history: " + JSON.stringify(l.states));
  const u = await must("history", { document_id: doc, op: "undo" });
  ok(/set_style/.test(u.current.name), "undo landed on " + JSON.stringify(u.current));
  await must("history", { document_id: doc, op: "redo" });
  ok((await must("history", { document_id: other, op: "list" })).total <= 2, "the other document was touched");
});
await step("canvas: resize canvas, crop, resize image (aspect kept), rotate, flatten, trim", async () => {
  ok((await must("canvas", { document_id: doc, op: "resize_canvas", width: 900, height: 700 })).document.width === 900, "canvas");
  ok((await must("canvas", { document_id: doc, op: "crop", bounds: [50, 50, 850, 650] })).document.width === 800, "crop");
  const r = await must("canvas", { document_id: doc, op: "resize_image", width: 400 });
  ok(r.document.height === 300, "aspect " + JSON.stringify(r.document));
  ok((await must("canvas", { document_id: doc, op: "rotate", angle: 90 })).document.width === 300, "rotate");
  ok((await must("canvas", { document_id: doc, op: "flatten" })).flattened > 3, "flatten");
  await must("canvas", { document_id: doc, op: "trim" });
});
await step("export PNG / JPEG / PSD (files really written); open_image", async () => {
  for (const ext of ["png", "jpg", "psd"]) ok((await must("export", { document_id: doc, path: join(dir, "live." + ext), overwrite: true })).bytes > 0, ext);
  ok((await call("export", { document_id: doc, path: join(dir, "live.png") })).json.error.code === "EXISTS", "no EXISTS");
  ok((await must("open_image", { path: join(dir, "live.png") })).document.width === 300, "open_image");
});
await step("batch_play: a sandboxed save through a session token", async () => {
  await must("batch_play", { document_id: doc, descriptors: [{ _obj: "save", as: { _obj: "photoshop35Format" }, in: { _path: join(dir, "live-bp.psd"), _kind: "local" }, copy: true }] });
  ok((await call("batch_play", { descriptors: [{ _obj: "open", null: { _path: "/etc/hosts", _kind: "local" } }] })).json.error.code === "FORBIDDEN", "sandbox");
});
await step("uxp_docs: search and one section", async () => {
  ok((await must("uxp_docs", { query: "applyGaussianBlur", limit: 2 })).hits[0].section === "applyGaussianBlur", "search");
  ok(/Parameters/.test((await must("uxp_docs", { page: "ps-reference/classes/layer", section: "applyMotionBlur" })).text), "section");
});

await step("set_text box at 144 ppi: wraps in the frame, reports hidden lines, survives a size change; warp", async () => {
  const d = (await must("create_document", { width: 800, height: 600, resolution: 144, name: "mcp-live text" })).document.id;
  const words = "The quick brown fox jumps over the lazy dog again and again until the box is full of words";
  const a = await must("set_text", { document_id: d, text: words, size: 40, box: [50, 60, 350, 460], align: "center", name: "Body" });
  ok(a.bounds[0] >= 45 && a.bounds[2] <= 360 && a.bounds[1] >= 50 && a.bounds[3] > 300 && a.bounds[3] <= 460, "box " + a.bounds);
  ok(!a.text_hidden, "fits but reported hidden: " + JSON.stringify(a.text_hidden));
  const b = await must("set_text", { document_id: d, layer_id: a.layer.id, size: 80 });
  ok(b.text_hidden && b.text_hidden.box_height === 400 && b.text_hidden.text_height > 400, "hidden lines not reported " + JSON.stringify(b));
  ok(b.bounds[2] <= 360 && b.bounds[3] <= 470, "the real box was not put back " + b.bounds);
  const flat = await must("set_text", { document_id: d, text: "CURVED", size: 60, x: 580, y: 200 });
  const arc = await must("set_text", { document_id: d, layer_id: flat.layer.id, warp: { style: "arc", bend: 60 }, x: 580, y: 200 });
  const h = (x: number[]) => x[3] - x[1];
  ok(h(arc.bounds) > h(flat.bounds) * 1.3, `warp did nothing ${flat.bounds} -> ${arc.bounds}`);
  ok(near(centre(arc.bounds), [580, 200], 1.5), "warped text not centred " + arc.bounds);
  const z = await call("preview", { document_id: d, bounds: [50, 60, 350, 260], max_edge: 600 });
  ok(near(z.json.bounds, [50, 60, 350, 260]) && z.json.width === 300, "zoom " + JSON.stringify(z.json));
  // A zoom that also shrinks: Photoshop's own scaling returned another region. Open the preview and read its colours.
  await must("add_fill", { document_id: d, type: "solid", color: [1, 0, 0], shape: "rect", bounds: [400, 300, 600, 500] });
  await must("add_fill", { document_id: d, type: "solid", color: [0, 0, 1], shape: "rect", bounds: [600, 300, 800, 500] });
  const half = await call("preview", { document_id: d, bounds: [400, 300, 800, 500], max_edge: 200 });
  ok(near(half.json.bounds, [400, 300, 800, 500]) && half.json.width === 200, "half zoom " + JSON.stringify(half.json));
  const shot = (await must("open_image", { data: half.content.find((c) => c.type === "image").data })).document.id;
  const px = (await must("sample_colors", { document_id: shot, points: [[20, 50], [180, 50]] })).points.map((p: Json) => p.rgb);
  await must("canvas", { op: "close", document_id: shot });
  ok(px[0][0] > 0.9 && px[0][2] < 0.1 && px[1][2] > 0.9 && px[1][0] < 0.1, "zoom shows the wrong region " + JSON.stringify(px));
  ok((await must("canvas", { op: "close", document_id: d, discard: true })).discarded_changes, "close");
});
await step("comps switch versions; save and close without a dialog", async () => {
  const d = (await must("create_document", { width: 300, height: 200, name: "mcp-live comps" })).document.id;
  const l = (await must("add_fill", { document_id: d, type: "solid", color: [1, 0, 0], name: "Red" })).layer.id;
  const at = async () => (await must("sample_colors", { document_id: d, points: [[10, 10]] })).points[0].hex.toLowerCase();
  await must("comps", { document_id: d, op: "save", name: "On" });
  await must("set_layer", { document_id: d, layer_id: l, visible: false });
  await must("comps", { document_id: d, op: "save", name: "Off" });
  await must("comps", { document_id: d, op: "apply", name: "On" });
  ok(/ff0000|fe0000/.test(await at()), "On: " + (await at()));
  await must("comps", { document_id: d, op: "apply", name: "Off" });
  ok(/ffffff/.test(await at()), "Off: " + (await at()));
  await must("comps", { document_id: d, op: "delete", name: "Off" });
  ok((await must("comps", { document_id: d, op: "list" })).comps.length === 1, "delete");
  ok((await call("canvas", { op: "close", document_id: d })).json.error?.code === "BAD_ARGS", "closed with unsaved changes");
  ok((await call("canvas", { op: "save", document_id: d })).json.error?.code === "BAD_ARGS", "save without a file");
  await must("export", { document_id: d, path: join(dir, "comps.psd"), as_copy: false, overwrite: true });
  await must("set_layer", { document_id: d, layer_id: l, visible: true });
  ok(/comps\.psd$/.test((await must("canvas", { op: "save", document_id: d })).saved), "save");
  ok(!(await must("canvas", { op: "close", document_id: d })).discarded_changes, "saved, so nothing to discard");
  ok(!((await must("get_document", { documents: true })).documents ?? []).some((x: Json) => x.id === d), "still open");
});
await step("mask and paint: gradient fade, invert, hide, erase, colour, remove; read back from the pixels", async () => {
  const d = (await must("create_document", { width: 600, height: 400, name: "mcp-live retouch" })).document.id;
  const at = async (...points: number[][]) => ((await must("sample_colors", { document_id: d, points })).points as Json[]).map((p) => p.rgb as number[]);
  const red = (c: number[]) => c[0] > 0.9 && c[1] < 0.1;
  const white = (c: number[]) => c.every((v) => v > 0.95);
  const l = (await must("layer_ops", { document_id: d, op: "new_layer", name: "Px" })).layer.id;
  await must("paint", { document_id: d, layer_id: l, op: "paint", area: "rect", bounds: [0, 0, 600, 400], color: [1, 0, 0] });
  ok((await at([300, 200])).every(red), "paint rect");
  await must("mask", { document_id: d, layer_id: l, op: "gradient", from: [0, 200], to: [600, 200] });
  let [a, b, c] = await at([5, 200], [300, 200], [595, 200]);
  ok(red(a) && white(c) && b[1] > 0.25 && b[1] < 0.75, "gradient mask " + JSON.stringify([a, b, c]));
  await must("mask", { document_id: d, layer_id: l, op: "invert" });
  [a, c] = await at([5, 200], [595, 200]);
  ok(white(a) && red(c), "invert " + JSON.stringify([a, c]));
  await must("mask", { document_id: d, layer_id: l, op: "set", enabled: false, feather: 4 });
  ok((await at([5, 200])).every(red), "disabled mask");
  await must("mask", { document_id: d, layer_id: l, op: "delete" });
  await must("paint", { document_id: d, layer_id: l, op: "hide", area: "stroke", points: [[100, 100], [300, 100]], size: 40, feather: 2 });
  let s = await at([100, 100], [200, 100], [300, 100], [200, 140], [350, 100]);
  ok(s.slice(0, 3).every(white) && s.slice(3).every(red), "hide stroke " + JSON.stringify(s));
  await must("paint", { document_id: d, layer_id: l, op: "reveal", area: "ellipse", bounds: [80, 80, 120, 120] });
  ok(red((await at([100, 100]))[0]) && white((await at([200, 100]))[0]), "reveal");
  // After painting on the mask, painting must hit the pixels again.
  await must("paint", { document_id: d, layer_id: l, op: "paint", area: "rect", bounds: [400, 300, 440, 340], color: [0, 0, 1] });
  ok((await at([420, 320]))[0][2] > 0.9, "paint after mask work");
  await must("paint", { document_id: d, layer_id: l, op: "remove", area: "rect", bounds: [390, 290, 450, 350] });
  ok(red((await at([420, 320]))[0]), "remove: the blue square is still there");
  await must("paint", { document_id: d, layer_id: l, op: "erase", area: "rect", bounds: [500, 0, 600, 100] });
  ok(white((await at([550, 50]))[0]), "erase");
  await must("mask", { document_id: d, layer_id: l, op: "apply" });
  ok((await call("mask", { document_id: d, layer_id: l, op: "invert" })).json.error?.code === "BAD_ARGS", "mask still there after apply");
  await must("select", { document_id: d, shape: "color", color: [1, 0, 0], fuzziness: 30 });
  await must("add_adjustment", { document_id: d, type: "hue_saturation", hue: 120 });
  const h = (await at([300, 250], [550, 50]));
  ok(h[0][1] > 0.8 && h[0][0] < 0.2 && white(h[1]), "colour selection as a mask " + JSON.stringify(h));
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("add_shape, align, corners, Blend If, skew, smart objects, smart filter, colour adjustments", async () => {
  const d = (await must("create_document", { width: 800, height: 600, name: "mcp-live layout" })).document.id;
  const at = async (...points: number[][]) => ((await must("sample_colors", { document_id: d, points })).points as Json[]).map((p) => p.rgb as number[]);
  const white = (c: number[]) => c.every((v) => v > 0.95);
  const mk = async (bounds: number[], name: string) => (await must("add_shape", { document_id: d, type: "rect", bounds, radius: 30, color: [1, 0, 0], name })).layer;
  const A = await mk([50, 50, 150, 150], "A");
  ok(A.name === "A" && near(A.bounds, [50, 50, 150, 150]), JSON.stringify(A));
  ok(white((await at([52, 52]))[0]) && (await at([100, 100]))[0][1] < 0.1, "rounded corner");
  const B = await mk([300, 200, 450, 300], "B");
  const C = await mk([600, 400, 700, 450], "C");
  const r = (await must("align", { document_id: d, layer_ids: [A.id, B.id, C.id], distribute: "horizontal", gap: 25, y: "middle" })).layers;
  ok(near(r[0].bounds, [200, 250, 300, 350]) && near(r[1].bounds, [325, 250, 475, 350]) && near(r[2].bounds, [500, 275, 600, 325]), "align " + JSON.stringify(r));
  const t = (await must("add_shape", { document_id: d, type: "polygon", points: [[100, 400], [200, 400], [150, 500]], stroke: { color: [0, 0, 1], width: 10 }, name: "Tri" })).layer;
  ok(t.name === "Tri" && white((await at([150, 440]))[0]), "outlined polygon");
  const line = (await must("add_shape", { document_id: d, type: "line", points: [[400, 500], [700, 500]], width: 10, color: [0, 0.6, 0] })).layer;
  ok(near(line.bounds, [400, 495, 700, 505]), "line " + line.bounds);
  await must("set_layer", { document_id: d, layer_id: t.id, skew: [20, 0] });

  const p = (await must("place_image", { document_id: d, path: ref, fit: "none", name: "Shot" })).layer.id;
  ok((await call("set_layer", { document_id: d, layer_id: p, corners: [[100, 100], [500, 160], [460, 400], [140, 480]] })).json.error?.code === "BAD_ARGS", "corners on a smart object");
  const f = await must("set_layer", { document_id: d, layer_id: p, corners: [[100, 100], [500, 160], [460, 400], [140, 480]], rasterize: true });
  ok(near(f.bounds, [100, 100, 500, 480], 2), "corners " + f.bounds);

  const q = (await must("add_fill", { document_id: d, type: "gradient", colors: [{ color: [0, 0, 0] }, { color: [1, 1, 1] }], angle: 0, name: "Ramp" })).layer.id;
  const under = (await must("add_fill", { document_id: d, type: "solid", color: [1, 0, 1], name: "Under" })).layer.id;
  await must("set_layer", { document_id: d, layer_id: under, below: q });
  await must("set_layer", { document_id: d, layer_id: q, blend_if: { this: [100, 110, 255, 255] } });
  const bi = await at([40, 20], [760, 20]);
  ok(bi[0][0] > 0.9 && bi[0][1] < 0.1 && bi[0][2] > 0.9 && bi[1][1] > 0.85, "Blend If " + JSON.stringify(bi));

  const s = (await must("layer_ops", { document_id: d, op: "smart_object", layer_ids: [A.id, B.id], name: "Cards" })).layer;
  ok(s.kind === "smartObject" && s.name === "Cards", JSON.stringify(s));
  const rep = (await must("layer_ops", { document_id: d, op: "replace_contents", layer_ids: [s.id], path: ref })).layers[0];
  ok(rep.kind === "smartObject", "replace " + JSON.stringify(rep));
  const sf = await must("apply_filter", { document_id: d, layer_id: rep.id, filter: "gaussian_blur", radius: 5, smart: true });
  ok(sf.layer.kind === "smartObject", "smart filter " + JSON.stringify(sf));
  for (const [args, key] of [[{ type: "color_balance", midtones: [20, 0, -30] }, "colorBalance"], [{ type: "exposure", exposure: 0.5 }, "exposure"], [{ type: "selective_color", corrections: { blues: [10, 0, -20, 0] } }, "selectiveColor"], [{ type: "channel_mixer", mix: { red: [80, 20, 0] } }, "channelMixer"]] as const) {
    const id = (await must("add_adjustment", { document_id: d, ...args })).layer.id;
    const got = await stored(d, id);
    ok(got._obj === key, key + " " + JSON.stringify(got));
    if (key === "channelMixer") ok(got.grain.grain._value === 100 && got.red.red._value === 80, "channel mixer lost a channel");
  }
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("set_style with no layer selected; open_image refuses a file open with edits", async () => {
  const d = (await must("create_document", { width: 200, height: 200, name: "mcp-live fixes" })).document.id;
  const l = (await must("add_shape", { document_id: d, type: "rect", bounds: [50, 50, 150, 150], color: [1, 0, 0] })).layer.id;
  await must("set_style", { document_id: d, layer_id: l, drop_shadow: { size: 10 } });
  await must("batch_play", { document_id: d, descriptors: [{ _obj: "selectNoLayers", _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }] }] });
  ok((await must("set_style", { document_id: d, layer_id: l, drop_shadow: false })).effects.length === 0, "effect still on");
  await must("canvas", { op: "close", document_id: d, discard: true });
  const path = writePng(join(dir, "twice.png"), 120, 90);
  const a = await must("open_image", { path });
  ok(!a.already_open, "fresh file marked as already open");
  ok((await must("open_image", { path })).already_open === true, "unedited: not marked");
  await must("layer_ops", { document_id: a.document.id, op: "new_layer" });
  const no = (await call("open_image", { path })).json;
  ok(no.error?.code === "EXISTS" && no.error.hint.includes(String(a.document.id)), JSON.stringify(no));
  ok((await must("open_image", { path, reuse: true })).document.id === a.document.id, "reuse");
  await must("canvas", { op: "close", document_id: a.document.id, discard: true });
  const b = await must("open_image", { path });
  ok(!b.already_open && (await names(b.document.id)).length === 1, "not a fresh copy");
  await must("canvas", { op: "close", document_id: b.document.id });
});
await step("cut out with select: the subject, then the thing in a box, as a mask that scales with the photo; review sees hidden text", async () => {
  const p = (await must("create_document", { width: 1200, height: 900, name: "mcp-live photo" })).document.id;
  await must("add_fill", { document_id: p, type: "solid", color: [0.85, 0.85, 0.82] });
  await must("add_shape", { document_id: p, type: "ellipse", bounds: [400, 250, 800, 650], color: [0.7, 0.1, 0.1] });
  const path = join(dir, "disc.jpg");
  await must("export", { document_id: p, path, format: "jpg", overwrite: true });
  await must("canvas", { op: "close", document_id: p, discard: true });

  const d = (await must("create_document", { width: 1000, height: 1000, name: "mcp-live cut" })).document.id;
  await must("add_fill", { document_id: d, type: "solid", color: [0.1, 0.1, 0.35], name: "BG" });
  const red = async (points: number[][]) => ((await must("sample_colors", { document_id: d, points })).points as Json[]).map((p) => p.rgb[0] > 0.5);
  let cut = 0;
  for (const how of [{ shape: "subject" }, { shape: "object", bounds: [280, 280, 720, 720] }]) {
    // 1200 x 900 in a 1000 px canvas: the disc is 333 px wide, in the middle.
    cut = (await must("place_image", { document_id: d, path, name: "Disc" })).layer.id;
    await must("select", { document_id: d, ...how, layer_id: cut, contract: 1, feather: 1, mask_layer_id: cut });
    ok((await red([[500, 500], [300, 300], [100, 500]])).join() === "true,false,false", `${how.shape}: the wall is still there`);
    if (how.shape === "subject") await must("layer_ops", { document_id: d, op: "delete", layer_ids: [cut] });
  }
  await must("set_layer", { document_id: d, layer_id: cut, scale: 130, x: 500, y: 500 });
  ok((await red([[500, 500], [310, 500], [270, 500]])).join() === "true,true,false", "the mask did not scale with the photo");

  const t = (await must("set_text", { document_id: d, text: "time", size: 200, color: [1, 1, 1], x: 500, y: 500, name: "Behind" })).layer.id;
  await must("set_layer", { document_id: d, layer_id: cut, order: "front" });
  const bad = (await must("review", { document_id: d })).issues as string[];
  ok(bad.some((x) => /Behind.*hidden behind/.test(x)), "hidden text " + JSON.stringify(bad));
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("review finds planted problems and changes nothing; changed, tiled and comps previews", async () => {
  const d = (await must("create_document", { width: 1000, height: 1250, name: "mcp-live review" })).document.id;
  await must("add_fill", { document_id: d, type: "solid", color: [0.05, 0.06, 0.15], name: "BG" });
  const title = (await must("set_text", { document_id: d, text: "Clean title", size: 120, color: [1, 1, 1], x: 500, y: 300, name: "Title" })).layer.id;
  const btn = (await must("add_shape", { document_id: d, type: "rect", bounds: [350, 980, 650, 1080], radius: 50, color: [1, 0.85, 0.2], name: "Button" })).layer.id;
  await must("set_text", { document_id: d, text: "Book now", size: 44, color: [0.1, 0.1, 0.1], x: 500, y: 1030, name: "Label" });
  const clean = await must("review", { document_id: d });
  ok(clean.issues.length === 0, "false alarms: " + JSON.stringify(clean.issues));
  const body = (await must("set_text", { document_id: d, text: "Far too many words for this little box, so most of them are never seen by anyone at all", size: 50, color: [1, 1, 1], box: [200, 500, 600, 600], name: "Body" }));
  await must("set_text", { document_id: d, text: "dim", size: 60, color: [0.1, 0.1, 0.2], x: 500, y: 750, name: "Dim" });
  const total = (await must("history", { document_id: d, op: "list" })).total;
  const bad = (await must("review", { document_id: d })).issues as string[];
  ok(bad.some((x) => /Body.*cut off/.test(x)) && bad.some((x) => /Dim.*low contrast/.test(x)) && bad.length === 2, JSON.stringify(bad));
  const after = await must("set_text", { document_id: d, layer_id: body.layer.id, name: "Body" });
  ok(near(after.bounds, body.bounds), `review changed the text box ${body.bounds} -> ${after.bounds}`);
  ok((await must("history", { document_id: d, op: "list" })).total === total + 1, "review left a history step");

  ok(!(await call("preview", { document_id: d })).isError, "preview");
  await must("set_layer", { document_id: d, layer_id: btn, x: 500, y: 1100 });
  const ch = (await call("preview", { document_id: d, changed: true })).json;
  ok(near(ch.bounds, [320, 1020, 680, 1180]), "changed area " + JSON.stringify(ch));
  const two = (await call("preview", { document_id: d, bounds: [[350, 1050, 650, 1150], [200, 200, 800, 400]] })).json;
  ok(two.views.length === 2 && two.width <= 768 && two.height <= 768, "tiles " + JSON.stringify(two));

  await must("comps", { document_id: d, op: "save", name: "With" });
  await must("set_layer", { document_id: d, layer_id: title, visible: false });
  await must("comps", { document_id: d, op: "save", name: "Without" });
  const sheet = await call("preview", { document_id: d, comps: true });
  ok(sheet.json.views?.join() === "With,Without", "comps " + JSON.stringify(sheet.json));
  writeFileSync(join(dir, "comps.jpg"), Buffer.from(sheet.content.find((c) => c.type === "image").data, "base64"));
  const now = (await must("get_document", { document_id: d })).document.layers.find((l: Json) => l.id === title);
  ok(now.visible === false, "the comps preview left another version showing");
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("text parts, curved shapes, clone / heal / liquify / ink strokes: read back from the pixels", async () => {
  const d = (await must("create_document", { width: 1000, height: 1000, resolution: 144, name: "mcp-live full" })).document.id;
  const at = async (...points: number[][]) => ((await must("sample_colors", { document_id: d, points })).points as Json[]).map((p) => p.rgb as number[]);
  const t = await must("set_text", { document_id: d, text: "big SALE now", font: "HelveticaNeue", size: 60, x: 500, y: 90, styles: [{ text: "SALE", font: "HelveticaNeue-Bold", size: 120, color: [1, 0, 0] }] });
  ok(!t.font_substituted && Math.abs(centre(t.bounds)[0] - 500) <= 2 && t.bounds[3] - t.bounds[1] > 80, "text " + JSON.stringify(t));
  const key = (await must("batch_play", { document_id: d, descriptors: [{ _obj: "get", _target: [{ _ref: "property", _property: "textKey" }, { _ref: "layer", _id: t.layer.id }] }] })).results[0].textKey.textStyleRange;
  ok(key.length === 3 && key[1].textStyle.fontPostScriptName === "HelveticaNeue-Bold" && key[1].textStyle.size._value === 60 && key[2].textStyle.size._value === 30, "ranges " + JSON.stringify(key.map((k: Json) => [k.from, k.to, k.textStyle.size])));

  const ring = await must("add_shape", { document_id: d, type: "path", d: "M50 0a50 50 0 1 1 0 100a50 50 0 1 1 0-100zM50 25a25 25 0 1 0 0 50a25 25 0 1 0 0-50z", bounds: [50, 200, 250, 400], color: [0, 0, 1] });
  ok(near(ring.layer.bounds, [50, 200, 250, 400], 2), "ring " + JSON.stringify(ring));
  const [hole, band, corner] = await at([150, 300], [75, 300], [58, 208]);
  ok(hole[0] > 0.9 && band[2] > 0.9 && band[0] < 0.1 && corner[0] > 0.9, "ring pixels " + JSON.stringify([hole, band, corner]));

  // A grey ramp with a black spot: heal must match the ramp, clone must not.
  const ramp = (await must("add_fill", { document_id: d, type: "gradient", colors: [{ color: [0.9, 0.9, 0.9] }, { color: [0.3, 0.3, 0.3] }], angle: 0, name: "Ramp" })).layer.id;
  await must("layer_ops", { document_id: d, op: "rasterize", layer_ids: [ramp] });
  const want = (await at([700, 600]))[0][0];
  await must("paint", { document_id: d, layer_id: ramp, op: "paint", area: "ellipse", bounds: [680, 580, 720, 620], color: [0, 0, 0] });
  ok((await at([700, 600]))[0][0] < 0.05, "no spot");
  await must("paint", { document_id: d, layer_id: ramp, op: "heal", area: "ellipse", bounds: [670, 570, 730, 630], from: [400, 600] });
  const healed = (await at([700, 600]))[0][0];
  ok(Math.abs(healed - want) < 0.03, `healed ${healed}, around it ${want}`);
  await must("paint", { document_id: d, layer_id: ramp, op: "clone", area: "ellipse", bounds: [670, 770, 730, 830], from: [300, 800] });
  const [copied, source, other] = (await at([700, 800], [300, 800], [900, 100])).map((c) => c[0]);
  ok(Math.abs(copied - source) < 0.03, `cloned ${copied} from ${source}`);
  ok(other > 0.2, "the rest of the layer is gone");
  // The corners of each repaired rectangle: the ramp, untouched (they were once left empty).
  const around = (await at([672, 572], [662, 562], [728, 628], [672, 772], [728, 828])).map((c) => c[0]);
  const plain = (await at([672, 480], [662, 480], [728, 480], [672, 480], [728, 480])).map((c) => c[0]);
  ok(around.every((v, i) => Math.abs(v - plain[i]) < 0.03), `corners ${around} / ${plain}`);

  const bar = (await must("layer_ops", { document_id: d, op: "new_layer", name: "Bar" })).layer.id;
  await must("paint", { document_id: d, layer_id: bar, op: "paint", area: "rect", bounds: [100, 500, 300, 900], color: [0, 0.6, 0] });
  await must("apply_filter", { document_id: d, layer_id: bar, filter: "liquify", push: [{ at: [300, 700], size: 200, to: [350, 700] }] });
  const [pulled, above] = await at([322, 700], [322, 520]);
  ok(pulled[1] > 0.5 && pulled[0] < 0.1 && Math.abs(above[0] - above[1]) < 0.05, "liquify " + JSON.stringify([pulled, above]));
  const ink = (await must("layer_ops", { document_id: d, op: "new_layer", name: "Ink" })).layer.id;
  await must("paint", { document_id: d, layer_id: ink, op: "paint", area: "stroke", points: [[420, 450], [600, 380], [760, 460], [940, 390]], size: 40, taper: true, color: [0.1, 0.1, 0.5] });
  writeFileSync(join(dir, "full.jpg"), Buffer.from((await call("preview", { document_id: d, final: true })).content.find((x) => x.type === "image").data, "base64"));
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("camera_raw on pixels and as a smart filter; CMYK keeps layers; TIFF and PDF files", async () => {
  const d = (await must("create_document", { width: 400, height: 300, name: "mcp-live print" })).document.id;
  const at = async () => ((await must("sample_colors", { document_id: d, points: [[200, 150]] })).points as Json[])[0].rgb as number[];
  // In colour: Camera Raw does not change the white balance of a picture that is all grey.
  const g = (await must("add_fill", { document_id: d, type: "gradient", colors: [{ color: [0.1, 0.1, 0.25] }, { color: [0.7, 0.6, 0.5] }] })).layer.id;
  await must("layer_ops", { document_id: d, op: "rasterize", layer_ids: [g] });
  const dark = await at();
  await must("apply_filter", { document_id: d, layer_id: g, filter: "camera_raw", raw: { exposure: 1 } });
  const bright = await at();
  ok(bright[0] > dark[0] + 0.08, `exposure ${dark} -> ${bright}`);
  const s = await must("apply_filter", { document_id: d, layer_id: g, filter: "camera_raw", raw: { temperature: 60 }, smart: true });
  const warm = await at();
  ok(s.layer.kind === "smartObject" && warm[0] - warm[2] > bright[0] - bright[2] + 0.1, `warm ${bright} -> ${warm}`);
  await must("set_text", { document_id: d, text: "Print", size: 60, color: [1, 1, 1] });
  const c = await must("canvas", { document_id: d, op: "convert", mode: "cmyk" });
  const doc = (await must("get_document", { document_id: d })).document;
  ok(c.mode === "CMYK" && !c.layers_lost && doc.mode === "CMYK" && doc.layers.length === 3 && doc.layers[0].kind === "text", JSON.stringify([c, doc]));
  ok((await call("export", { document_id: d, path: join(dir, "no.png"), overwrite: true })).isError, "PNG of CMYK should be refused");
  ok((await must("export", { document_id: d, path: join(dir, "print.tif"), overwrite: true })).bytes > 1000, "tif");
  ok((await must("export", { document_id: d, path: join(dir, "print.pdf"), overwrite: true })).bytes > 1000, "pdf");
  const p = await must("canvas", { document_id: d, op: "convert", mode: "rgb", profile: "Adobe RGB (1998)" });
  ok(p.mode === "RGB", JSON.stringify(p));
  await must("canvas", { op: "close", document_id: d, discard: true });
});
await step("batch: the guide's recipes build a poster in one call; a failed step resumes with only the fix", async () => {
  const steps = [
    { tool: "create_document", as: "doc", args: { width: 1080, height: 1350, name: "mcp-live batch" } },
    { tool: "add_fill", args: { document_id: "$doc.id", type: "gradient", colors: [{ color: [0.05, 0.07, 0.16] }, { color: [0.16, 0.1, 0.35] }], angle: 60, name: "BG" } },
    { tool: "add_fill", args: { document_id: "$doc.id", type: "solid", color: [0.4, 0.3, 1], shape: "ellipse", bounds: [200, 100, 900, 800], feather: 180, blend: "screen", opacity: 60, name: "Light" } },
    { tool: "set_text", as: "title", args: { document_id: "$doc.id", text: "Night Market", size: 150, color: [1, 1, 1], x: 540, y: 520, name: "Title" } },
    { tool: "set_style", args: { document_id: "$doc.id", layer_id: "$title.id", gradient_overlay: { colors: [{ color: [1, 0.9, 0.5] }, { color: [0.7, 0.4, 0.1] }], angle: 90 }, bevel: { style: "inner", technique: "chisel", size: 8, depth: 200 }, drop_shadow: { color: [0.25, 0.12, 0.02], size: 0, spread: 100, distance: 14, opacity: 100 } } },
    { tool: "add_fill", as: "grain", args: { document_id: "$doc.id", type: "solid", color: [0.5, 0.5, 0.5], blend: "overlay", opacity: 25, name: "Grain" } },
    { tool: "apply_filter", args: { document_id: "$doc.id", layer_id: "$grain.id", filter: "add_noise", amount: 12, distribution: "gaussian", monochromatic: true, rasterize: true } },
    { tool: "set_layer", args: { document_id: "$doc.id", layer_id: 999999, name: "x" } },
    { tool: "preview", args: { document_id: "$doc.id" } },
  ];
  const stop = await call("batch", { steps });
  ok(stop.isError && stop.json.ran === 7, JSON.stringify(stop.json));
  const r = await call("batch", { resume: { batch_id: stop.json.batch_id, step: { tool: "set_layer", args: { document_id: "$doc.id", layer_id: "$title.id", y: 600 } } } });
  ok(!r.isError && r.content.some((c) => c.type === "image"), JSON.stringify(r.json));
  const b = r.json.results[0].bounds;
  ok(Math.abs(centre(b)[1] - 600) <= 1, "title not at y 600: " + b);
  ok((await names(stop.json.results[0].document.id)).slice(0, 4).join() === "Grain,Title,Light,BG", "layer order");
  writeFileSync(join(dir, "batch.jpg"), Buffer.from(r.content.find((c) => c.type === "image").data, "base64"));
});

if (process.argv.includes("--credits")) {
  // Spends the Adobe account's credits: one small generation of each kind.
  await step("generate: fill, harmonize and upscale really change the picture (spends credits)", async () => {
    const d = (await must("create_document", { width: 600, height: 400, name: "mcp-live generate" })).document.id;
    await must("add_fill", { document_id: d, type: "gradient", colors: [{ color: [0.9, 0.5, 0.2] }, { color: [0.2, 0.3, 0.6] }], name: "Scene" });
    const at = async (x: number, y: number) => ((await must("sample_colors", { document_id: d, points: [[x, y]] })).points as Json[])[0].rgb as number[];
    const f = await must("generate", { document_id: d, op: "fill", bounds: [40, 120, 280, 360], prompt: "green apple", credits_ok: true });
    ok(f.layer.id > 0, JSON.stringify(f));
    ok(f.credits === "1", "credits " + f.credits);
    ok((await must("generate", { document_id: d, op: "variation", layer_id: f.layer.id, pick: 3 })).pick === 3, "variation");
    const x = await must("generate", { document_id: d, op: "expand", bounds: [0, 0, 600, 600], credits_ok: true });
    ok(x.document.height === 600, JSON.stringify(x));
    const cut = (await must("add_shape", { document_id: d, type: "ellipse", bounds: [360, 140, 520, 300], color: [0.8, 0.8, 0.8], name: "Ball" })).layer.id;
    await must("layer_ops", { document_id: d, op: "rasterize", layer_ids: [cut] });
    const plain = await at(440, 220);
    const h = await must("generate", { document_id: d, op: "harmonize", layer_id: cut, credits_ok: true });
    const lit = await at(440, 220);
    ok(h.layer.id !== cut && h.box[0] === 360 && lit.some((v, i) => Math.abs(v - plain[i]) > 0.01), `harmonize changed nothing: ${plain} -> ${lit}`);
    const u = await must("generate", { document_id: d, op: "upscale", credits_ok: true });
    ok(u.document.width === 1200 && u.document.height === 1200, JSON.stringify(u));
    return JSON.stringify([f, h, u]);
  });
}

if (process.argv.includes("--record")) {
  await step("record_actions: a step done by hand comes back as a descriptor", async () => {
    await must("record_actions", { action: "start" });
    console.log("  -> In Photoshop, do one thing by hand now (e.g. Layer > New > Layer, or move a layer). Waiting 15 s...");
    await new Promise((r) => setTimeout(r, 15_000));
    const r = await must("record_actions", { action: "stop" });
    ok(r.steps.length > 0, "nothing recorded");
    return r.steps.map((s: Json) => s.event).join(", ");
  });
}

await client.close();
console.log(failed ? `${failed} of ${passed + failed} steps failed` : `all ${passed} steps passed`);
process.exit(failed ? 1 : 0);
