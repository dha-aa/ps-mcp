// Work on a layer's own pixels that no Photoshop command offers a plugin: cloning, healing and liquify.

interface Raster {
  w: number;
  h: number;
  data: Uint8Array;
}

/** Pixels of a region, whatever part of it Photoshop returns (it trims to what has content), n channels. */
async function regionOf(get: Promise<{ imageData: PsImageData; sourceBounds: PsBounds }>, b: number[], n: number): Promise<Raster> {
  const { imageData: im, sourceBounds: sb } = await get;
  try {
    const src = await im.getData({ chunky: true });
    const w = b[2] - b[0];
    const h = b[3] - b[1];
    const data = new Uint8Array(w * h * n);
    const ox = Math.round(sb.left) - b[0];
    const oy = Math.round(sb.top) - b[1];
    for (let y = 0; y < im.height; y++) {
      if (y + oy < 0 || y + oy >= h) continue;
      for (let x = 0; x < im.width; x++) {
        if (x + ox < 0 || x + ox >= w) continue;
        for (let k = 0; k < n; k++) data[((y + oy) * w + x + ox) * n + k] = src[(y * im.width + x) * im.components + Math.min(k, im.components - 1)];
      }
    }
    return { w, h, data };
  } finally {
    im.dispose();
  }
}

interface LayerPixels {
  left: number;
  top: number;
  w: number;
  h: number;
  /** RGBA, not premultiplied. */
  data: Uint8Array;
  profile: string;
}

const MAX_PIXELS = 50e6;

async function readLayer(doc: PsDocument, layer: PsLayer): Promise<LayerPixels> {
  const b = layer.boundsNoEffects;
  if ((b.right - b.left) * (b.bottom - b.top) > MAX_PIXELS) fail("BAD_ARGS", "This layer is too large for that (over 50 megapixels).", "Crop it, or work on a copy at a smaller size.");
  const { imageData: im, sourceBounds: sb } = await ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, componentSize: 8, applyAlpha: false, colorSpace: "RGB" });
  try {
    const src = await im.getData({ chunky: true });
    const n = im.components;
    const data = new Uint8Array(im.width * im.height * 4);
    for (let i = 0; i < im.width * im.height; i++) {
      for (let c = 0; c < 3; c++) data[i * 4 + c] = src[i * n + Math.min(c, n - 1)];
      data[i * 4 + 3] = n === 4 ? src[i * n + 3] : 255;
    }
    return { left: Math.round(sb.left), top: Math.round(sb.top), w: im.width, h: im.height, data, profile: im.colorProfile || "sRGB IEC61966-2.1" };
  } finally {
    im.dispose();
  }
}

async function writeLayer(doc: PsDocument, layer: PsLayer, p: LayerPixels, replace: boolean): Promise<void> {
  let data = p.data;
  let components = 4;
  if (layer.isBackgroundLayer) {
    components = 3;
    data = new Uint8Array(p.w * p.h * 3);
    for (let i = 0; i < p.w * p.h; i++) for (let c = 0; c < 3; c++) data[i * 3 + c] = p.data[i * 4 + c];
  }
  const imageData = await ps.imaging.createImageDataFromBuffer(data, { width: p.w, height: p.h, components, chunky: true, colorSpace: "RGB", colorProfile: p.profile });
  try {
    await ps.imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData, replace, targetBounds: { left: p.left, top: p.top } });
  } finally {
    imageData.dispose();
  }
}

/** Fills the unknown values of a grid smoothly from the known ones (weight 0: unknown), coarse to fine. */
function spread(v: Float32Array, known: Float32Array, w: number, h: number): void {
  if (w <= 1 && h <= 1) return;
  const [W, H] = [Math.ceil(w / 2), Math.ceil(h / 2)];
  const V = new Float32Array(W * H);
  const K = new Float32Array(W * H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!known[i]) continue;
      const j = (y >> 1) * W + (x >> 1);
      V[j] += v[i];
      K[j]++;
    }
  }
  let holes = false;
  for (let j = 0; j < V.length; j++) {
    if (K[j]) (V[j] /= K[j]), (K[j] = 1);
    else holes = true;
  }
  if (holes) spread(V, K, W, H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (known[i]) continue;
      const [fx, fy] = [Math.max(0, Math.min(W - 1, x / 2 - 0.25)), Math.max(0, Math.min(H - 1, y / 2 - 0.25))];
      const [x0, y0] = [Math.floor(fx), Math.floor(fy)];
      const [x1, y1] = [Math.min(W - 1, x0 + 1), Math.min(H - 1, y0 + 1)];
      const [ax, ay] = [fx - x0, fy - y0];
      v[i] = (V[y0 * W + x0] * (1 - ax) + V[y0 * W + x1] * ax) * (1 - ay) + (V[y1 * W + x0] * (1 - ax) + V[y1 * W + x1] * ax) * ay;
    }
  }
}

