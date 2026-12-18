// cutout: an object or the subject of a photo as its own layer, cut at the photo's full size. Select Subject took the
// whole picture on shrunk, flipped or partly off-canvas layers (seen live), so a file is cut in a document of its own
// and arrives here as a smart object: scale and rotate it after.

/** The object inside a box (the Object Selection tool; undocumented, found live on 28.1). Fails when Photoshop just
 * selects the box, which is what it does when it finds nothing. */
async function selectObject(doc: PsDocument, b: number[]): Promise<void> {
  const [left, top, right, bottom] = b.map(pxDesc);
  await play([{ _obj: "set", _target: [{ _ref: "channel", _property: "selection" }], to: { _obj: "rectangle", top, left, bottom, right }, deepSelect: true }], "select object");
  const s = doc.selection.bounds;
  if (!s) fail("NOT_FOUND", "Photoshop found no object in that box.", "Draw the box a little larger than the object, or use select shape polygon.");
  const same = [s.left - b[0], s.top - b[1], s.right - b[2], s.bottom - b[3]].every((d) => Math.abs(d) <= 1);
  if (same && doc.selection.solid) fail("NOT_FOUND", "Photoshop found no object in that box: it selected the box itself.", "Draw the box a little larger than the object, or use select shape polygon.");
}

interface Raster {
  w: number;
  h: number;
  data: Uint8Array;
}

/** Takes the background's colour out of the edge. rgb: the photo, sel: the selection 0-255, both w x h. Where the
 * background near the edge is plain, each edge pixel is split into background and subject, which keeps single hairs
 * and drops the pale rim; on a busy background (grass) the selection's own edge is kept. Returns RGBA. */
