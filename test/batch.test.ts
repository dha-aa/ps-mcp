// batch through the built server and the real plugin (fake Photoshop).
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { brief, mergeArgs } from "../src/tools/batch.ts";
import { loadPlugin } from "./plugin-harness.ts";
import { writePng } from "./png.ts";

const home = mkdtempSync(join(tmpdir(), "psmcp-batch-"));
const allowed = join(home, "allowed");
mkdirSync(allowed);
const outside = writePng(join(home, "outside.png"), 10, 10);
const client = new Client({ name: "batch", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ["dist/index.js"],
    env: { ...getDefaultEnvironment(), PS_MCP_BRIDGE_DIR: join(home, ".photoshop-mcp", "bridges"), PS_MCP_ALLOWED_DIRS: allowed, PS_MCP_CONNECT_WAIT_MS: "3000" },
    stderr: "pipe",
  }),
);
const p = loadPlugin({ home });
await p.plugin.scan();
after(async () => {
  for (const c of p.plugin.conns.values()) c.ws?.close();
  await client.close();
});

async function call(name: string, args: Record<string, unknown>) {
  const r = (await client.callTool({ name, arguments: args })) as { content: any[]; isError?: boolean };
  return { json: JSON.parse(r.content[0].text), isError: r.isError === true, content: r.content };
}
const layers = () => p.state.docs[p.state.docs.length - 1].layers;

test("builds a document in one call: names, $N, defaults, escaped $, preview image", async () => {
  const r = await call("batch", {
    defaults: { set_text: { size: 40, color: [1, 1, 1] } },
    steps: [
      { tool: "create_document", as: "doc", args: { width: 400, height: 300 } },
      { tool: "set_text", as: "title", args: { document_id: "$doc.id", text: "Hello" } },
      { tool: "set_text", args: { text: "$$99", size: 20 } },
      { tool: "set_layer", args: { layer_id: "$title.id", opacity: 50 } },
      { tool: "set_layer", args: { layer_id: "$3.layer.id", name: "$TSLA" } },
      { tool: "preview" },
    ],
  });
  assert.equal(r.isError, false, JSON.stringify(r.json));
  assert.equal(r.json.steps, 6);
  assert.equal(r.json.results.length, 6);
  assert.equal(r.content.filter((c) => c.type === "image").length, 1);
  const price = layers().find((l: any) => l.name === "$TSLA") as any;
  assert.equal(price.textItem.contents, "$99");
  assert.equal(price.textItem.characterStyle.size, 20);
  assert.equal((layers().find((l: any) => l.id === r.json.results[1].layer.id) as any).opacity, 50);
});

test("every problem is found before anything runs", async () => {
  const docs = p.state.docs.length;
  const r = await call("batch", {
    steps: [
      { tool: "create_document", args: { width: 10, height: 10 } },
      { tool: "set_layr", args: {} },
      { tool: "set_layer", args: { layer: 3 } },
      { tool: "set_layer", args: { layer_id: "$9.id" } },
      { tool: "batch", args: {} },
      { tool: "set_layer", args: { layer_id: "$1.id", opacity: 500 } },
    ],
  });
  assert.equal(r.isError, true);
  assert.equal(p.state.docs.length, docs, "nothing ran");
  const at = (n: number) => r.json.problems.filter((x: any) => x.step === n).map((x: any) => x.message).join("; ");
  assert.match(at(2), /did you mean set_layer/);
  assert.match(at(3), /did you mean layer_id/);
  assert.match(at(4), /not an earlier step/);
  assert.match(at(5), /call it directly/);
  assert.match(at(6), /opacity/);
  assert.doesNotMatch(at(6), /layer_id/, "a reference's type is not judged");
});

test("a failed step keeps the rest on the server: resume sends only the fix", async () => {
  const r = await call("batch", {
    steps: [
      { tool: "create_document", args: { width: 100, height: 100 } },
      { tool: "set_layer", as: "bad", args: { layer_id: 99999, name: "x" } },
      { tool: "set_text", as: "t", args: { text: "after" } },
      { tool: "set_layer", args: { layer_id: "$t.id", name: "renamed" } },
    ],
  });
  assert.equal(r.isError, true);
  assert.equal(r.json.error.code, "NOT_FOUND");
  assert.equal(r.json.ran, 1);
  const docs = p.state.docs.length;
  const still = await call("batch", { resume: { batch_id: r.json.batch_id } });
  assert.equal(still.isError, true, "a plain retry fails the same way and stays resumable");
  const ok = await call("batch", { resume: { batch_id: r.json.batch_id, step: { tool: "layer_ops", args: { op: "new_layer", name: "n" } } } });
  assert.equal(ok.isError, false, JSON.stringify(ok.json));
  assert.equal(ok.json.resumed_at, 2);
  assert.equal(ok.json.results.length, 3, "only the new results");
  assert.equal(p.state.docs.length, docs, "earlier steps did not run again");
  assert.ok(layers().some((l: any) => l.name === "renamed"));
  assert.equal((await call("batch", { resume: { batch_id: r.json.batch_id } })).json.error.code, "NOT_FOUND", "finished");
});

test("skip leaves the failed step out; paths stay sandboxed inside a batch", async () => {
  const r = await call("batch", { steps: [{ tool: "place_image", args: { path: outside } }, { tool: "layer_ops", args: { op: "new_layer", name: "skipped-to" } }] });
  assert.equal(r.json.error.code, "FORBIDDEN");
  const ok = await call("batch", { resume: { batch_id: r.json.batch_id, skip: true }, results: "none" });
  assert.deepEqual(ok.json, { resumed_at: 2, steps: 2 });
  assert.ok(layers().some((l: any) => l.name === "skipped-to"));
});

test("accepts the step shapes models send by mistake", async () => {
  const r = await call("batch", { steps: JSON.stringify([{ name: "mcp__photoshop__layer_ops", arguments: '{"op":"new_layer","name":"odd"}' }]) });
  assert.equal(r.isError, false, JSON.stringify(r.json));
});

test("a wrong argument name in a direct call says the right one", async () => {
  assert.match((await call("set_layer", { layer: 1 })).json.error.message, /did you mean layer_id/);
});

test("brief keeps ids, names and paths; mergeArgs merges objects and replaces arrays", () => {
  assert.deepEqual(brief({ layer: { id: 1, name: "a", bounds: [0] }, effects: ["x"] }), { layer: { id: 1, name: "a" } });
  assert.deepEqual(mergeArgs({ a: { x: 1, y: 2 }, c: [1, 2] }, { a: { y: 3 }, c: [9] }), { a: { x: 1, y: 3 }, c: [9] });
});
