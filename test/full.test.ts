// 0.10.0: text parts, curved shapes, clone / heal, liquify, Camera Raw, colour modes, TIFF / PDF.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fitPath, parseSvgPath } from "../src/svgpath.ts";
import { loadPlugin } from "./plugin-harness.ts";

const rejects = (p: Promise<unknown>, what: RegExp) => assert.rejects(p, (e: any) => (assert.match(e.message, what), true));
function setup(w = 1000, h = 500) {
  const p = loadPlugin();
  const d = p.addDoc({ title: "D", width: w, height: h });
  return { ...p, d, c: p.plugin.commands, L: (id: number) => d.layers.find((l) => l.id === id)! };
}
const fx = loadPlugin().plugin as any;

test("svg path: every command, relative too; holes; arcs; errors name the problem", () => {
  const ends = (d: string) => parseSvgPath(d).map((s) => s.points.map((p) => [Math.round(p[0]), Math.round(p[1])]));
  assert.deepEqual(ends("M0 0h10v10h-10z"), [[[0, 0], [10, 0], [10, 10], [0, 10]]]);
  assert.deepEqual(ends("m5,5 10,0 0,10z m20 0l5 5"), [[[5, 5], [15, 5], [15, 15]], [[25, 5], [30, 10]]]);
  const c = parseSvgPath("M0 0C0 10 20 10 20 0S40-10 40 0")[0];
  assert.equal(c.closed, false);
  assert.deepEqual(c.points[1], [20, 0, 20, -10, 20, 10], "S mirrors the handle");
  assert.deepEqual(parseSvgPath("M0 0Q15 30 30 0T60 0")[0].points[1].map(Math.round), [30, 0, 40, -20, 20, 20]);
  const ring = parseSvgPath("M50 0a50 50 0 1 1 0 100a50 50 0 1 1 0-100zM50 25a25 25 0 1 0 0 50a25 25 0 1 0 0-50z");
  assert.deepEqual(ring.map((s) => [s.closed, s.points.length]), [[true, 4], [true, 4]]);
  assert.deepEqual(fitPath(ring, [0, 0, 400, 200])[0].points.map((p) => [p[0], p[1]]), [[200, 0], [300, 100], [200, 200], [100, 100]], "in proportion, centred");
  assert.deepEqual(ends("M0 0a5 5 0 01 10 10"), ends("M0 0a5 5 0 0 1 10 10"), "flags without spaces");
  for (const [d, why] of [["L1 1", /start with M/], ["M0 0L5", /2 numbers, got 1/], ["M0 0X1", /unknown command X/], ["M1 1", /draws nothing/]] as const) {
    assert.throws(() => parseSvgPath(d), why);
  }
});

test("add_shape path: curves and a hole in one layer; stroke only stays open", async () => {
  const { c, L } = setup();
  const subpaths = parseSvgPath("M0 0C0 50 100 50 100 0ZM40 10h20v10h-20z");
  const r = await c.add_shape({ type: "path", subpaths, color: [1, 0, 0] });
  const s = L(r.layer.id).subpaths;
  assert.deepEqual([s.length, s[0].closedSubpath, s[0].points[0].forward.vertical._value, s[0].points[1].backward.horizontal._value], [2, true, 50, 100]);
  const line = await c.add_shape({ type: "path", subpaths: parseSvgPath("M0 0C0 50 100 50 100 0"), stroke: { width: 4 } });
  assert.equal(L(line.layer.id).subpaths[0].closedSubpath, false);
  await rejects(c.add_shape({ type: "path", color: [1, 0, 0] }), /SVG path/);
});

