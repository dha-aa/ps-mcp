// batch: several tool calls in one. Every call is a model round trip that re-reads the conversation, so building a
// document in 2 calls instead of 30 is the largest token saving there is. Each step runs through the tool's own schema,
// sandbox and handler. "$N.path" / "$name.path" strings take a value from an earlier step's result.
// All steps are checked before any runs. A step that fails stops the batch; the server keeps the steps and results, so
// resume sends only the fix, never the whole batch again.
import { randomUUID } from "node:crypto";
import * as z from "zod/v4";
import { CHARACTER_LIMIT } from "../config.ts";
import { PsToolError, toErrorBody } from "../errors.ts";
import { explainUnknownKeys, suggest } from "../suggest.ts";
import { FailedWith, WithImages, type Image, type ToolRegistry } from "./registry.ts";

const MAX_STEPS = 50;
/** results "auto": a step's result is returned whole up to this many characters. */
const AUTO_WHOLE = 600;
const RUNS_KEPT = 10;
const NOT_IN_BATCH = new Set(["batch", "guide"]);
const REF = /^\$(\d+|[A-Za-z_]\w*)((?:\.[\w-]+)*)$/;

type Obj = Record<string, unknown>;
interface Step {
  tool: string;
  args: Obj;
  as?: string;
}
interface Problem {
  step: number;
  tool: string;
  message: string;
}

const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

/** Stopped batches by id: their steps (defaults merged) and the results so far. */
const stopped = new Map<string, { steps: Step[]; results: unknown[] }>();

function parseMaybe(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** Accepts step shapes models send by mistake: JSON strings, name / arguments / params, client-prefixed tool names. */
export function normalizeStep(raw: unknown): unknown {
  const s = parseMaybe(raw);
  if (!isObj(s)) return s;
  const { tool, name, args, arguments: args2, params, ...rest } = s;
  const out: Obj = { ...rest };
  const t = tool ?? name;
  if (t !== undefined) out.tool = typeof t === "string" ? t.replace(/^mcp__.+?__/, "") : t;
  const a = args ?? args2 ?? params;
  if (a !== undefined) out.args = parseMaybe(a);
  return out;
}

function normalizeSteps(v: unknown): unknown {
  const s = parseMaybe(v);
  return Array.isArray(s) ? s.map(normalizeStep) : s;
}

/** The 1-based step a reference points to, or null when the string is not a reference ("$TSLA" stays text). */
function refOf(v: string, steps: Step[]): { n: number; keys: string[] } | null {
  const m = REF.exec(v);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : steps.findIndex((s) => s.as === m[1]) + 1;
  if (n === 0 && !/^\d+$/.test(m[1])) return null;
  return { n, keys: m[2].split(".").slice(1) };
}

/** A value in a step's result. "$bg.id" also finds layer.id / document.id: most results wrap what they made. */
function lookup(result: unknown, keys: string[]): unknown {
  const walk = (from: unknown) => keys.reduce<unknown>((o, k) => (o !== null && typeof o === "object" ? (o as Obj)[k] : undefined), from);
  const direct = walk(result);
  if (direct !== undefined || !isObj(result)) return direct;
  return walk(result.layer) ?? walk(result.document);
}

export function resolveRefs(v: unknown, results: unknown[], steps: Step[]): unknown {
  if (typeof v === "string") {
    if (v.startsWith("$$")) return v.slice(1);
    const r = refOf(v, steps);
    if (!r) return v;
    const got = lookup(results[r.n - 1], r.keys);
    if (got === undefined) throw new PsToolError("BAD_ARGS", `"${v}" is not in step ${r.n}'s result`, `Step ${r.n} returned ${JSON.stringify(results[r.n - 1]).slice(0, 300)}`);
    return got;
  }
  if (Array.isArray(v)) return v.map((x) => resolveRefs(x, results, steps));
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRefs(x, results, steps)]));
  return v;
}

type Path = string[];
function refPaths(v: unknown, steps: Step[], at: Path = []): Array<{ at: Path; ref: string; n: number }> {
  if (typeof v === "string") {
    const r = v.startsWith("$$") ? null : refOf(v, steps);
    return r ? [{ at, ref: v, n: r.n }] : [];
  }
  if (v === null || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, x]) => refPaths(x, steps, [...at, k]));
}

