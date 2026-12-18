// mask, paint, add_shape, align and the layer / select additions of 0.7.0, against the fake Photoshop.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { loadPlugin } from "./plugin-harness.ts";

async function rejects(p: Promise<unknown>, code: string): Promise<Record<string, string>> {
  try {
    await p;
  } catch (e) {
    assert.equal((e as { code: string }).code, code, JSON.stringify(e));
    return e as Record<string, string>;
  }
  return assert.fail("did not reject");
}

async function setup() {
  const p = loadPlugin();
  const d = p.addDoc({ title: "D", width: 1000, height: 500 });
  const id = (await p.plugin.commands.layer_ops({ op: "new_layer", name: "Px" })).layer.id as number;
  const L = () => d.layers.find((l) => l.id === id)!;
  L().box = { l: 100, t: 100, w: 200, h: 100 };
  return { ...p, d, id, L, c: p.plugin.commands };
}

test("mask: gradient makes and replaces one, ops need one, the layer's pixels are the target again afterwards", async () => {
  const { c, d, id, L, state } = await setup();
  await rejects(c.mask({ layer_id: id, op: "invert" }), "BAD_ARGS");
  assert.equal((await c.mask({ layer_id: id, op: "gradient", from: [0, 0], to: [500, 250] })).replaced, undefined);
  const g = L().edits[0];
  assert.deepEqual([g.on, g.d.from.horizontal._value, g.d.to.horizontal._value, g.d.to.vertical._value], ["mask", 0, 50, 50]);
  assert.deepEqual(g.d.gradient.colors.map((s: any) => s.color.gray), [0, 100], "gray is ink (live): 0 is white, visible at from");
  assert.equal(state.channel, "RGB", "back on the pixels");
  assert.equal((await c.mask({ layer_id: id, op: "gradient", from: [0, 0], to: [9, 9] })).replaced, true);
  await rejects(c.mask({ layer_id: id, op: "add" }), "EXISTS");
  await rejects(c.mask({ layer_id: id, op: "set" }), "BAD_ARGS");
  await c.mask({ layer_id: id, op: "apply" });
  assert.equal(d.masks[id], undefined);
  await rejects(c.mask({ layer_id: d.layers.find((l) => l.isBackgroundLayer)!.id, op: "add" }), "BAD_ARGS");
});

test("paint: strokes and areas hit the right channel; hide makes a full mask, not one from the stroke", async () => {
  const { c, d, id, L } = await setup();
  const r = await c.paint({ layer_id: id, op: "hide", area: "stroke", points: [[100, 100], [200, 100]], size: 20, feather: 0 });
  assert.deepEqual(d.masks[id], [0, 0, 1000, 500]);
  assert.deepEqual(L().maskLog, ["revealAll"]);
  assert.deepEqual(r.hide, [90, 90, 210, 110], "round ends, size wide");
  assert.deepEqual([L().edits[0].on, L().edits[0].using], ["mask", "black"]);
  await c.paint({ layer_id: id, op: "paint", area: "rect", bounds: [0, 0, 10, 10], color: [1, 0, 0], opacity: 40 });
  assert.deepEqual([L().edits[1].on, L().edits[1].using, L().edits[1].opacity, L().edits[1].color.red], ["RGB", "color", 40, 255]);
  await c.paint({ layer_id: id, op: "remove", area: "ellipse", bounds: [0, 0, 10, 10] });
  assert.equal(L().edits[2].using, "contentAware");
  await c.paint({ layer_id: id, op: "erase", area: "rect", bounds: [0, 0, 10, 10] });
  assert.equal(L().edits[3].op, "delete");
  assert.equal(d.selection.bounds, null, "no selection left behind");
});

test("paint refuses what would do nothing or the wrong thing", async () => {
  const { c, d, id } = await setup();
  const bg = d.layers.find((l) => l.isBackgroundLayer)!.id;
  const rect = { area: "rect", bounds: [0, 0, 10, 10] };
  await rejects(c.paint({ layer_id: bg, op: "erase", ...rect }), "BAD_ARGS");
  await rejects(c.paint({ layer_id: id, op: "paint", ...rect }), "BAD_ARGS"); // no color
  await rejects(c.paint({ layer_id: id, op: "erase", area: "stroke", points: [[1, 1]] }), "BAD_ARGS"); // no size
  await rejects(c.paint({ layer_id: id, op: "erase", area: "selection" }), "BAD_ARGS");
  const text = (await c.set_text({ text: "x", size: 40 })).layer.id;
  assert.match((await rejects(c.paint({ layer_id: text, op: "erase", ...rect }), "BAD_ARGS")).hint, /hide \/ reveal/);
  await c.paint({ layer_id: text, op: "hide", ...rect });
  assert.equal(d.layers.find((l) => l.id === text)!.kind, "text", "hide keeps text editable");
});