function matte(rgb: Uint8Array, sel: Uint8Array, w: number, h: number): { data: Uint8Array; plain: number } {
  const r = Math.max(5, Math.min(60, Math.round(Math.max(w, h) * 0.016)));
  const s = Math.max(1, Math.round(r / 5)); // the local colours are worked out on cells of s x s px
  const cw = Math.ceil(w / s);
  const ch = Math.ceil(h / s);
  const n = cw * ch;
  const mean = new Float32Array(n);
  const cnt = new Float32Array(n);
  const sum = new Float32Array(n * 3);
  const sq = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const cy = ((y / s) | 0) * cw;
    for (let x = 0; x < w; x++) {
      const c = cy + ((x / s) | 0);
      const i = y * w + x;
      const p = rgb[i * 3];
      const q = rgb[i * 3 + 1];
      const t = rgb[i * 3 + 2];
      mean[c] += sel[i];
      cnt[c]++;
      sum[c * 3] += p;
      sum[c * 3 + 1] += q;
      sum[c * 3 + 2] += t;
      const l = (p + q + t) / 3;
      sq[c] += l * l;
    }
  }
  for (let c = 0; c < n; c++) mean[c] /= cnt[c] * 255;
  // deep inside / outside: everything within the edge band's width agrees
  const reach = Math.ceil(r / s);
  const ext = (a: Float32Array, pick: (p: number, q: number) => number): Float32Array => {
    let src = a;
    for (const dx of [1, cw]) {
      const out = new Float32Array(n);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          let v = src[y * cw + x];
          const at = dx === 1 ? x : y;
          const end = dx === 1 ? cw : ch;
          for (let k = -reach; k <= reach; k++) if (at + k >= 0 && at + k < end) v = pick(v, src[y * cw + x + k * dx]);
          out[y * cw + x] = v;
        }
      }
      src = out;
    }
    return src;
  };
  const lo = ext(mean, Math.min);
  const hi = ext(mean, Math.max);
  const local = (inside: boolean) => {
    const a = new Float32Array(n * 5); // r, g, b, l^2, count
    for (let c = 0; c < n; c++) {
      if (inside ? lo[c] < 0.985 : mean[c] > 0.01) continue;
      for (let k = 0; k < 3; k++) a[c * 5 + k] = sum[c * 3 + k];
      a[c * 5 + 3] = sq[c];
      a[c * 5 + 4] = cnt[c];
    }
    const R = reach * 3;
    let src = a;
    for (const step of [1, cw, 1, cw]) {
      const out = new Float32Array(n * 5);
      const len = step === 1 ? cw : ch;
      const lines = step === 1 ? ch : cw;
      for (let line = 0; line < lines; line++) {
        const start = step === 1 ? line * cw : line;
        for (let k = 0; k < 5; k++) {
          let acc = 0;
          for (let j = 0; j < Math.min(len, R); j++) acc += src[(start + j * step) * 5 + k];
          for (let j = 0; j < len; j++) {
            if (j + R < len) acc += src[(start + (j + R) * step) * 5 + k];
            if (j - R - 1 >= 0) acc -= src[(start + (j - R - 1) * step) * 5 + k];
            out[(start + j * step) * 5 + k] = acc;
          }
        }
      }
      src = out;
    }
    return src;
  };
  const F = local(true);
  const B = local(false);
  // How much of the subject is in each edge pixel: 0 the background's colour, 1 the subject's; NONE: leave it alone.
  const NONE = 9;
  const raws = new Float32Array(w * h).fill(NONE);
  const out = new Uint8Array(w * h * 4);
  let band = 0;
  let plain = 0;
  for (let y = 0; y < h; y++) {
    const cy = ((y / s) | 0) * cw;
    for (let x = 0; x < w; x++) {
      const c = cy + ((x / s) | 0);
      if (lo[c] >= 0.985 || hi[c] <= 0.01) continue;
      band++;
      const fn = F[c * 5 + 4];
      const bn = B[c * 5 + 4];
      if (fn <= 0.5 || bn <= 0.5) continue;
      const [b0, b1, b2] = [B[c * 5] / bn, B[c * 5 + 1] / bn, B[c * 5 + 2] / bn];
      const bl = (b0 + b1 + b2) / 3;
      const dev = Math.sqrt(Math.max(0, B[c * 5 + 3] / bn - bl * bl));
      const [d0, d1, d2] = [F[c * 5] / fn - b0, F[c * 5 + 1] / fn - b1, F[c * 5 + 2] / fn - b2];
      const dd = d0 * d0 + d1 * d1 + d2 * d2;
      if (dev >= 18 || dd <= 55 * 55) continue;
      plain++;
      // a 3 x 3 mean, so film grain doesn't become holes
      let m0 = 0;
      let m1 = 0;
      let m2 = 0;
      let mn = 0;
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          const j = (v * w + u) * 3;
          m0 += rgb[j];
          m1 += rgb[j + 1];
          m2 += rgb[j + 2];
          mn++;
        }
      }
      raws[y * w + x] = ((m0 / mn - b0) * d0 + (m1 / mn - b1) * d1 + (m2 / mn - b2) * d2) / dd;
    }
  }
  // Half-background pixels along an edge or a hair are thin. A solid patch of them is the subject itself in a colour
  // near the background's (an ear lobe on a grey wall, seen live), and so is anything beyond the background's colour
  // (white lettering): those keep the selection.
  const spread = (a: Uint8Array, by: number, want: number): Uint8Array => {
    let src = a;
    for (const dx of [1, 0]) {
      const to = new Uint8Array(w * h);
      const [lines, len, step, next] = dx ? [h, w, 1, w] : [w, h, w, 1];
      for (let line = 0; line < lines; line++) {
        let last = -1e9;
        const at = line * next;
        for (let k = 0; k < len + by; k++) {
          if (k < len && src[at + k * step] === want) last = k;
          if (k >= by) to[at + (k - by) * step] = k - last <= 2 * by ? want : 1 - want;
        }
      }
      src = to;
    }
    return src;
  };
  const size = Math.max(2, Math.round(Math.max(w, h) * 0.003));
  const half = new Uint8Array(w * h);
  const beyond = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (raws[i] === NONE || sel[i] < 250) continue;
    if (raws[i] > 0.2 && raws[i] < 0.75) half[i] = 1;
    if (raws[i] < -0.13) beyond[i] = 1;
  }
  // ... unless it joins the outside: glare on the wall along the subject's edge.
  const outside = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let tail = 0;
  const visit = (i: number) => {
    if (outside[i] || (sel[i] >= 128 && raws[i] >= 0.2)) return; // NONE is above 0.2 too
    outside[i] = 1;
    queue[tail++] = i;
  };
  for (let i = 0; i < w * h; i++) if (sel[i] < 128) visit(i);
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }
  for (let i = 0; i < w * h; i++) if (outside[i]) beyond[i] = 0;
  const solid = spread(spread(half, size, 0), size + 1, 1);
  const bright = spread(beyond, 1, 1);
  for (let i = 0; i < w * h; i++) {
    const c = (((i / w) | 0) / s | 0) * cw + (((i % w) / s) | 0);
    let p = rgb[i * 3];
    let q = rgb[i * 3 + 1];
    let t = rgb[i * 3 + 2];
    let a = sel[i] / 255;
    if (raws[i] !== NONE && !(sel[i] >= 250 && ((solid[i] && raws[i] > 0.12) || (bright[i] && !outside[i])))) {
      const own = Math.max(0, Math.min(1, (raws[i] - 0.12) / 0.62));
      // hairs outside the selection count only close to it; well inside, the selection is trusted more
      const near = Math.max(0, Math.min(1, (mean[c] - 0.02) / 0.1));
      const deep = Math.max(0, Math.min(1, (lo[c] - 0.55) / 0.4));
      a = Math.max(own * near, a * deep);
      if (a > 0.02 && own < 1) {
        const e = Math.max(a, 0.25);
        const bn = B[c * 5 + 4];
        const clean = (v: number, k: number) => Math.max(0, Math.min(255, (v - ((1 - e) * B[c * 5 + k]) / bn) / e));
        p = clean(p, 0);
        q = clean(q, 1);
        t = clean(t, 2);
      }
    }
    out[i * 4] = p;
    out[i * 4 + 1] = q;
    out[i * 4 + 2] = t;
    out[i * 4 + 3] = Math.round(a * 255);
  }
  return { data: out, plain: band ? plain / band : 0 };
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

