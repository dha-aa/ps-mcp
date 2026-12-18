// review (what it finds and, as important, what it leaves alone), change tracking and tiled previews.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { boxesIn, Changes } from "../src/changes.ts";
import { review, type ReviewLayer } from "../src/review.ts";
import { loadPlugin } from "./plugin-harness.ts";

const W = 1000;
const H = 1250;
/** A 1/10 thumbnail, dark with a white box. */
function thumb(white?: number[]) {
  const data = new Uint8Array(100 * 125 * 3).fill(20);
  if (white) for (let y = white[1] / 10; y < white[3] / 10; y++) for (let x = white[0] / 10; x < white[2] / 10; x++) data.fill(255, (y * 100 + x) * 3, (y * 100 + x) * 3 + 3);
  return { width: 100, height: 125, components: 3, data };
}
let id = 0;
const text = (name: string, bounds: number[], o: Partial<NonNullable<ReviewLayer["text"]>> = {}, more: Partial<ReviewLayer> = {}): ReviewLayer => ({ id: ++id, name, kind: "text", bounds, text: { size: 60, font: "Inter-Bold", color: [1, 1, 1], ...o }, ...more });
const shape = (name: string, bounds: number[], more: Partial<ReviewLayer> = {}): ReviewLayer => ({ id: ++id, name, kind: "solidColor", bounds, ...more });
const run = (layers: ReviewLayer[], white?: number[]) => review({ width: W, height: H, layers, thumb: thumb(white) }).issues;

test("a clean design gives no findings", () => {
  const cards = [100, 380, 660].map((x) => shape("Card", [x, 700, x + 240, 900]));
  const layers = [text("Title", [200, 300, 800, 380]), text("On button", [420, 1015, 580, 1045], { size: 30 }), shape("Button", [350, 980, 650, 1080]), ...cards, shape("BG", [-100, -100, 1100, 1350])];
  assert.deepEqual(run(layers), []);
});