test("set_text styles: only the part changes, everywhere it occurs; sizes right at any ppi; a missing font is told", async () => {
  const p = loadPlugin();
  const d = p.addDoc({ title: "D", width: 1000, height: 500, resolution: 144 });
  const c = p.plugin.commands;
  const r = await c.set_text({ text: "buy NOW or NOW", size: 80, font: "ArialMT", styles: [{ text: "NOW", font: "Impact", size: 120, color: [1, 0, 0] }, { text: "or", strike: true }] });
  const k = d.layers.find((l) => l.id === r.layer.id)!.textKey().textStyleRange;
  assert.deepEqual(k.map((x: any) => [x.from, x.to, x.textStyle.fontPostScriptName, x.textStyle.size._value]), [[0, 4, "ArialMT", 40], [4, 7, "Impact", 60], [7, 8, "ArialMT", 40], [8, 10, "ArialMT", 40], [10, 11, "ArialMT", 40], [11, 14, "Impact", 60], [14, 15, "ArialMT", 40]]);
  assert.deepEqual([k[1].textStyle.color.red, k[1].textStyle.impliedFontSize, k[3].textStyle.strikethrough._value], [255, undefined, "xHeightStrikethroughOn"]);
  await rejects(c.set_text({ text: "a", size: 10, styles: [{ text: "b" }] }), /"b" is not in the text "a"/);
  assert.match((await c.set_text({ text: "a b", size: 10, styles: [{ text: "b", font: "Nope" }] })).font_substituted, /Nope not installed/);
});

/** 60 x 40 RGBA: brightness from at(x, y). */
const picture = (at: (x: number, y: number) => number, w = 60, h = 40) => {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([at(i % w, (i / w) | 0), at(i % w, (i / w) | 0), at(i % w, (i / w) | 0), 255], i * 4);
  return { left: 0, top: 0, w, h, data, profile: "" };
};

test("clone copies exactly; heal takes on the light around the area; outside the layer is missing", () => {
  // Light falls off to the right; a black spot at x 40-44.
  const spot = (x: number, y: number) => x >= 40 && x < 45 && y >= 17 && y < 22;
  const p = picture((x, y) => (spot(x, y) ? 0 : 220 - x * 3));
  const b = [28, 8, 57, 32];
  const [w, h] = [29, 24];
  const sel = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x >= 10 && x < 19 && y >= 7 && y < 16) sel[y * w + x] = 255;
  const at = (o: Uint8Array, x: number, y: number) => o[((y - b[1]) * w + x - b[0]) * 4];
  const clone = fx.clonePixels(p, sel, b, -28, 0, false);
  assert.equal(at(clone.data, 42, 19), 220 - 14 * 3, "clone: as bright as where it came from");
  const heal = fx.clonePixels(p, sel, b, -28, 0, true);
  assert.ok(Math.abs(at(heal.data, 42, 19) - (220 - 42 * 3)) <= 6, `heal: as bright as its surroundings ${at(heal.data, 42, 19)}`);
  assert.equal(heal.data[3], 0, "only the area is painted");
  assert.equal(fx.clonePixels(p, sel, b, -200, 0, false).missing, 1);
});

test("a repaired spot keeps the picture around it, inside the same rectangle", () => {
  const p = picture((x) => 100 + x);
  const b = [10, 10, 14, 12];
  const top = new Uint8Array(4 * 2 * 4);
  top.set([0, 0, 0, 255], 4); // one new pixel, one at half, the rest see-through
  top.set([0, 0, 0, 128], 8);
  const o = fx.laidOver(p, top, b);
  assert.deepEqual([0, 1, 2, 3].map((i) => [o[i * 4], o[i * 4 + 3]]), [[110, 255], [0, 255], [56, 255], [113, 255]]);
});