/** Cuts the subject (or the object in `at`) out of a layer, as a new pixel layer above it. */
async function cutLayer(doc: PsDocument, layer: PsLayer, at: number[] | undefined, name: string): Promise<{ layer: PsLayer; plain: number }> {
  selectLayer(doc, layer);
  await doc.selection.deselect();
  if (at) await selectObject(doc, at);
  else await play([{ _obj: "autoCutout", sampleAllLayers: false }], "select subject");
  const s = doc.selection.bounds;
  if (!s) fail("NOT_FOUND", "Photoshop found no subject in this picture.", "Pass box: [left, top, right, bottom] around the object.");
  const all = layer.boundsNoEffects;
  if (doc.selection.solid && (s.right - s.left) * (s.bottom - s.top) > 0.9 * (all.right - all.left) * (all.bottom - all.top)) {
    fail("NOT_FOUND", "Photoshop took the whole picture as the subject.", "Pass box: [left, top, right, bottom] around the object.");
  }
  const pad = Math.round(Math.max(doc.width, doc.height) * 0.02) + 4;
  const b = [Math.max(0, Math.floor(s.left) - pad), Math.max(0, Math.floor(s.top) - pad), Math.min(doc.width, Math.ceil(s.right) + pad), Math.min(doc.height, Math.ceil(s.bottom) + pad)];
  if ((b[2] - b[0]) * (b[3] - b[1]) > 60e6) fail("BAD_ARGS", "The picture is too large to cut out (over 60 megapixels).", "Resize a copy first, or use select with mask_layer_id.");
  const sourceBounds = { left: b[0], top: b[1], right: b[2], bottom: b[3] };
  const sel = await regionOf(ps.imaging.getSelection({ documentID: doc.id, sourceBounds }), b, 1);
  const rgb = await regionOf(ps.imaging.getPixels({ documentID: doc.id, layerID: layer.id, componentSize: 8, applyAlpha: true, colorSpace: "RGB", sourceBounds }), b, 3);
  const cut = matte(rgb.data, sel.data, rgb.w, rgb.h);
  await doc.selection.deselect();
  const out = await doc.createPixelLayer({ name });
  await out.move(layer, ps.constants.ElementPlacement.PLACEBEFORE);
  const imageData = await ps.imaging.createImageDataFromBuffer(cut.data, { width: rgb.w, height: rgb.h, components: 4, chunky: true, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1" });
  try {
    await ps.imaging.putPixels({ documentID: doc.id, layerID: out.id, imageData, targetBounds: { left: b[0], top: b[1] } });
  } finally {
    imageData.dispose();
  }
  return { layer: out, plain: cut.plain };
}

commands.cutout = async (a) => {
  const doc = findDoc(a.document_id);
  const source = a.layer_id !== undefined ? findLayer(doc, a.layer_id) : null;
  if (source && source.kind !== "pixel" && source.kind !== "smartObject") fail("BAD_ARGS", `Layer ${source.id} is a ${source.kind} layer, not a picture.`);
  const above = a.above !== undefined ? findLayer(doc, a.above) : null;
  const entry = source ? null : await fileEntry(a.path);
  const boxIn = (w: number, h: number): number[] | undefined => {
    if (!a.box) return undefined;
    const b = (a.box as number[]).every((v) => v <= 1) ? [a.box[0] * w, a.box[1] * h, a.box[2] * w, a.box[3] * h] : (a.box as number[]);
    const c = [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(w, b[2]), Math.min(h, b[3])].map(Math.round);
    if (c[2] - c[0] < 4 || c[3] - c[1] < 4) fail("BAD_ARGS", `box [${a.box}] is outside the picture (${w}x${h} px).`);
    return c;
  };
  const name = a.name ?? "Cutout";
  const done = (l: PsLayer, plain: number) => ({ layer: layerBrief(l), edge: plain > 0.5 ? "background colour removed" : "as selected (busy background)" });
  if (source) {
    return modal("cutout", doc, async () => {
      const cut = await cutLayer(doc, source, boxIn(doc.width, doc.height), name);
      if (above) await cut.layer.move(above, ps.constants.ElementPlacement.PLACEBEFORE);
      return done(cut.layer, cut.plain);
    });
  }
  // The server passes a private copy of the file, so this never opens (or closes) a document the user has open.
  let plain = 0;
  const made = await modal("cutout", null, async () => {
    const temp = await ps.app.open(entry);
    if (!temp || typeof temp.id !== "number") fail("PS_ERROR", `Photoshop could not open ${a.path}.`, UNREADABLE_HINT);
    try {
      if (temp.layers.length > 1) await temp.flatten();
      const cut = await cutLayer(temp, temp.layers[0], boxIn(temp.width, temp.height), name);
      plain = cut.plain;
      selectLayer(temp, cut.layer);
      await play([{ _obj: "newPlacedLayer" }], "cutout");
      return (await temp.activeLayers[0].duplicate(doc)).id;
    } finally {
      await temp.close(ps.constants.SaveOptions.DONOTSAVECHANGES);
    }
  });
  return modal("cutout", doc, async () => {
    const l = findLayer(doc, made);
    selectLayer(doc, l);
    l.name = name;
    const b = l.bounds;
    const k = a.height !== undefined ? a.height / (b.bottom - b.top) : a.width !== undefined ? a.width / (b.right - b.left) : 1;
    if (Math.abs(k - 1) > 1e-4) await l.scale(k * 100, k * 100);
    await centreAt(l, a.x ?? doc.width / 2, a.y ?? doc.height / 2);
    if (above) await l.move(above, ps.constants.ElementPlacement.PLACEBEFORE);
    return done(l, plain);
  });
};
