// "Did you mean" for wrong argument and tool names: a wrong name costs a whole round trip, so the error says the right one.

/** Names a model mixes up across tools; a key in one group suggests the tool's own name from it. */
const SAME: string[][] = [
  ["layer_id", "layer", "id"], ["layer_ids", "layers", "ids", "layer_id"], ["document_id", "document", "doc", "doc_id"],
  ["color", "colour", "fill", "fill_color"], ["colors", "colours", "stops", "gradient_stops"], ["size", "font_size", "fontSize", "width"],
  ["text", "content", "contents"], ["blend", "blend_mode", "mode"], ["path", "file", "file_path", "output_path"], ["op", "action", "operation"],
  ["bounds", "rect", "box", "region"], ["rotate", "rotation", "angle"], ["font", "font_family", "font_name"], ["max_edge", "max_size", "size"],
];

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** The valid name `key` most likely meant: a known synonym, else a near spelling. */
export function suggest(key: string, valid: string[]): string | undefined {
  for (const g of SAME) {
    if (!g.includes(key)) continue;
    const hit = g.find((n) => n !== key && valid.includes(n));
    if (hit) return hit;
  }
  let best: string | undefined;
  for (const v of valid) if (best === undefined || distance(key, v) < distance(key, best)) best = v;
  return best !== undefined && distance(key, best) <= Math.max(1, Math.floor(best.length / 3)) ? best : undefined;
}

/** Adds "(did you mean x?)" after zod's top-level `Unrecognized key: "a"`, alone or among the SDK's comma-joined
 * issues. A nested one ("stroke: Unrecognized key ...") is left alone: `valid` are the tool's own arguments. */
export function explainUnknownKeys(message: string, valid: string[]): string {
  return message.replace(/(?<=^|[,;] )Unrecognized keys?: ("[^"]+"(?:, "[^"]+")*)/g, (all, keys: string) => {
    const hints = [...keys.matchAll(/"([^"]+)"/g)].map((m) => [m[1], suggest(m[1], valid)]).filter((h) => h[1]);
    return hints.length ? `${all} (did you mean ${hints.map((h) => (hints.length > 1 ? `${h[0]} -> ${h[1]}` : h[1])).join(", ")}?)` : all;
  });
}
