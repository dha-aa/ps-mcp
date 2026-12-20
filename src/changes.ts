// Where the document changed since the last preview, so `preview changed: true` can show only that area.

type Obj = Record<string, unknown>;
const isBox = (v: unknown): v is number[] => Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number");
const MAX = 200;

/** The boxes a tool's result reports: what paint touched, else the bounds of the layers it made or changed. */
export function boxesIn(result: unknown, op?: string): number[][] {
  if (!result || typeof result !== "object") return [];
  const r = result as Obj;
  if (op && isBox(r[op])) return [r[op]];
  const out: number[][] = [];
  if (isBox(r.bounds)) out.push(r.bounds);
  if (isBox(r.box)) out.push(r.box);
  if (r.layer) out.push(...boxesIn(r.layer));
  if (Array.isArray(r.layers)) for (const l of r.layers) out.push(...boxesIn(l));
  return out;
}

export class Changes {
  private list: Array<{ doc?: number; box: number[] }> = [];

  record(tool: string, args: Obj, result: unknown): void {
    if (tool === "create_document" || tool === "open_image" || tool === "canvas" || tool === "history" || tool === "comps" || (tool === "generate" && (args.op === "upscale" || args.op === "expand"))) this.list = [];
    else for (const box of boxesIn(result, tool === "paint" ? (args.op as string) : undefined)) this.list.push({ doc: args.document_id as number | undefined, box });
    if (this.list.length > MAX) this.list = this.list.slice(-MAX);
  }

  /** The area changed in a document, with some room around it; null when nothing is known. */
  area(doc?: number): number[] | null {
    const last = this.list[this.list.length - 1]?.doc;
    const hits = this.list.filter((c) => (doc === undefined ? c.doc === last || c.doc === undefined : c.doc === doc || c.doc === undefined)).map((c) => c.box);
    if (!hits.length) return null;
    const u = [Math.min(...hits.map((b) => b[0])), Math.min(...hits.map((b) => b[1])), Math.max(...hits.map((b) => b[2])), Math.max(...hits.map((b) => b[3]))];
    const pad = Math.max(24, Math.max(u[2] - u[0], u[3] - u[1]) * 0.1);
    return [u[0] - pad, u[1] - pad, u[2] + pad, u[3] + pad].map(Math.round);
  }

  clear(): void {
    this.list = [];
  }
}