test("add_shape: rect radius, outline only, line as a thin polygon; named, no work path or selection left", async () => {
  const { c, d, id } = await setup();
  await c.select({ shape: "rect", bounds: [0, 0, 5, 5] });
  const r = await c.add_shape({ type: "rect", bounds: [10, 20, 110, 80], radius: [1, 2, 3, 4], color: [1, 0, 0], name: "Card" });
  const L = d.layers.find((l) => l.id === r.layer.id)!;
  assert.deepEqual([r.layer.name, r.layer.bounds, d.masks[L.id]], ["Card", [10, 20, 110, 80], undefined]);
  assert.deepEqual([L.descriptor.shape.topRight._value, L.descriptor.shape.bottomLeft._value, L.descriptor.strokeStyle], [2, 4, undefined]);
  const line = await c.add_shape({ type: "line", points: [[0, 50], [100, 50]], width: 10, color: [0, 0, 0] });
  assert.deepEqual(line.layer.bounds, [0, 45, 100, 55]);
  const o = await c.add_shape({ type: "polygon", points: [[0, 0], [50, 0], [0, 50]], stroke: { width: 3 } });
  assert.deepEqual((({ fillEnabled, strokeEnabled }) => [fillEnabled, strokeEnabled])(d.layers.find((l) => l.id === o.layer.id)!.descriptor.strokeStyle), [false, true]);
  await rejects(c.add_shape({ type: "rect", bounds: [0, 0, 1, 1] }), "BAD_ARGS");
  assert.ok(d.layers.some((l) => l.id === id));
});

test("align: margin, even spacing, fixed gap centred on the canvas, relative to the layers", async () => {
  const { c } = await setup();
  const mk = async (b: number[]) => (await c.add_shape({ type: "rect", bounds: b, color: [0, 0, 0] })).layer.id as number;
  const [a, b, e] = [await mk([0, 0, 100, 50]), await mk([500, 100, 600, 200]), await mk([300, 300, 400, 350])];
  const at = (r: any) => r.layers.map((l: any) => l.bounds);
  assert.deepEqual(at(await c.align({ layer_ids: [a], x: "right", y: "bottom", margin: 20 })), [[880, 430, 980, 480]]);
  await c.align({ layer_ids: [a], x: "left", y: "top" });
  const even = at(await c.align({ layer_ids: [a, b, e], distribute: "horizontal" }));
  assert.deepEqual(even.map((x: number[]) => x[0]), [0, 900, 450], "in their order across, edge to edge");
  const gap = at(await c.align({ layer_ids: [a, b, e], distribute: "horizontal", gap: 50, y: "middle" }));
  assert.deepEqual(gap.map((x: number[]) => x[0]), [300, 600, 450]);
  assert.deepEqual(gap[1], [600, 200, 700, 300]);
  assert.deepEqual(at(await c.align({ layer_ids: [a, b], to: "layers", y: "top" })).map((x: number[]) => x[1]), [200, 200]);
  await rejects(c.align({ layer_ids: [a] }), "BAD_ARGS");
});

test("set_layer corners: a true perspective mesh on pixels only", async () => {
  const { c, id, L } = await setup();
  const corners = [[100, 100], [500, 160], [460, 400], [140, 480]];
  const r = await c.set_layer({ layer_id: id, corners });
  assert.deepEqual(r.bounds, [100, 100, 500, 480]);
  const m = L().mesh.map((p: number[]) => p.map((v) => Math.round(v)));
  assert.deepEqual([m[0], m[3], m[15], m[12]], corners);
  // Perspective, not an even spread: the edge points shift towards the smaller (far) side.
  assert.ok(L().mesh[1][0] > 100 + 400 / 3 + 5, `even spacing ${L().mesh[1]}`);
  const text = (await c.set_text({ text: "x", size: 40 })).layer.id;
  await rejects(c.set_layer({ layer_id: text, corners }), "BAD_ARGS");
  await rejects(c.set_layer({ layer_id: id, corners: [[0, 0], [1, 0], [2, 0], [3, 0]] }), "BAD_ARGS");
});

test("select color samples from a pixel layer, in Lab; smart objects; channel mixer keeps every channel", async () => {
  const { c, d, id, state } = await setup();
  const fill = (await c.add_fill({ type: "solid", color: [1, 0, 0] })).layer.id;
  assert.deepEqual((await c.select({ shape: "color", color: [1, 0, 0] })).selection, [10, 10, 60, 60]);
  assert.ok(state.calls.includes("colorRange 54,81,70"), state.calls.filter((x) => /colorRange/.test(x)).join());
  await c.select({ shape: "none" });
  const s = await c.layer_ops({ op: "smart_object", layer_ids: [id], name: "SO" });
  assert.deepEqual([s.layer.kind, s.layer.name], ["smartObject", "SO"]);
  await rejects(c.layer_ops({ op: "replace_contents", layer_ids: [fill] }), "BAD_ARGS");
  const f = await c.apply_filter({ layer_id: s.layer.id, filter: "gaussian_blur", radius: 3, smart: true });
  assert.deepEqual([f.layer.kind, d.layers.find((l) => l.id === s.layer.id)!.smartFilters], ["smartObject", ["applyGaussianBlur"]]);
  const mix = (await c.add_adjustment({ type: "channel_mixer", mix: { red: [80, 20, 0] } })).layer.id;
  const t = d.layers.find((l) => l.id === mix)!.descriptor.type;
  assert.deepEqual([t.red.grain._value, t.grain.grain._value, t.blue.blue._value], [20, 100, 100]);
});
