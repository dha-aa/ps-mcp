// review: what a designer checks before showing work, worked out from layer data and one small thumbnail the model
// never sees. Findings are short sentences: an image costs hundreds of tokens, these a few dozen.

export interface ReviewLayer {
  id: number;
  name: string;
  kind: string;
  bounds: number[];
  opacity?: number;
  blend?: string;
  masked?: boolean;
  /** % of a text hidden behind what is above it. */
  covered?: number;
  /** Sides where a cut-out ends in a straight line inside the canvas. */
  cut_edge?: string;
  text?: { size: number; font: string; color?: number[]; recolored?: boolean; hidden?: { text_height: number; box_height: number } };
}

export interface ReviewInput {
  width: number;
  height: number;
  /** Visible layers, top first, groups opened. */
  layers: ReviewLayer[];
  thumb?: { width: number; height: number; components: number; data: Uint8Array };
}

const MAX_ISSUES = 15;
const w = (b: number[]) => b[2] - b[0];
const h = (b: number[]) => b[3] - b[1];
const cx = (b: number[]) => (b[0] + b[2]) / 2;
const cy = (b: number[]) => (b[1] + b[3]) / 2;
const area = (b: number[]) => Math.max(0, w(b)) * Math.max(0, h(b));
const overlap = (a: number[], b: number[]) => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])].map((v, i, o) => (i > 1 ? Math.max(v, o[i - 2]) : v)));
const tag = (l: ReviewLayer) => `"${l.name.length > 24 ? l.name.slice(0, 23) + "…" : l.name}" (${l.id})`;
const r1 = (n: number) => Math.round(n * 10) / 10;

/** WCAG relative luminance of 0-1 sRGB. */
function luminance(c: ArrayLike<number>): number {
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}
const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** Contrast of a text colour against the pixels in a thin ring just outside its box: [typical, worst tenth]. */
export function contrastAround(input: ReviewInput, box: number[], color: number[]): [number, number] | null {
  const t = input.thumb;
  if (!t) return null;
  const k = t.width / input.width;
  const b = [Math.floor(box[0] * k) - 1, Math.floor(box[1] * k) - 1, Math.ceil(box[2] * k), Math.ceil(box[3] * k)];
  const lum = luminance(color);
  const found: number[] = [];
  const at = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= t.width || y >= t.height) return;
    const i = (y * t.width + x) * t.components;
    found.push(ratio(lum, luminance([t.data[i] / 255, t.data[i + 1] / 255, t.data[i + 2] / 255])));
  };
  for (let x = b[0]; x <= b[2]; x++) at(x, b[1]), at(x, b[3]);
  for (let y = b[1] + 1; y < b[3]; y++) at(b[0], y), at(b[2], y);
  if (!found.length) return null;
  found.sort((p, q) => p - q);
  return [found[found.length >> 1], found[Math.floor(found.length / 10)]];
}

/** Rows (or columns) of 3+ alike layers whose gaps differ. */
function unevenGaps(layers: ReviewLayer[], S: number): string[] {
  const out: string[] = [];
  for (const [lo, hi, mid, what] of [[0, 2, cy, "row"], [1, 3, cx, "column"]] as const) {
    const left = new Set(layers);
    for (const l of layers) {
      if (!left.has(l)) continue;
      const row = [...left].filter((o) => o.kind === l.kind && Math.abs(mid(o.bounds) - mid(l.bounds)) <= 2 && Math.abs(w(o.bounds) - w(l.bounds)) <= w(l.bounds) * 0.05 && Math.abs(h(o.bounds) - h(l.bounds)) <= h(l.bounds) * 0.05);
      if (row.length < 3) continue;
      row.forEach((o) => left.delete(o));
      row.sort((p, q) => p.bounds[lo] - q.bounds[lo]);
      const gaps = row.slice(1).map((o, i) => o.bounds[lo] - row[i].bounds[hi]);
      const spread = Math.max(...gaps) - Math.min(...gaps);
      // Very different gaps are a layout choice; slightly different ones are a slip.
      if (spread > 2 && spread < S * 0.08) out.push(`Uneven gaps in the ${what} ${row.map((o) => o.id).join(", ")}: ${gaps.map(r1).join(", ")} px (align distribute).`);
    }
  }
  return out;
}

/** Edges or centres that nearly line up. */
function nearMisses(layers: ReviewLayer[], W: number, S: number): string[] {
  const out: string[] = [];
  const tol = Math.max(3, S * 0.008);
  const off = (d: number) => Math.abs(d) > 1.5 && Math.abs(d) <= tol;
  const centred = (l: ReviewLayer) => Math.abs(cx(l.bounds) - W / 2) <= 1.5;
  for (const l of layers) if (off(cx(l.bounds) - W / 2)) out.push(`${tag(l)} is ${r1(Math.abs(cx(l.bounds) - W / 2))} px off the canvas's centre.`);
  for (let i = 0; i < layers.length; i++) {
    for (let j = i + 1; j < layers.length; j++) {
      const [a, b] = [layers[i].bounds, layers[j].bounds];
      const d = a[0] - b[0];
      // Sharing a centre or a right edge is an alignment of its own.
      if (!off(d) || Math.abs(cx(a) - cx(b)) <= 1.5 || Math.abs(a[2] - b[2]) <= 1.5 || centred(layers[i]) || centred(layers[j])) continue;
      out.push(`Left edges of ${tag(layers[i])} and ${tag(layers[j])} are ${r1(Math.abs(d))} px apart.`);
    }
  }
  return out;
}

