// generate: Adobe's generative AI costs the user credits, so what matters most is that nothing is asked of it by mistake.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createServer } from "../src/server.ts";
import { precheck } from "../src/tools/batch.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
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
  const cut = (await p.plugin.commands.layer_ops({ op: "new_layer", name: "Cut-out" })).layer.id as number;
  d.layers.find((l) => l.id === cut)!.box = { l: 100, t: 100, w: 200, h: 300 };
  return { ...p, d, cut, c: p.plugin.commands };
}

test("fill: the prompt goes to both places Photoshop reads it, inside bounds or the selection, as a new layer", async () => {
  const { c, d, state } = await setup();
  const r = await c.generate({ op: "fill", bounds: [10, 20, 210, 220], prompt: "red car" });
  assert.deepEqual([r.layer.bounds, r.layer.name, d.layers[1].id], [[-1, 9, 221, 231], "red car", r.layer.id], "just above the photo");
  const g = state.generated[0];
  assert.deepEqual([g._obj, g.prompt, g.serviceOptionsList.clio.gi_PROMPT, g.serviceOptionsList.clio.gi_MODE], ["syntheticFill", "red car", "red car", "tinp"]);
  assert.deepEqual([g.documentID, g.workflowType._value, g._options.dialogOptions], [d.id, "in_painting", "dontDisplay"]);
  assert.equal(d.selection.bounds, null, "no selection left behind");

  await c.select({ shape: "ellipse", bounds: [50, 50, 90, 90] });
  const removed = await c.generate({ op: "fill" });
  assert.deepEqual(removed.layer.bounds, [39, 39, 101, 101]);
  assert.deepEqual([state.generated[1].prompt, state.generated[1].serviceOptionsList.clio.gi_MODE], ["", "ginp"], "no prompt: from the surroundings");
});

test("harmonize: the cut-out's own layer, with the model Adobe's action uses; the result says where it is", async () => {
  const { c, cut, state } = await setup();
  const r = await c.generate({ op: "harmonize", layer_id: cut });
  const g = state.generated[0];
  assert.deepEqual([g._obj, g.layerID, g.serviceVersion, g.workflowType._value], ["syntheticGenHarmonize", cut, "gen_harmonize", "gen_harmonize"]);
  assert.deepEqual([r.layer.id !== cut, r.layer.bounds, r.box], [true, undefined, [100, 100, 300, 400]], "not the whole canvas");
});

test("expand: the canvas grows around the picture, only what is new is generated, under the design", async () => {
  const { c, d, state } = await setup();
  const r = await c.generate({ op: "expand", bounds: [0, -200, 1000, 600] });
  assert.deepEqual([r.document.width, r.document.height, d.layers.length], [1000, 800, 3]);
  const g = state.generated[0];
  assert.deepEqual([g._obj, g.workflowType._value, g.serviceOptionsList.clio.gi_MODE], ["syntheticFill", "out_painting", "ginp"]);
  assert.equal(d.layers.findIndex((l) => l.id === r.layer.id), 1, "just above the bottom layer, below the cut-out");
  for (const bounds of [undefined, [0, 0, 1000, 800], [0, 10, 1000, 900], [-50, 0, 900, 900]]) await rejects(c.generate({ op: "expand", bounds }), "BAD_ARGS");
  assert.equal(state.generated.length, 1);
  state.ai = "quota";
  await rejects(c.generate({ op: "expand", bounds: [-100, 0, 1000, 800] }), "PS_ERROR");
  assert.match(state.history.at(-1)!, /rollback$/, "a refused generation leaves no empty canvas behind");
});

test("expand and fill work on the photo, not on what happens to be selected: Adobe's AI sees only that layer and below", async () => {
  const { c, d, state } = await setup();
  const add = async (name: string, box: { l: number; t: number; w: number; h: number }) => {
    const id = (await c.layer_ops({ op: "new_layer", name })).layer.id as number;
    d.layers.find((l) => l.id === id)!.box = box;
    return id;
  };
  await add("Photo", { l: 0, t: -50, w: 1000, h: 600 });
  await add("Hidden photo", { l: 0, t: 0, w: 1000, h: 500 });
  d.layers[0].visible = false;
  const text = (await c.set_text({ text: "Title", size: 40 })).layer.id;
  const r = await c.generate({ op: "expand", bounds: [-100, 0, 1100, 500] });
  assert.equal(state.generated[0].sees[0], "Photo", "not the white background");
  const at = (id: number) => d.layers.findIndex((l) => l.id === id);
  assert.ok(at(text) < at(r.layer.id), "the text stays on top");
  d.layers = d.layers.filter((l) => l.id !== r.layer.id);
  d.activeLayers = [d.layers[d.layers.length - 1]];
  await c.generate({ op: "fill", bounds: [600, 100, 700, 200], prompt: "moon" });
  assert.equal(state.generated[1].sees[0], "Photo");
  await c.generate({ op: "fill", bounds: [600, 100, 700, 200], prompt: "moon", layer_id: text });
  assert.equal(state.generated[2].sees[0], "Title", "unless told where");
});

test("image: from text alone, over the canvas, whatever is selected", async () => {
  const { c, d, state } = await setup();
  await rejects(c.generate({ op: "image" }), "BAD_ARGS");
  await c.select({ shape: "rect", bounds: [0, 0, 50, 50] });
  const r = await c.generate({ op: "image", prompt: "cup of chai" });
  assert.deepEqual([r.layer.name, r.layer.bounds], ["cup of chai", [0, 0, d.width, d.height]]);
  assert.deepEqual([state.generated[0]._obj, state.generated[0].workflow], ["syntheticTextToImage", "text_to_image"]);
});

