// SVG path data -> cubic Bezier subpaths for Photoshop's shape layers. Every command, absolute and relative.
import { PsToolError } from "./errors.ts";

/** [x, y, forward handle x, y, backward handle x, y] */
export type Knot = [number, number, number, number, number, number];
export interface Subpath {
  closed: boolean;
  points: Knot[];
}

const NEED: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const bad = (why: string): never => {
  throw new PsToolError("BAD_ARGS", `d is not a valid SVG path: ${why}.`, 'For example "M100 100 C150 20 250 20 300 100 Z".');
};

/** An arc as cubic segments (SVG implementation notes, F.6). */
function arc(x0: number, y0: number, rx: number, ry: number, turn: number, large: number, sweep: number, x: number, y: number): number[][] {
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  if (!rx || !ry) return [[x0, y0, x, y, x, y]];
  if (x0 === x && y0 === y) return [];
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const [dx, dy] = [(x0 - x) / 2, (y0 - y) / 2];
  const [px, py] = [c * dx + s * dy, -s * dx + c * dy];
  const k = Math.sqrt(Math.max(1, (px / rx) ** 2 + (py / ry) ** 2));
  rx *= k;
  ry *= k;
  const under = (rx * ry) ** 2 - (rx * py) ** 2 - (ry * px) ** 2;
  const q = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, under / ((rx * py) ** 2 + (ry * px) ** 2)));
  const [ux, uy] = [(q * rx * py) / ry, (-q * ry * px) / rx];
  const [cx, cy] = [c * ux - s * uy + (x0 + x) / 2, s * ux + c * uy + (y0 + y) / 2];
  const from = Math.atan2((py - uy) / ry, (px - ux) / rx);
  let span = Math.atan2((-py - uy) / ry, (-px - ux) / rx) - from;
  if (sweep && span < 0) span += 2 * Math.PI;
  if (!sweep && span > 0) span -= 2 * Math.PI;
  const n = Math.ceil(Math.abs(span) / (Math.PI / 2) - 1e-9);
  const h = (4 / 3) * Math.tan(span / n / 4);
  const at = (u: number, v: number) => [cx + c * rx * u - s * ry * v, cy + s * rx * u + c * ry * v];
  return Array.from({ length: n }, (_, i) => {
    const [a, b] = [from + (span * i) / n, from + (span * (i + 1)) / n];
    return [...at(Math.cos(a) - h * Math.sin(a), Math.sin(a) + h * Math.cos(a)), ...at(Math.cos(b) + h * Math.sin(b), Math.sin(b) - h * Math.cos(b)), ...at(Math.cos(b), Math.sin(b))];
  });
}

type Ctrl = { kind: string; x: number; y: number } | null;