/** How wide a band around an area of this size says what its light and texture are. */
function healRoom(sel: Uint8Array, w: number, h: number): number {
  let n = 0;
  for (let i = 0; i < w * h; i++) if (sel[i] > 0) n++;
  return Math.max(12, Math.min(60, Math.round(Math.sqrt(n) * 0.25)));
}

/** Copies from elsewhere in the layer into the selected area b. heal also takes on the light and colour around the area. */
function clonePixels(p: LayerPixels, sel: Uint8Array, b: number[], dx: number, dy: number, heal: boolean): { data: Uint8Array; missing: number } {
  const [w, h] = [b[2] - b[0], b[3] - b[1]];
  const out = new Uint8Array(w * h * 4);
  const at = (x: number, y: number) => {
    const [i, j] = [x - p.left, y - p.top];
    return i < 0 || j < 0 || i >= p.w || j >= p.h ? -1 : (j * p.w + i) * 4;
  };
  let missing = 0;
  let wanted = 0;
  const diff = [0, 1, 2].map(() => new Float32Array(w * h));
  const known = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const s = at(b[0] + x + dx, b[1] + y + dy);
      const d = at(b[0] + x, b[1] + y);
      const there = s >= 0 && p.data[s + 3] > 0;
      if (sel[i] > 0) {
        wanted++;
        if (!there) {
          missing++;
          continue;
        }
        for (let c = 0; c < 3; c++) out[i * 4 + c] = p.data[s + c];
        out[i * 4 + 3] = Math.round((sel[i] * p.data[s + 3]) / 255);
      } else if (heal && there && d >= 0 && p.data[d + 3] > 250) {
        known[i] = 1;
        for (let c = 0; c < 3; c++) diff[c][i] = p.data[d + c] - p.data[s + c];
      }
    }
  }
  if (heal && known.some((k) => k > 0)) {
    // In grass or skin one pixel at the edge says nothing about the light there: average over a band.
    const r = Math.max(3, Math.round(healRoom(sel, w, h) / 2));
    const weight = blur(known, w, h, r);
    let gain = 1;
    const src = [0, 1, 2].map((c) => Float32Array.from({ length: w * h }, (_, k) => {
      const s = at(b[0] + (k % w) + dx, b[1] + Math.floor(k / w) + dy);
      return s < 0 ? 0 : p.data[s + c];
    }));
    const flat = src.map((v) => blur(v, w, h, r));
    // How rough the surroundings are, against the same ring around the source.
    let [here, there] = [0, 0];
    for (let k = 0; k < w * h; k++) {
      if (!known[k]) continue;
      const t = src[1][k] - flat[1][k];
      there += t * t;
    }
    const own = Float32Array.from({ length: w * h }, (_, k) => (known[k] ? src[1][k] + diff[1][k] : 0));
    const ownFlat = blur(own, w, h, r);
    for (let k = 0; k < w * h; k++) if (known[k]) here += (own[k] - ownFlat[k] / weight[k]) ** 2;
    if (there > 0) gain = Math.max(0.5, Math.min(1.5, Math.sqrt(here / there)));
    for (let c = 0; c < 3; c++) {
      const sum = blur(diff[c].map((v, k) => v * known[k]), w, h, r);
      const even = sum.map((v, k) => (known[k] ? v / weight[k] : 0));
      spread(even, known.slice(), w, h);
      const soft = blur(even, w, h, Math.max(2, r >> 1));
      for (let k = 0; k < w * h; k++) {
        if (!out[k * 4 + 3]) continue;
        out[k * 4 + c] = Math.max(0, Math.min(255, Math.round(flat[c][k] + gain * (src[c][k] - flat[c][k]) + soft[k])));
      }
    }
  }
  return { data: out, missing: wanted ? missing / wanted : 1 };
}