test("finds each problem, the serious ones first", () => {
  const one = (l: ReviewLayer[], re: RegExp, white?: number[]) => {
    const r = run(l, white);
    assert.equal(r.length, 1, JSON.stringify(r));
    assert.match(r[0], re);
  };
  one([text("A", [200, 300, 900, 380], { hidden: { text_height: 300, box_height: 100 } })], /cut off, it needs 300 px and its box is 100/);
  one([text("A", [700, 300, 1100, 380])], /runs off the canvas/);
  one([shape("S", [1200, 0, 1300, 100])], /entirely outside/);
  one([text("A", [10, 300, 500, 380])], /10 px from the edge/);
  one([text("A", [200, 300, 500, 310], { size: 12 })], /small: 12 px \(at least 20\)/);
  one([text("A", [200, 300, 500, 380])], /low contrast 1:1 \(needs 3\)/, [100, 200, 700, 500]);
  one([text("A", [200, 300, 500, 380]), text("B", [300, 350, 700, 420])], /overlap/);
  one([shape("Box", [100, 250, 600, 450]), text("A", [200, 300, 500, 380])], /may be covered by "Box"/);
  one([text("A", [200, 300, 500, 380]), text("B", [205, 500, 650, 580])], /Left edges .* 5 px apart/);
  one([text("A", [204, 300, 804, 380])], /4 px off the canvas's centre/);
  one([80, 352, 640].map((x) => shape("Card", [x, 700, x + 240, 900])), /Uneven gaps in the row .*: 32, 48 px/);
  const both = run([text("S", [10, 300, 500, 312], { size: 12 }), text("A", [700, 600, 1100, 680])]);
  assert.match(both[0], /runs off/);
});

test("leaves intended things alone: gradient text, blended, masked or see-through layers on top", () => {
  assert.deepEqual(run([text("A", [200, 300, 500, 380], { recolored: true })], [100, 200, 700, 500]), []);
  const t = () => text("A", [200, 300, 500, 380]);
  for (const more of [{ blend: "screen" }, { masked: true }, { opacity: 40 }]) assert.deepEqual(run([shape("Glow", [100, 250, 600, 450], more), t()]), [], JSON.stringify(more));
});

test("Changes: what each result reports, per document, with room around it", () => {
  assert.deepEqual(boxesIn({ layer: { bounds: [0, 0, 500, 500] }, hide: [10, 10, 20, 20] }, "hide"), [[10, 10, 20, 20]]);
  assert.deepEqual(boxesIn({ layers: [{ id: 1, bounds: [0, 0, 1, 1] }, { id: 2, bounds: [5, 5, 9, 9] }] }).length, 2);
  const c = new Changes();
  assert.equal(c.area(), null);
  c.record("set_text", {}, { layer: { id: 1 }, bounds: [100, 100, 300, 150] });
  c.record("set_layer", {}, { id: 2, bounds: [400, 120, 500, 200] });
  assert.deepEqual(c.area(), [60, 60, 540, 240]);
  c.record("set_layer", { document_id: 9 }, { id: 2, bounds: [0, 0, 100, 100] });
  assert.deepEqual(c.area(4), [60, 60, 540, 240], "another document's change doesn't count");
  c.record("history", {}, {});
  assert.equal(c.area(), null, "after undo nothing is known");
});

test("review_layers: groups opened, hidden ones left out, cut-off text measured, the document left as it was", async () => {
  const { plugin, addDoc, state } = loadPlugin();
  const d = addDoc({ title: "D", width: 1000, height: 500 });
  const c = plugin.commands;
  const t = (await c.set_text({ text: "many words ".repeat(20).trim(), size: 40, box: [100, 100, 400, 200] })).layer.id;
  const s = (await c.add_shape({ type: "rect", bounds: [500, 100, 600, 200], color: [1, 0, 0] })).layer.id;
  await c.layer_ops({ op: "group", layer_ids: [s] });
  const off = (await c.add_shape({ type: "rect", bounds: [0, 0, 10, 10], color: [1, 0, 0] })).layer.id;
  await c.set_layer({ layer_id: off, visible: false });
  const frame = () => JSON.stringify(d.layers.find((l) => l.id === t)!.textKey().textShape);
  const [was, sel] = [frame(), d.activeLayers[0].id];
  const r = await c.review_layers({});
  assert.deepEqual(r.layers.map((l: any) => l.id).sort(), [t, s].sort());
  assert.ok(r.layers.find((l: any) => l.id === t).text.hidden.text_height > 100);
  assert.deepEqual([frame(), d.activeLayers[0].id], [was, sel]);
  assert.match(state.history[state.history.length - 1], /rollback/, "no history step");
});

test("preview_tiles: regions in the grid that shows them largest; comps applied and put back", async () => {
  const { plugin, addDoc, state } = loadPlugin();
  const d = addDoc({ title: "D", width: 400, height: 200 });
  state.colorAt = (x) => (x < 200 ? [255, 0, 0] : [0, 0, 255]);
  const c = plugin.commands;
  const r = await c.preview_tiles({ regions: [[0, 0, 100, 20], [300, 0, 400, 20]], max_edge: 600 });
  assert.deepEqual([r.columns, r.width, r.height], [1, 100, 48], "wide strips are stacked, not enlarged");
  const px = (x: number, y: number) => [...state.encoded!.slice((y * r.width + x) * 3, (y * r.width + x) * 3 + 3)];
  assert.deepEqual([px(5, 5), px(5, 24), px(5, 40)], [[255, 0, 0], [128, 128, 128], [0, 0, 255]]);
  const id = (await c.layer_ops({ op: "new_layer" })).layer.id;
  await c.comps({ op: "save", name: "On" });
  await c.set_layer({ layer_id: id, visible: false });
  await c.comps({ op: "save", name: "Off" });
  await c.comps({ op: "apply", name: "On" });
  const t = await c.preview_tiles({ comps: true, max_edge: 408 });
  assert.deepEqual([t.views, t.columns, t.width <= 408 && t.height <= 408], [["On", "Off"], 1, true]);
  assert.equal(d.layers.find((l) => l.id === id)!.visible, true, "back to the version that was showing");
});

test("review: hidden text and straight cuts; many small texts in one line; crumbs don't have to line up", () => {
  const text = (id: number, bounds: number[], size = 60, more: Partial<ReviewLayer> = {}): ReviewLayer => ({ id, name: "t" + id, kind: "text", bounds, text: { size, font: "A-Bold" }, ...more });
  const run = (layers: ReviewLayer[]) => review({ width: 1000, height: 1250, layers }).issues;
  assert.match(run([text(1, [200, 300, 800, 400], 60, { covered: 62 })])[0], /62% hidden/);
  assert.deepEqual(run([text(1, [200, 300, 800, 400], 60, { covered: 30 })]), []);
  assert.match(run([{ id: 2, name: "Me", kind: "smartObject", bounds: [100, 400, 700, 900], cut_edge: "left", masked: true }])[0], /straight cut on its left/);
  const r = run([1, 2, 3, 4].map((i) => text(i, [100 + i * 150, 600, 200 + i * 150, 612], 12)));
  assert.equal(r.filter((x) => /small/.test(x)).length, 1);
  assert.match(r.find((x) => /small/.test(x))!, /4 texts \(1, 2, 3, 4\) are small/);
  assert.deepEqual(run(Array.from({ length: 12 }, (_, i) => ({ id: i + 1, name: "Crumb", kind: "solidColor", bounds: [100 + i * 3, 100 + i * 40, 120 + i * 3, 120 + i * 40] }))), []);
});

test("get_document: only the number of open documents when there are many, the list when asked", async () => {
  const { plugin, addDoc } = loadPlugin();
  for (let i = 0; i < 5; i++) addDoc({ title: "D" + i, width: 10, height: 10 });
  const a = await plugin.commands.get_document({});
  assert.deepEqual([a.documents, a.open_documents], [undefined, 5]);
  assert.equal((await plugin.commands.get_document({ documents: true })).documents.length, 5);
});
