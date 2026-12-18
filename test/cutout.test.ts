// cutout: the matting itself, then the command and its refusals; the covered / straight-cut findings of review.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { review, type ReviewLayer } from "../src/review.ts";
import { loadPlugin } from "./plugin-harness.ts";
import { writePng } from "./png.ts";

const photo = writePng(join(mkdtempSync(join(tmpdir(), "psmcp-cut-")), "p.png"), 400, 300);
const matte = (loadPlugin().plugin as any).matte as (rgb: Uint8Array, sel: Uint8Array, w: number, h: number) => { data: Uint8Array; plain: number };

/** A dark disc on a wall; hair: one thin dark line sticking out of it. The selection is the disc, 4 px too large. */
function scene(wall: (x: number, y: number) => number) {
  const N = 240;
  const rgb = new Uint8Array(N * N * 3);
  const sel = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const d = Math.hypot(x - 120, y - 120);
      const hair = y >= 119 && y <= 120 && x >= 178 && x < 190;
      rgb.fill(d < 60 || hair ? 30 : wall(x, y), (y * N + x) * 3, (y * N + x) * 3 + 3);
      sel[y * N + x] = d < 64 ? 255 : 0;
    }
  }
  return { N, rgb, sel, at: (o: Uint8Array, x: number, y: number) => [...o.slice((y * N + x) * 4, (y * N + x) * 4 + 4)] };
}

test("matte on a plain wall: the rim of wall goes, hairs stay, the inside is untouched", () => {
  const s = scene(() => 215);
  const { data, plain } = matte(s.rgb, s.sel, s.N, s.N);
  assert.ok(plain > 0.9, `plain ${plain}`);
  assert.deepEqual(s.at(data, 120, 120), [30, 30, 30, 255]);
  assert.ok(s.at(data, 120, 58)[3] < 30, `rim ${s.at(data, 120, 58)}`); // selected, but it is wall
  const hair = s.at(data, 182, 120);
  assert.ok(hair[3] > 90 && hair[0] < 90, `hair ${hair}`);
  assert.equal(s.at(data, 230, 10)[3], 0);
});

test("matte: a patch of the subject close to the wall's colour, or brighter than the wall, is not a hole", () => {
  const s = scene(() => 212);
  const patch = (cx: number, r: number, v: number) => {
    for (let y = 120 - r; y <= 120 + r; y++) for (let x = cx - r; x <= cx + r; x++) s.rgb.fill(v, (y * s.N + x) * 3, (y * s.N + x) * 3 + 3);
  };
  patch(72, 6, 160); // an ear lobe, seen live
  patch(170, 1, 250); // white lettering
  for (let x = 110; x < 130; x++) for (let y = 57; y < 60; y++) s.rgb.fill(250, (y * s.N + x) * 3, (y * s.N + x) * 3 + 3); // glare on the wall
  const { data } = matte(s.rgb, s.sel, s.N, s.N);
  assert.deepEqual([s.at(data, 72, 120), s.at(data, 170, 120)], [[160, 160, 160, 255], [250, 250, 250, 255]]);
  assert.ok(s.at(data, 120, 58)[3] < 30, "rim");
});

test("matte on a busy background keeps the selection's own edge", () => {
  const s = scene((x, y) => ((x >> 2) + (y >> 2)) % 2 ? 240 : 90);
  const { data, plain } = matte(s.rgb, s.sel, s.N, s.N);
  assert.ok(plain < 0.1, `plain ${plain}`);
  assert.deepEqual([s.at(data, 120, 58)[3], s.at(data, 182, 120)[3] > 0], [255, true]);
});

async function rejects(p: Promise<unknown>, code: string): Promise<Record<string, string>> {
  try {
    await p;
  } catch (e) {
    assert.equal((e as { code: string }).code, code, JSON.stringify(e));
    return e as Record<string, string>;
  }
  return assert.fail("did not reject");
}

test("cutout from a file: cut in its own document, which is closed; a scaled smart object arrives", async () => {
  const { plugin, addDoc, state } = loadPlugin();
  const d = addDoc({ title: "D", width: 1000, height: 1000 });
  const r = await plugin.commands.cutout({ path: photo, name: "Me", height: 500, x: 300, y: 400 });
  assert.deepEqual([state.docs.length, d.layers[0].id, r.layer.name, r.layer.kind], [1, r.layer.id, "Me", "smartObject"]);
  const [l, t, rr, b] = r.layer.bounds;
  assert.deepEqual([Math.round(b - t), Math.round((l + rr) / 2), Math.round((t + b) / 2)], [500, 300, 400]);
});

test("cutout refuses the whole picture and an empty box, and leaves no document open", async () => {
  const { plugin, addDoc, state } = loadPlugin();
  addDoc({ title: "D", width: 1000, height: 1000 });
  state.subject = "all";
  assert.match((await rejects(plugin.commands.cutout({ path: photo }), "NOT_FOUND")).message, /whole picture/);
  state.subject = "none";
  assert.match((await rejects(plugin.commands.cutout({ path: photo, box: [0.1, 0.1, 0.5, 0.5] }), "NOT_FOUND")).message, /no object/);
  await rejects(plugin.commands.cutout({ path: photo, box: [900, 900, 950, 950] }), "BAD_ARGS");
  assert.equal(state.docs.length, 1);
});

test("cutout of a layer in place, above the text", async () => {
  const { plugin, addDoc } = loadPlugin();
  const d = addDoc({ title: "D", width: 600, height: 400 });
  const bg = d.layers[0].id;
  const t = (await plugin.commands.set_text({ text: "time", size: 100 })).layer.id;
  const r = await plugin.commands.cutout({ layer_id: bg, above: t, box: [100, 100, 300, 300] });
  assert.deepEqual(d.layers.map((l) => l.id), [r.layer.id, t, bg]);
  assert.ok(r.layer.bounds[0] >= 80 && r.layer.bounds[2] <= 320, String(r.layer.bounds));
  await rejects(plugin.commands.cutout({ layer_id: t }), "BAD_ARGS");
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