function blur(v: Float32Array, w: number, h: number, r: number): Float32Array {
  const pass = (src: Float32Array, n: number, step: number, lines: number, jump: number) => {
    const out = new Float32Array(src.length);
    for (let l = 0; l < lines; l++) {
      for (let i = 0; i < n; i++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += src[l * jump + Math.max(0, Math.min(n - 1, i + k)) * step];
        out[l * jump + i * step] = sum / (2 * r + 1);
      }
    }
    return out;
  };
  return pass(pass(v, w, 1, h, w), h, w, w, 1);
}

/** paint clone / heal on the current selection. from: the centre of the area to copy. */
async function cloneArea(doc: PsDocument, layer: PsLayer, a: Args): Promise<void> {
  const s = doc.selection.bounds!;
  const pad = a.op === "heal" ? Math.max(12, Math.min(60, Math.round(Math.min(s.right - s.left, s.bottom - s.top) * 0.25))) : 0;
  const b = [Math.max(0, Math.floor(s.left) - pad), Math.max(0, Math.floor(s.top) - pad), Math.min(doc.width, Math.ceil(s.right) + pad), Math.min(doc.height, Math.ceil(s.bottom) + pad)];
  const dx = Math.round(a.from[0] - (s.left + s.right) / 2);
  const dy = Math.round(a.from[1] - (s.top + s.bottom) / 2);
  if (!dx && !dy) fail("BAD_ARGS", "from is the area itself.", "from is the centre of a clean place elsewhere on the layer.");
  const sel = await regionOf(ps.imaging.getSelection({ documentID: doc.id, sourceBounds: { left: b[0], top: b[1], right: b[2], bottom: b[3] } }), b, 1);
  await doc.selection.deselect();
  const p = await readLayer(doc, layer);
  const r = clonePixels(p, sel.data, b, dx, dy, a.op === "heal");
  if (r.missing > 0.2) fail("BAD_ARGS", `${Math.round(r.missing * 100)}% of the area around from [${a.from}] is empty or off the layer.`, "Choose a from further inside the picture.");
  if (a.opacity !== undefined) for (let i = 3; i < r.data.length; i += 4) r.data[i] = Math.round((r.data[i] * a.opacity) / 100);
  await writeLayer(doc, layer, { left: b[0], top: b[1], w: b[2] - b[0], h: b[3] - b[1], data: laidOver(p, r.data, b), profile: p.profile }, false);
}

/** New pixels on top of what the layer has there. putPixels with replace: false still overwrites the whole rectangle,
 * its see-through parts too (seen live: white corners round every healed spot), so the blend is done here. */
function laidOver(p: LayerPixels, top: Uint8Array, b: number[]): Uint8Array {
  const [w, h] = [b[2] - b[0], b[3] - b[1]];
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const [px, py] = [x + b[0] - p.left, y + b[1] - p.top];
      const under = px >= 0 && py >= 0 && px < p.w && py < p.h ? (py * p.w + px) * 4 : -1;
      const a = top[i + 3] / 255;
      const u = under < 0 ? 0 : (p.data[under + 3] / 255) * (1 - a);
      const all = a + u;
      if (all > 0) for (let c = 0; c < 3; c++) out[i + c] = Math.round((top[i + c] * a + (under < 0 ? 0 : p.data[under + c]) * u) / all);
      out[i + 3] = Math.round(all * 255);
    }
  }
  return out;
}