const startsWith = (p: Path, prefix: Path) => prefix.length <= p.length && prefix.every((k, i) => p[i] === k);

/** Objects merged key by key; everything else (arrays included) replaced. */
export function mergeArgs(base: Obj, over: Obj): Obj {
  const out: Obj = { ...base };
  for (const [k, x] of Object.entries(over)) out[k] = isObj(x) && isObj(out[k]) ? mergeArgs(out[k] as Obj, x) : x;
  return out;
}

/** Every problem the steps have, found before anything runs. A reference's value isn't known yet, so type errors at it don't count. */
export function precheck(steps: Step[], r: Pick<ToolRegistry, "specs">): Problem[] {
  const problems: Problem[] = [];
  const seen = new Set<string>();
  steps.forEach(({ tool, args, as }, i) => {
    const add = (message: string) => problems.push({ step: i + 1, tool, message });
    if (as !== undefined) {
      if (!/^[A-Za-z_]\w*$/.test(as)) add(`as "${as}": letters, digits and _, not starting with a digit`);
      if (seen.has(as)) add(`as "${as}" is used twice`);
      seen.add(as);
    }
    if (NOT_IN_BATCH.has(tool)) return add("not allowed in a batch: call it directly");
    const spec = r.specs.get(tool);
    if (!spec) {
      const near = suggest(tool, [...r.specs.keys()]);
      return add(`unknown tool${near ? ` (did you mean ${near}?)` : ""}`);
    }
    const refs = refPaths(args, steps);
    for (const x of refs) {
      if (x.n < 1 || x.n > i) add(`${x.at.join(".")}: "${x.ref}" is not an earlier step (the first is $1). For text starting with $ and a number write "$$"`);
    }
    const parsed = spec.schema.safeParse(args);
    for (const issue of parsed.success ? [] : parsed.error.issues) {
      const at = issue.path.map(String);
      if (refs.some((x) => startsWith(at, x.at) || (issue.code === "invalid_union" && startsWith(x.at, at)))) continue;
      add(`${at.join(".") || "args"}: ${at.length ? issue.message : explainUnknownKeys(issue.message, Object.keys(spec.schema.shape))}`);
    }
  });
  return problems;
}

/** A result cut to what later calls need: ids, names, paths. */
export function brief(v: unknown): unknown {
  if (Array.isArray(v)) return v.length > 20 ? { items: v.length } : v.map(brief);
  if (!isObj(v)) return v;
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    if (["id", "name", "path"].includes(k)) out[k] = x;
    else if (isObj(x) && "id" in x) out[k] = brief(x);
  }
  return Object.keys(out).length ? out : { fields: Object.keys(v).slice(0, 12) };
}

type Show = "auto" | "all" | "last" | "none";

function shown(results: unknown[], show: Show): Obj {
  if (show === "none" || !results.length) return {};
  const size = (v: unknown) => JSON.stringify(v).length;
  if (show === "last") return { results: results.slice(-1).map((x) => (size(x) > CHARACTER_LIMIT - 2000 ? brief(x) : x)) };
  let cut = 0;
  const out = show === "all" ? results : results.map((x) => (size(x) <= AUTO_WHOLE ? x : (cut++, brief(x))));
  // Every step already ran: shorten rather than fail, or the model would run it all again.
  if (size(out) > CHARACTER_LIMIT - 2000) return { results: results.slice(-1).map(brief), note: "Only the last result, shortened (too large). Every step listed ran." };
  return cut ? { results: out, note: `${cut} long result(s) cut to ids and names; results: "all" keeps them whole` } : { results: out };
}

const stepSchema = z.strictObject({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}), as: z.string().optional() });

