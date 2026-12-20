// Registers tools with one result and error format: compact JSON text, {error:{code,message,hint}} on failure,
// every MCP annotation set, oversized results replaced by an error.
import type { McpServer } from "@modelcontextprotocol/server";
import type * as z from "zod/v4";
import type { Bridge } from "../bridge.ts";
import { Changes } from "../changes.ts";
import { CHARACTER_LIMIT } from "../config.ts";
import { PsToolError, toErrorBody, type ToolErrorBody } from "../errors.ts";

export interface Image {
  data: string;
  mimeType: string;
}

/** A result with images: `value` becomes the text block, each image an image block after it. */
export class WithImages {
  readonly value: unknown;
  readonly images: Image[];
  constructor(value: unknown, images: Image[]) {
    this.value = value;
    this.images = images;
  }
}

/** An error with more to say than code / message / hint (a batch: its id, how far it got, results so far). */
export class FailedWith extends Error {
  readonly body: ToolErrorBody;
  readonly extra: Record<string, unknown>;
  readonly images: Image[];
  constructor(body: ToolErrorBody, extra: Record<string, unknown>, images: Image[] = []) {
    super(body.message);
    this.body = body;
    this.extra = extra;
    this.images = images;
  }
}

/** Plain text, not JSON (the guide: JSON would escape every quote in its examples). */
export class PlainText {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

/** Reports progress to a client that asked for it, which keeps a long call from timing out. */
export type Progress = (done: number, total: number, message: string) => Promise<void>;

export type Run = (args: any, signal: AbortSignal, progress?: Progress) => Promise<unknown>;

interface RequestContext {
  mcpReq: {
    signal: AbortSignal;
    _meta?: { progressToken?: string | number };
    notify?: (n: { method: "notifications/progress"; params: Record<string, unknown> }) => Promise<void>;
  };
}

function progressFor(ctx: RequestContext): Progress {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  return async (progress, total, message) => {
    if (progressToken === undefined || !ctx.mcpReq.notify) return;
    await ctx.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress, total, message } }).catch(() => {});
  };
}

/** Float noise costs tokens: 6 significant digits are exact enough for pixels, percents and colours. */
function tidy(_key: string, v: unknown): unknown {
  return typeof v === "number" && !Number.isInteger(v) && Number.isFinite(v) ? Number(v.toPrecision(6)) : v;
}

export interface ToolMeta {
  title: string;
  description: string;
  readOnly?: boolean;
  /** Defaults to true for tools that aren't read-only. */
  destructive?: boolean;
  idempotent?: boolean;
  /** Reaches the network (uxp_docs, generate). */
  openWorld?: boolean;
  /** What to do when the result is too large. */
  tooLargeHint?: string;
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
interface Result {
  content: Content[];
  isError?: boolean;
  [k: string]: unknown;
}

export function errorResult(e: unknown): Result {
  if (e instanceof FailedWith) {
    const images: Content[] = e.images.map((im) => ({ type: "image", data: im.data, mimeType: im.mimeType }));
    return { content: [{ type: "text", text: JSON.stringify({ error: e.body, ...e.extra }, tidy) }, ...images], isError: true };
  }
  return { content: [{ type: "text", text: JSON.stringify({ error: toErrorBody(e) }) }], isError: true };
}

export function okResult(out: unknown, hint: string, readOnly: boolean): Result {
  if (out instanceof PlainText) return { content: [{ type: "text", text: out.text }] };
  const value = out instanceof WithImages ? out.value : out;
  let text = value === undefined ? "{}" : JSON.stringify(value, tidy);
  if (text.length > CHARACTER_LIMIT) {
    // A change that already happened must not look like a failure, or it gets retried and done twice.
    if (!readOnly) text = JSON.stringify({ done: true, note: `The command ran; its result (${text.length} characters) is too large to show.` });
    else return errorResult(new PsToolError("BAD_ARGS", `Result too large (${text.length} characters, limit ${CHARACTER_LIMIT}).`, hint));
  }
  const content: Content[] = [{ type: "text", text }];
  if (out instanceof WithImages) for (const im of out.images) content.push({ type: "image", data: im.data, mimeType: im.mimeType });
  return { content };
}

export class ToolRegistry {
  readonly names: string[] = [];
  /** Where the document changed since the last preview. */
  readonly changes = new Changes();
  /** Every tool's schema and handler: batch runs them, the guide prints their signatures. */
  readonly specs = new Map<string, { schema: z.ZodObject; description: string; run: Run }>();
  private readonly server: McpServer;
  private readonly bridge: Bridge;

  constructor(server: McpServer, bridge: Bridge) {
    this.server = server;
    this.bridge = bridge;
  }

  /** A tool with server-side logic. */
  tool<S extends z.ZodObject>(name: string, meta: ToolMeta, schema: S, run: (args: z.infer<S>, signal: AbortSignal, progress: Progress) => Promise<unknown>): void {
    this.names.push(name);
    const tracked: Run = async (args, signal, progress) => {
      const out = await run(args, signal, progress ?? (async () => {}));
      if (meta.readOnly !== true && name !== "batch") this.changes.record(name, args, out); // a batch's steps record themselves
      return out;
    };
    this.specs.set(name, { schema, description: meta.description, run: tracked });
    const readOnly = meta.readOnly === true;
    this.server.registerTool(
      name,
      {
        title: meta.title,
        description: meta.description,
        inputSchema: schema,
        annotations: {
          title: meta.title,
          readOnlyHint: readOnly,
          destructiveHint: readOnly ? false : meta.destructive !== false,
          idempotentHint: meta.idempotent === true,
          openWorldHint: meta.openWorld === true,
        },
      },
      (async (args: z.infer<S>, ctx: RequestContext) => {
        try {
          return this.warn(okResult(await tracked(args, ctx.mcpReq.signal, progressFor(ctx)), meta.tooLargeHint ?? "Ask for less (filters or a smaller scope).", readOnly));
        } catch (e) {
          return this.warn(errorResult(e));
        }
      }) as never,
    );
  }

  /** Adds the bridge's warning (an outdated plugin) to a result, where the model sees it. */
  private warn(r: Result): Result {
    const w = this.bridge.warning();
    if (w) r.content.push({ type: "text", text: JSON.stringify({ warning: w }) });
    return r;
  }

  /** A tool that forwards its (prepared) arguments to the plugin command of the same name. */
  bridged<S extends z.ZodObject>(
    name: string,
    meta: ToolMeta,
    schema: S,
    prepare: (args: z.infer<S>) => unknown | Promise<unknown> = (a) => a,
  ): void {
    this.tool(name, meta, schema, async (args, signal) => this.bridge.call(name, await prepare(args), { signal }));
  }

  call(cmd: string, args: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<unknown> {
    return this.bridge.call(cmd, args, { signal, timeoutMs });
  }
}