/** Moves pixels: each push drags the area around `at` to `to`, or grows / shrinks it in place. */
function warpPixels(p: LayerPixels, pushes: Array<{ at: number[]; size: number; to?: number[]; grow?: number }>): Uint8Array {
  const src = p.data;
  const out = new Uint8Array(src);
  // Only the pixels some push reaches.
  const reach = pushes.map((q) => [q.at[0], q.at[1], q.size / 2]);
  const x0 = Math.max(0, Math.floor(Math.min(...reach.map((r) => r[0] - r[2])) - p.left));
  const x1 = Math.min(p.w, Math.ceil(Math.max(...reach.map((r) => r[0] + r[2])) - p.left));
  const y0 = Math.max(0, Math.floor(Math.min(...reach.map((r) => r[1] - r[2])) - p.top));
  const y1 = Math.min(p.h, Math.ceil(Math.max(...reach.map((r) => r[1] + r[2])) - p.top));
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      let x = i + p.left;
      let y = j + p.top;
      let moved = false;
      for (let k = pushes.length - 1; k >= 0; k--) {
        const q = pushes[k];
        const r2 = (q.size / 2) ** 2;
        const [ex, ey] = [x - q.at[0], y - q.at[1]];
        const d2 = ex * ex + ey * ey;
        if (d2 >= r2) continue;
        moved = true;
        if (q.to) {
          const [mx, my] = [q.to[0] - q.at[0], q.to[1] - q.at[1]];
          const f = ((r2 - d2) / (r2 - d2 + mx * mx + my * my)) ** 2;
          x -= f * mx;
          y -= f * my;
        }
        if (q.grow) {
          const f = 1 - (q.grow / 100) * 0.6 * (1 - d2 / r2) ** 2;
          x = q.at[0] + (x - q.at[0]) * f;
          y = q.at[1] + (y - q.at[1]) * f;
        }
      }
      if (!moved) continue;
      const fx = Math.max(0, Math.min(p.w - 1, x - p.left));
      const fy = Math.max(0, Math.min(p.h - 1, y - p.top));
      const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
      const [ax, ay] = [fx - ix, fy - iy];
      const [jx, jy] = [Math.min(p.w - 1, ix + 1), Math.min(p.h - 1, iy + 1)];
      let [r, g, bl, al] = [0, 0, 0, 0];
      for (const [xx, yy, wt] of [[ix, iy, (1 - ax) * (1 - ay)], [jx, iy, ax * (1 - ay)], [ix, jy, (1 - ax) * ay], [jx, jy, ax * ay]]) {
        const s = (yy * p.w + xx) * 4;
        const o = (wt * src[s + 3]) / 255;
        r += src[s] * o;
        g += src[s + 1] * o;
        bl += src[s + 2] * o;
        al += o;
      }
      const t = (j * p.w + i) * 4;
      if (al > 0) {
        out[t] = Math.round(r / al);
        out[t + 1] = Math.round(g / al);
        out[t + 2] = Math.round(bl / al);
      }
      out[t + 3] = Math.round(al * 255);
    }
  }
  return out;
}

/** The same pixels on a larger area: Photoshop gives a layer trimmed to its content, and a push may go past that. */
function withRoom(p: LayerPixels, l: number, t: number, r: number, b: number): LayerPixels {
  const [left, top] = [Math.min(p.left, Math.floor(l)), Math.min(p.top, Math.floor(t))];
  const [w, h] = [Math.max(p.left + p.w, Math.ceil(r)) - left, Math.max(p.top + p.h, Math.ceil(b)) - top];
  if (w === p.w && h === p.h) return p;
  if (w * h > MAX_PIXELS) fail("BAD_ARGS", "A push reaches too far from the layer.", "Keep at and size near the layer.");
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < p.h; y++) data.set(p.data.subarray(y * p.w * 4, (y + 1) * p.w * 4), ((y + p.top - top) * w + p.left - left) * 4);
  return { ...p, left, top, w, h, data };
}

async function liquify(doc: PsDocument, layer: PsLayer, pushes: Array<{ at: number[]; size: number; to?: number[]; grow?: number }>): Promise<void> {
  pushes.forEach((q, i) => {
    if (!q.to && !q.grow) fail("BAD_ARGS", `push ${i + 1} needs to or grow.`);
    // Further than this and the picture folds over itself.
    if (q.to && Math.hypot(q.to[0] - q.at[0], q.to[1] - q.at[1]) > q.size * 0.4) fail("BAD_ARGS", `push ${i + 1} moves too far for its size.`, "Keep the move under 40% of size, or use several pushes.");
  });
  await doc.selection.deselect();
  let p = await readLayer(doc, layer);
  // The Background is the canvas: nothing goes past it.
  if (!layer.isBackgroundLayer) {
    const all = (f: (q: { at: number[]; size: number }) => number) => pushes.map(f);
    p = withRoom(p, Math.min(...all((q) => q.at[0] - q.size / 2)), Math.min(...all((q) => q.at[1] - q.size / 2)), Math.max(...all((q) => q.at[0] + q.size / 2)), Math.max(...all((q) => q.at[1] + q.size / 2)));
  }
  await writeLayer(doc, layer, { ...p, data: warpPixels(p, pushes) }, true);
}