export function registerBatchTool(r: ToolRegistry): void {
  r.tool(
    "batch",
    {
      title: "Batch",
      description:
        'Runs up to 50 tool calls in order in one call; prefer it for anything of more than one step. "$name.id" in args is the id a step named as: "name" made ("$1.id": step 1; "$$5" is the text "$5"). defaults: {tool: args} goes under every step of that tool. Every step is checked before any runs. A failing step stops the batch (earlier steps stay, each its own undo step) and returns a batch_id: call again with only resume. preview as the last step shows the result.',
    },
    z.strictObject({
      steps: z.preprocess(normalizeSteps, z.array(stepSchema).min(1).max(MAX_STEPS)).optional().describe("[{tool, args, as?}]"),
      defaults: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
      results: z.enum(["auto", "all", "last", "none"]).default("auto").describe("auto: long results cut to ids and names"),
      resume: z
        .strictObject({ batch_id: z.string(), step: z.preprocess(normalizeStep, stepSchema).optional(), skip: z.boolean().optional() })
        .optional()
        .describe("Continue a stopped batch at its failed step: step replaces it ({tool, args}), skip: true leaves it out, neither retries it"),
    }),
    async (a, signal, progress) => {
      if ((a.steps === undefined) === (a.resume === undefined)) throw new PsToolError("BAD_ARGS", "Pass either steps or resume.", "resume continues the kept steps; don't send them again.");
      let steps: Step[];
      let results: unknown[] = [];
      const id = a.resume?.batch_id ?? randomUUID().slice(0, 8);
      if (a.resume) {
        const prior = stopped.get(id);
        if (!prior) throw new PsToolError("NOT_FOUND", `No stopped batch ${id}.`, "It finished, or the server restarted. get_document shows what exists; send the missing steps.");
        steps = [...prior.steps];
        results = [...prior.results];
        const at = results.length;
        if (a.resume.step) steps[at] = { ...(a.resume.step as Step), as: steps[at].as };
        else if (a.resume.skip) results.push(null);
      } else {
        const defaults = (a.defaults ?? {}) as Record<string, Obj>;
        steps = (a.steps as Step[]).map((s) => (Object.hasOwn(defaults, s.tool) ? { ...s, args: mergeArgs(defaults[s.tool], s.args) } : s));
        const unused = Object.keys(defaults).filter((t) => !steps.some((s) => s.tool === t));
        if (unused.length) throw new PsToolError("BAD_ARGS", `defaults for ${unused.join(", ")}, which no step uses; nothing ran.`, "Key defaults by tool name.");
      }
      const first = results.length;
      const problems = precheck(steps, r).filter((p) => p.step > first);
      if (problems.length) {
        throw new FailedWith({ code: "BAD_ARGS", message: `${problems.length} problem(s); nothing ran.`, hint: a.resume ? "Fix resume.step and resume again." : "Fix them and send the batch again." }, { problems });
      }

      const images: Image[] = [];
      for (let i = first; i < steps.length; i++) {
        const { tool, args } = steps[i];
        try {
          if (signal.aborted) throw new PsToolError("TIMEOUT", "The client cancelled the batch before this step ran.");
          const spec = r.specs.get(tool)!;
          const parsed = spec.schema.safeParse(resolveRefs(args, results, steps));
          if (!parsed.success) throw new PsToolError("BAD_ARGS", parsed.error.issues.map((x) => `${x.path.join(".") || "args"}: ${x.message}`).join("; "));
          const out = await spec.run(parsed.data as never, signal);
          if (out instanceof WithImages) images.push(...out.images);
          results.push((out instanceof WithImages ? out.value : out) ?? {});
        } catch (e) {
          stopped.delete(id);
          stopped.set(id, { steps, results });
          while (stopped.size > RUNS_KEPT) stopped.delete(stopped.keys().next().value!);
          const err = toErrorBody(e);
          const unsure = err.code === "TIMEOUT" ? "The step may still have run: check get_document first. " : "";
          const hint = `${err.hint ? err.hint + " " : ""}${unsure}Then call batch with only resume: {batch_id, step: {tool, args}} (or skip: true).`;
          throw new FailedWith({ ...err, message: `Step ${i + 1} (${tool}): ${err.message}`, hint }, { batch_id: id, ran: i, ...shown(results.slice(first), a.results) }, images);
        }
        await progress(i + 1, steps.length, tool);
      }
      stopped.delete(id);
      const body = { steps: steps.length, ...shown(results.slice(first), a.results) };
      return new WithImages(first ? { resumed_at: first + 1, ...body } : body, images);
    },
  );
}