test("liquify: the picture moves with the push, grows in place, and the rest stays", () => {
  const p = picture((x) => (x < 100 ? 0 : 200), 200, 200);
  const edge = (d: Uint8Array, y: number) => Array.from({ length: 200 }, (_, x) => d[(y * 200 + x) * 4]).findIndex((v) => v > 100);
  const push = fx.warpPixels(p, [{ at: [100, 100], size: 120, to: [120, 100] }]);
  assert.ok(Math.abs(edge(push, 100) - 117) <= 3, `edge at ${edge(push, 100)}`);
  assert.equal(edge(push, 20), 100);
  const bar = picture((x) => (x >= 90 && x < 110 ? 200 : 0), 200, 200);
  const wide = (d: Uint8Array) => Array.from({ length: 200 }, (_, x) => d[(100 * 200 + x) * 4]).filter((v) => v > 100).length;
  assert.ok(wide(fx.warpPixels(bar, [{ at: [100, 100], size: 120, grow: 60 }])) > 26);
  assert.ok(wide(fx.warpPixels(bar, [{ at: [100, 100], size: 120, grow: -60 }])) < 17);
});

test("paint clone / heal and liquify write to the layer once, as pixels; bad calls are refused", async () => {
  const { c, d, L } = setup(200, 100);
  const bg = d.layers[0].id;
  const r = await c.paint({ layer_id: bg, op: "clone", area: "rect", bounds: [100, 40, 120, 60], from: [40, 50] });
  assert.deepEqual(r.clone, [100, 40, 120, 60]);
  const put = L(bg).puts[0];
  const round = await c.paint({ layer_id: bg, op: "clone", area: "stroke", points: [[150, 50]], size: 20, feather: 0, from: [30, 50] });
  assert.ok(round.clone);
  const second = L(bg).puts[1];
  assert.equal(second.imageData.components, 3, "the Background takes no transparency");
  assert.deepEqual([put.replace, put.targetBounds.left, put.targetBounds.top, put.pixels.slice(0, 3).join()], [false, 100, 40, "255,0,0"], "red from x < 50 over blue");
  await rejects(c.paint({ layer_id: bg, op: "heal", area: "rect", bounds: [1, 1, 9, 9] }), /needs from/);
  await rejects(c.paint({ layer_id: bg, op: "clone", area: "rect", bounds: [100, 40, 120, 60], from: [400, 50] }), /off the layer/);
  await c.apply_filter({ layer_id: bg, filter: "liquify", push: [{ at: [50, 50], size: 60, to: [60, 50] }] });
  assert.deepEqual([L(bg).puts[2].replace, L(bg).puts[2].imageData.components], [true, 3], "the Background has no transparency");
  const id = (await c.layer_ops({ op: "new_layer" })).layer.id;
  L(id).box = { l: 20, t: 20, w: 40, h: 40 }; // all of it blue or red, nothing beyond
  await c.apply_filter({ layer_id: id, filter: "liquify", push: [{ at: [60, 40], size: 40, to: [72, 40] }] });
  const q = L(id).puts[0];
  const alpha = (x: number, y: number) => q.pixels[((y - q.targetBounds.top) * q.imageData.width + x - q.targetBounds.left) * 4 + 3];
  assert.deepEqual([alpha(64, 40) > 200, alpha(64, 22), alpha(30, 40)], [true, 0, 255], "pulled out past where the layer ended");
  await rejects(c.apply_filter({ layer_id: bg, filter: "liquify", push: [{ at: [50, 50], size: 20, to: [90, 50] }] }), /too far/);
});

test("strokes curve through their points; taper thins both ends", async () => {
  const s = fx.smoothLine([[0, 0], [50, 50], [100, 0]]) as number[][];
  assert.ok(s.some((p) => p[0] === 50 && p[1] === 50) && s.length > 12);
  assert.ok(s.find((p) => Math.abs(p[0] - 25) < 5)![1] > 27, "rounder than a straight line");
  const { c, d } = setup();
  const id = (await c.layer_ops({ op: "new_layer" })).layer.id;
  const a = { layer_id: id, op: "paint", color: [0, 0, 0], area: "stroke", points: [[100, 100], [300, 100]], size: 40, feather: 0 };
  assert.deepEqual((await c.paint(a)).paint, [80, 80, 320, 120]);
  const t = (await c.paint({ ...a, taper: true })).paint;
  assert.ok(t[0] > 92 && t[1] < 82, `${t}`);
  assert.equal(d.selection.bounds, null);
});