export function review(input: ReviewInput): { issues: string[]; checked: number; more?: number } {
  const { width: W, height: H, layers } = input;
  const S = Math.min(W, H);
  const canvas = [0, 0, W, H];
  const texts = layers.filter((l) => l.text && area(l.bounds) > 0);
  const serious: string[] = [];
  const minor: string[] = [];

  for (const l of layers) {
    if (area(l.bounds) > 0 && overlap(l.bounds, canvas) === 0) serious.push(`${tag(l)} is entirely outside the canvas.`);
  }
  for (const l of layers) if (l.cut_edge) serious.push(`${tag(l)} ends in a straight cut on its ${l.cut_edge}: fade it, cover it, or let it run off the canvas.`);
  // One line for many: fifteen "is small" lines say no more than one.
  const small: ReviewLayer[] = [];
  const close: ReviewLayer[] = [];
  let nearest = Infinity;
  const many = (ls: ReviewLayer[]) => (ls.length === 1 ? `${tag(ls[0])} is` : `${ls.length} texts (${ls.slice(0, 8).map((l) => l.id).join(", ")}${ls.length > 8 ? " ..." : ""}) are`);
  for (const t of texts) {
    const b = t.bounds;
    const s = t.text!;
    if (s.hidden) serious.push(`${tag(t)}: text cut off, it needs ${s.hidden.text_height} px and its box is ${s.hidden.box_height} px high.`);
    const inside = overlap(b, canvas);
    if (inside > 0 && inside < area(b) * 0.995) serious.push(`${tag(t)} runs off the canvas.`);
    else if (inside > 0) {
      const edge = Math.min(b[0], b[1], W - b[2], H - b[3]);
      if (edge < S * 0.04) close.push(t), (nearest = Math.min(nearest, edge));
      if (H / W >= 1.7 && (b[1] < H * 0.1 || b[3] > H * 0.8)) minor.push(`${tag(t)} is under a story's app buttons (${b[1] < H * 0.1 ? "top 10%" : "bottom 20%"}).`);
    }
    if (s.size < S * 0.02) small.push(t);
    if (s.color && !s.recolored && (t.opacity ?? 100) > 60) {
      const c = contrastAround(input, b, s.color);
      const need = s.size >= S * 0.04 ? 3 : 4.5;
      if (c && c[0] < need) serious.push(`${tag(t)}: low contrast ${r1(c[0])}:1 (needs ${need}).`);
      else if (c && c[1] < need * 0.6) minor.push(`${tag(t)}: contrast drops to ${r1(c[1])}:1 on part of its background.`);
    }
    const above = layers.slice(0, layers.indexOf(t));
    const cover = above.find((o) => !o.text && !o.masked && ["solidColor", "pixel", "smartObject"].includes(o.kind) && (o.opacity ?? 100) >= 90 && (o.blend ?? "normal") === "normal" && overlap(o.bounds, b) > area(b) * 0.5);
    if (t.covered !== undefined) {
      if (t.covered >= 45) serious.push(`${tag(t)} is ${t.covered}% hidden behind what is above it.`);
    } else if (cover) serious.push(`${tag(t)} may be covered by ${tag(cover)} above it.`);
  }
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [a, b] = [texts[i], texts[j]];
      if (overlap(a.bounds, b.bounds) > Math.min(area(a.bounds), area(b.bounds)) * 0.05) serious.push(`${tag(a)} and ${tag(b)} overlap.`);
    }
  }
  if (small.length) minor.push(`${many(small)} small: ${r1(Math.min(...small.map((t) => t.text!.size)))} px (at least ${Math.round(S * 0.02)}).`);
  if (close.length) minor.push(`${many(close)} ${Math.round(nearest)} px from the edge (margin: ${Math.round(S * 0.05)}).`);
  const families = [...new Set(texts.map((t) => t.text!.font.replace(/-.*/, "").replace(/(PS)?MT$/, "")))];
  if (families.length > 2) minor.push(`${families.length} font families: ${families.join(", ")}.`);
  // Backgrounds and textures bleed on purpose: only things placed inside the canvas are expected to line up.
  // Confetti and other crumbs line up with nothing on purpose.
  const placed = layers.filter((l) => area(l.bounds) > (l.text ? 0 : W * H * 0.004) && area(l.bounds) < W * H * 0.6 && !l.masked);
  const near = nearMisses(placed, W, S);
  minor.push(...unevenGaps(placed, S), ...near.slice(0, 3), ...(near.length > 3 ? [`${near.length - 3} more edges nearly line up.`] : []));

  const all = [...serious, ...minor];
  return all.length > MAX_ISSUES ? { issues: all.slice(0, MAX_ISSUES), more: all.length - MAX_ISSUES, checked: layers.length } : { issues: all, checked: layers.length };
}