test("variation: the other results are there already, nothing is generated; preview shows them and changes nothing", async () => {
  const { c, d, cut, state } = await setup();
  const id = (await c.generate({ op: "fill", bounds: [10, 20, 210, 220], prompt: "red car" })).layer.id;
  assert.equal((await c.generate({ op: "variation", layer_id: id, pick: 3 })).pick, 3);
  assert.equal(d.layers.find((l) => l.id === id)!.variation, 2);
  await rejects(c.generate({ op: "variation", layer_id: cut, pick: 1 }), "PS_ERROR");
  await rejects(c.generate({ op: "variation", layer_id: id }), "BAD_ARGS");
  state.calls.length = state.history.length = 0;
  const sheet = await c.preview_tiles({ variations: id, max_edge: 768 });
  assert.deepEqual([sheet.views, state.calls.filter((x) => x.startsWith("variation"))], [["1", "2", "3"], ["variation 0", "variation 1", "variation 2"]]);
  assert.match(state.history.at(-1)!, /rollback$/, "looking changes nothing");
  assert.equal(state.generated.length, 1);
});

test("upscale: a new document, 2x unless asked; the old one stays", async () => {
  const { c, d, state } = await setup();
  const r = await c.generate({ op: "upscale" });
  assert.deepEqual([r.document.width, r.document.height, r.was.id], [2000, 1000, d.id]);
  assert.deepEqual(state.generated[0], { upscale: d.id, scale: 2 });
  assert.equal((await c.generate({ op: "upscale", document_id: d.id, scale: 4 })).document.width, 4000);
  (d as { generativeUpscale?: unknown }).generativeUpscale = undefined;
  assert.match((await rejects(c.generate({ op: "upscale", document_id: d.id }), "UNSUPPORTED")).hint, /27\.2/);
});

test("a request that can't work is refused before Adobe is asked", async () => {
  const { c, d, state } = await setup();
  await rejects(c.generate({ op: "fill", prompt: "x" }), "BAD_ARGS");
  await rejects(c.generate({ op: "harmonize" }), "BAD_ARGS");
  await rejects(c.generate({ op: "harmonize", layer_id: d.layers[d.layers.length - 1].id }), "BAD_ARGS");
  await rejects(c.generate({ op: "harmonize", layer_id: 4242 }), "NOT_FOUND");
  assert.equal(state.generated.length, 0, "no credits spent");
});

test("Photoshop's refusals come through, and the hint warns that a retry costs again", async () => {
  const { c, cut, state } = await setup();
  state.ai = "quota";
  assert.match((await rejects(c.generate({ op: "harmonize", layer_id: cut }), "PS_ERROR")).message, /enough credits/);
  state.ai = "silent";
  assert.match((await rejects(c.generate({ op: "harmonize", layer_id: cut }), "PS_ERROR")).hint, /every try spends credits/);
  assert.match((await rejects(c.generate({ op: "upscale" }), "PS_ERROR")).hint, /every try spends credits/);
});

test("without the user's yes nothing reaches Photoshop: alone or in a batch", async () => {
  const sent: Array<{ cmd: string; args: any; timeoutMs?: number }> = [];
  const seen = new Map<string, any>();
  const tool = ToolRegistry.prototype.tool;
  ToolRegistry.prototype.tool = function (this: ToolRegistry, name: string, ...rest: any[]) {
    (tool as any).call(this, name, ...rest);
    seen.set(name, this.specs.get(name));
  } as never;
  try {
    createServer({ call: async (cmd: string, args: unknown, o: { timeoutMs?: number }) => (sent.push({ cmd, args, timeoutMs: o.timeoutMs }), {}), warning: () => undefined } as never);
  } finally {
    ToolRegistry.prototype.tool = tool;
  }
  const { schema, run } = seen.get("generate");
  for (const credits_ok of [undefined, false]) {
    const r = schema.safeParse({ op: "fill", prompt: "x", credits_ok });
    assert.match(r.error.issues[0].message, /credits of the user's Adobe account/);
  }
  const problems = precheck([{ tool: "create_document", args: { width: 10, height: 10 } }, { tool: "generate", args: { op: "upscale" } }], { specs: seen });
  assert.deepEqual([problems.length, problems[0].step], [1, 2], "a batch is refused before its first step");

  const signal = new AbortController().signal;
  await rejects(run({ op: "harmonize", layer_id: 1, prompt: "x", credits_ok: true }, signal), "BAD_ARGS");
  await rejects(run({ op: "fill", scale: 4, credits_ok: true }, signal), "BAD_ARGS");
  await rejects(run({ op: "upscale", layer_id: 1, credits_ok: true }, signal), "BAD_ARGS"); // it would upscale everything
  assert.equal(sent.length, 0);
  const first = await run({ op: "upscale", scale: 4, credits_ok: true }, signal);
  const second = await run({ op: "fill", prompt: "x", credits_ok: true }, signal);
  assert.deepEqual([first.credits, first.session_credits, second.credits, second.session_credits], ["5-10", "5-10", "1", "6-11"], "what it cost, and so far");
  const free = schema.safeParse({ op: "variation", layer_id: 1, pick: 2 });
  assert.ok(free.success, "choosing a result needs no yes");
  assert.equal((await run(free.data, signal)).credits, undefined);
  assert.deepEqual(sent[0].args, { op: "upscale", scale: 4 });
  assert.ok(sent[0].timeoutMs! >= 300_000, "Adobe's servers take longer than a local command");
});