test("camera_raw: sliders to keys; white balance only when asked; smart keeps the layer editable", async () => {
  const { c, d, L } = setup();
  const bg = d.layers[0].id;
  await c.apply_filter({ layer_id: bg, filter: "camera_raw", raw: { exposure: 0.5, shadows: 40 } });
  assert.deepEqual([L(bg).cameraRaw.$Ex12, L(bg).cameraRaw.$Sh12, L(bg).cameraRaw.$WBal._value, L(bg).cameraRaw.$Temp], [0.5, 40, "$AsSh", undefined]);
  await c.apply_filter({ layer_id: bg, filter: "camera_raw", raw: { exposure: 1, contrast: 10.4 } });
  assert.deepEqual([Number.isInteger(L(bg).cameraRaw.$Ex12), L(bg).cameraRaw.$Cr12], [false, 10], "Photoshop ignores a whole exposure");
  const id = (await c.layer_ops({ op: "new_layer" })).layer.id;
  const r = await c.apply_filter({ layer_id: id, filter: "camera_raw", raw: { temperature: 20 }, smart: true });
  assert.deepEqual([r.layer.kind, L(r.layer.id).cameraRaw.$Temp, L(r.layer.id).cameraRaw.$WBal._value], ["smartObject", 20, "$Cst "]);
  await rejects(c.apply_filter({ layer_id: bg, filter: "camera_raw" }), /needs raw/);
});

test("convert keeps the layers; PNG refuses CMYK; TIFF and PDF are written", async () => {
  const { c, d, state } = setup();
  await c.layer_ops({ op: "new_layer" });
  const r = await c.canvas({ op: "convert", mode: "cmyk", profile: "Working CMYK" });
  assert.deepEqual([r, d.layers.length], [{ mode: "CMYK", was: "RGB", profile: "Working CMYK" }, 2]);
  await rejects(c.canvas({ op: "convert", profile: "Nope" }), /Nope/);
  await rejects(c.canvas({ op: "convert" }), /mode or profile/);
  const dir = mkdtempSync(join(tmpdir(), "psmcp-full-"));
  await rejects(c.export({ path: join(dir, "a.png"), format: "png" }), /can't hold CMYK/);
  await c.export({ path: join(dir, "a.tif"), format: "tif" });
  await c.export({ path: join(dir, "a.pdf"), format: "pdf" });
  assert.deepEqual(state.saved.map((s) => [s.format, s.asCopy]), [["TIFF", true], ["photoshopPDFFormat", true]]);
});

test("heal in grass: no bright or dark patch from single pixels at the edge, and as rough as its surroundings", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  // Left: rough and dark. Right: pale, half as rough.
  const p = picture((x) => Math.round(x < 120 ? 90 + rnd() * 120 : 170 + rnd() * 60), 240, 120);
  const b = [145, 25, 215, 95];
  const n = 70;
  const sel = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (Math.hypot(x - 35, y - 35) < 23) sel[y * n + x] = 255;
  const o = fx.clonePixels(p, sel, b, -120, 0, true).data as Uint8Array;
  const part = (cx: number, cy: number) => {
    const v: number[] = [];
    for (let y = cy - 5; y <= cy + 5; y++) for (let x = cx - 5; x <= cx + 5; x++) if (sel[y * n + x]) v.push(o[(y * n + x) * 4]);
    const mean = v.reduce((a, c) => a + c, 0) / v.length;
    return { mean, rough: Math.sqrt(v.reduce((a, c) => a + (c - mean) ** 2, 0) / v.length) };
  };
  for (const [x, y] of [[35, 35], [16, 35], [54, 35], [35, 16], [35, 54]]) {
    const { mean, rough } = part(x, y);
    assert.ok(Math.abs(mean - 170) < 12, `brightness ${mean} at ${x},${y}`);
    assert.ok(rough < 26, `roughness ${rough} at ${x},${y} (around it 17, the source 35)`);
  }
});
