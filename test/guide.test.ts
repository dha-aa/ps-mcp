// The guide must stay true: its map names exactly the registered tools and every example passes the real schemas.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { EXAMPLE, guideText, signature, TOOL_MAP, TOPICS, topicText } from "../src/guide.ts";
import { createServer, SERVER_INSTRUCTIONS } from "../src/server.ts";
import { precheck } from "../src/tools/batch.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import { suggest } from "../src/suggest.ts";

const bridge = { call: async () => ({}), warning: () => undefined } as never;
const seen = new Map<string, any>();
const tool = ToolRegistry.prototype.tool;
ToolRegistry.prototype.tool = function (this: ToolRegistry, name: string, meta: any, schema: any, run: any) {
  tool.call(this, name, meta, schema, run);
  seen.set(name, this.specs.get(name));
} as never;
const { tools } = createServer(bridge);
const specs = { specs: seen };

test("the map names every tool once and no other", () => {
  assert.deepEqual(TOOL_MAP.flatMap(([, rows]) => rows.map(([t]) => t)).sort(), [...tools].sort());
});

test("every example call passes its tool's schema (batch steps too)", () => {
  let n = 0;
  for (const t of TOPICS) {
    for (const line of topicText(t).split("\n")) {
      const m = EXAMPLE.exec(line);
      assert.ok(m || !line.startsWith("  "), `not a valid example: ${line}`);
      if (!m) continue;
      n++;
      const args = JSON.parse(m[2]);
      const r = seen.get(m[1]).schema.safeParse(args);
      assert.ok(r.success, `${t}: ${line}\n${r.error?.message}`);
      if (m[1] !== "batch") continue;
      if (args.resume) assert.deepEqual(precheck([r.data.resume.step], specs), []);
      else assert.deepEqual(precheck(r.data.steps.map((s: any) => ({ ...s, args: { ...args.defaults?.[s.tool], ...s.args } })), specs), [], line);
    }
  }
  assert.ok(n >= 18, `${n} examples`);
});

test("signatures come from the schemas", () => {
  assert.equal(signature("export", seen.get("export").schema), 'export(path: str, format?: png|jpg|psd|gif|tif|pdf, quality?: int, as_copy?: bool=true, overwrite?: bool=false)');
  const all = guideText([], [...seen].map(([name, s]) => ({ name, ...s })));
  assert.match(all, /set_layer\(layer_id: int, .*blend\?: blend mode/);
  assert.match(all, /Blend modes: normal, multiply/);
  assert.doesNotMatch(all, /: any[,)]/, "every argument has a type");
  assert.match(all, /topics\?: \(map\|/);
  console.error(`every signature and description: ${all.length} characters`);
});

test("the instructions fit what Claude Code shows", () => assert.ok(SERVER_INSTRUCTIONS.length < 4096));

test("generate only when the user says so, wherever a model reads about it", () => {
  assert.match(SERVER_INSTRUCTIONS, /Edit, don't generate: .*real photo.*only for when the user says to generate.*Never for text/);
  assert.match(seen.get("generate").description, /only when the user says to generate.*Otherwise edit: a real photo.*let the user decide.*Never for text/s);
  assert.match(topicText("map"), /- generate: only when the user says to generate/);
  assert.match(topicText("photo"), /generate \(Photoshop's AI\) is only for when the user says to generate/);
});

test("suggest: synonyms and near spellings, nothing far-fetched", () => {
  assert.equal(suggest("layer", ["layer_id", "name"]), "layer_id");
  assert.equal(suggest("font_size", ["font", "size"]), "size");
  assert.equal(suggest("opacty", ["opacity", "name"]), "opacity");
  assert.equal(suggest("zzz", ["opacity", "name"]), undefined);
});