export function parseSvgPath(d: string): Subpath[] {
  const out: Subpath[] = [];
  let sub: Subpath | null = null;
  let [x, y, sx, sy] = [0, 0, 0, 0];
  let ctrl = null as Ctrl;
  const parts = d.match(/[a-z][^a-z]*(?:e[-+]?\d[^a-z]*)*/gi) ?? [];
  if (!/^\s*m/i.test(d)) bad("it must start with M");
  for (const part of parts) {
    const cmd = part[0];
    const C = cmd.toUpperCase();
    const need = NEED[C];
    if (need === undefined) bad(`unknown command ${cmd}`);
    let rest = part.slice(1);
    const nums: number[] = [];
    // Arc flags may be written without spaces: "a5 5 0 01 10 10".
    for (;;) {
      rest = rest.replace(/^[\s,]+/, "");
      if (!rest) break;
      const flag = C === "A" && (nums.length % 7 === 3 || nums.length % 7 === 4);
      const m = (flag ? /^[01]/ : /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i).exec(rest);
      if (!m) return bad(`"${rest.slice(0, 12)}" in ${cmd}`);
      nums.push(Number(m[0]));
      rest = rest.slice(m[0].length);
    }
    if (C === "Z") {
      if (sub) sub.closed = true;
      [x, y, ctrl] = [sx, sy, null];
      sub = null;
      continue;
    }
    if (!nums.length || nums.length % need) bad(`${cmd} takes ${need} numbers, got ${nums.length}`);
    for (let i = 0; i < nums.length; i += need) {
      const v = nums.slice(i, i + need);
      if (cmd !== C) {
        if (C === "H") v[0] += x;
        else if (C === "V") v[0] += y;
        else if (C === "A") (v[5] += x), (v[6] += y);
        else for (let k = 0; k < v.length; k++) v[k] += k % 2 ? y : x;
      }
      if (C === "M" && i === 0) {
        [x, y] = [sx, sy] = [v[0], v[1]];
        sub = { closed: false, points: [[x, y, x, y, x, y]] };
        out.push(sub);
        ctrl = null;
        continue;
      }
      if (!sub) {
        sub = { closed: false, points: [[x, y, x, y, x, y]] }; // drawing goes on after Z from where it began
        out.push(sub);
      }
      let segs: number[][];
      let next = null as Ctrl;
      const mirror = (kind: string) => (ctrl?.kind === kind ? [2 * x - ctrl.x, 2 * y - ctrl.y] : [x, y]);
      if (C === "C" || C === "S") {
        const [a, b] = C === "C" ? [v[0], v[1]] : mirror("C");
        const r = C === "C" ? v.slice(2) : v;
        segs = [[a, b, ...r]];
        next = { kind: "C", x: r[0], y: r[1] };
      } else if (C === "Q" || C === "T") {
        const [a, b] = C === "Q" ? [v[0], v[1]] : mirror("Q");
        const [ex, ey] = C === "Q" ? [v[2], v[3]] : v;
        segs = [[x + (2 / 3) * (a - x), y + (2 / 3) * (b - y), ex + (2 / 3) * (a - ex), ey + (2 / 3) * (b - ey), ex, ey]];
        next = { kind: "Q", x: a, y: b };
      } else if (C === "A") segs = arc(x, y, v[0], v[1], v[2], v[3], v[4], v[5], v[6]);
      else {
        const [ex, ey] = C === "H" ? [v[0], y] : C === "V" ? [x, v[0]] : v;
        segs = [[x, y, ex, ey, ex, ey]];
      }
      for (const [a, b, c, e, ex, ey] of segs) {
        const last = sub.points[sub.points.length - 1];
        last[2] = a;
        last[3] = b;
        sub.points.push([ex, ey, ex, ey, c, e]);
        [x, y] = [ex, ey];
      }
      ctrl = next;
    }
  }
  for (const s of out) {
    // A last point on top of the first is one corner, not two.
    const [p, q] = [s.points[0], s.points[s.points.length - 1]];
    if (s.points.length > 2 && Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-3) {
      [p[4], p[5]] = [q[4], q[5]];
      s.points.pop();
      s.closed = true;
    }
  }
  const real = out.filter((s) => s.points.length > 1);
  return real.length ? real : bad("it draws nothing");
}

function extent(subs: Subpath[]): number[] {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of subs) {
    const n = s.points.length;
    for (let i = 0; i < (s.closed ? n : n - 1); i++) {
      const [p, q] = [s.points[i], s.points[(i + 1) % n]];
      for (let k = 0; k <= 24; k++) {
        const [t, u] = [k / 24, 1 - k / 24];
        const at = (a: number, c: number, d: number, e: number) => u * u * u * a + 3 * u * u * t * c + 3 * u * t * t * d + t * t * t * e;
        const [x, y] = [at(p[0], p[2], q[4], q[0]), at(p[1], p[3], q[5], q[1])];
        b[0] = Math.min(b[0], x);
        b[1] = Math.min(b[1], y);
        b[2] = Math.max(b[2], x);
        b[3] = Math.max(b[3], y);
      }
    }
  }
  return b;
}

/** Scales the path to fit inside box, centred, keeping its proportions. */
export function fitPath(subs: Subpath[], box: number[]): Subpath[] {
  const b = extent(subs);
  const k = Math.min((box[2] - box[0]) / Math.max(b[2] - b[0], 1e-6), (box[3] - box[1]) / Math.max(b[3] - b[1], 1e-6));
  const o = [(box[0] + box[2]) / 2 - (k * (b[0] + b[2])) / 2, (box[1] + box[3]) / 2 - (k * (b[1] + b[3])) / 2];
  return subs.map((s) => ({ ...s, points: s.points.map((p) => p.map((v, i) => Math.round((v * k + o[i % 2]) * 100) / 100) as Knot) }));
}
