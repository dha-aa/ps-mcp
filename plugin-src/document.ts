// Documents and images: get_document, create_document, open_image, place_image, batch_play, preview.

commands.get_document = async (a) => {
  const all = docs();
  if (!all.length && a.document_id === undefined) return { documents: [] };
  const d = findDoc(a.document_id);
  const parent = a.parent_id !== undefined ? findLayer(d, a.parent_id) : undefined;
  if (parent && !parent.layers) fail("BAD_ARGS", `Layer ${parent.id} is not a group.`);
  const out: Record<string, unknown> = { document: docInfo(d, a.depth ?? Infinity, parent, a.max_layers ?? Infinity) };
  if ((out.document as { layers_not_shown?: number }).layers_not_shown) {
    out.hint = "Not every layer is listed: pass parent_id to list one group, depth to show fewer levels, or a larger max_layers.";
  }
  if (all.length > 1 && (a.documents === true || all.length <= 3)) out.documents = all.map((x) => ({ id: x.id, title: x.title }));
  else if (all.length > 1) out.open_documents = all.length; // the list was sent every time: pass documents: true
  if (ps.app.activeDocument && ps.app.activeDocument.id !== d.id) out.active_id = ps.app.activeDocument.id;
  return out;
};

commands.create_document = async (a) => {
  const d = await modal("create_document", null, () =>
    ps.app.createDocument({ width: a.width, height: a.height, resolution: a.resolution, name: a.name, mode: "RGBColorMode", fill: a.fill }),
  );
  if (!d) fail("PS_ERROR", "Photoshop did not create the document.");
  return { document: docBrief(d) };
};

commands.open_image = async (a) => {
  // Photoshop doesn't open an open file twice: it brings back that document with its edits, and layers meant for a
  // fresh copy would pile up on the old ones.
  const open = docs().find((x) => x.path === a.path);
  if (open && !open.saved && a.reuse !== true) {
    fail("EXISTS", `This file is already open with unsaved edits (document_id ${open.id}, ${open.layers.length} layers).`, `Pass reuse: true to go on in that document, or for a fresh copy close it first: canvas op close, document_id ${open.id}, discard: true (its edits are lost).`);
  }
  const entry = await fileEntry(a.path);
  const d = await modal("open_image", null, () => ps.app.open(entry));
  // Photoshop returns nothing for a file it can't read (seen live with a JPEG macOS opens fine).
  if (!d || typeof d.id !== "number") fail("PS_ERROR", `Photoshop could not open ${a.path}.`, UNREADABLE_HINT);
  return open ? { document: docBrief(d), already_open: true } : { document: docBrief(d) };
};

const UNREADABLE_HINT = "Photoshop can't read this file. Re-save it as PNG or a standard JPEG (macOS: sips -s format png <file> --out <new>.png) and use the copy.";

/** Every layer id in the document, nested ones included. */
function layerIds(doc: PsDocument): Set<number> {
  const ids = new Set<number>();
  const walk = (ls: PsLayer[]) => ls.forEach((l) => (ids.add(l.id), l.layers && walk(l.layers)));
  walk(doc.layers);
  return ids;
}

commands.place_image = async (a) => {
  const doc = findDoc(a.document_id);
  const entry = await fileEntry(a.path);
  const above = a.above !== undefined ? findLayer(doc, a.above) : null;
  return modal("place_image", doc, async () => {
    activate(doc);
    if (above) doc.activeLayers = [above];
    const before = layerIds(doc);
    const token = uxp.storage.localFileSystem.createSessionToken(entry);
    await play(
      [
        {
          _obj: "placeEvent",
          null: { _path: token, _kind: "local" },
          freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" },
          offset: { _obj: "offset", horizontal: { _unit: "pixelsUnit", _value: 0 }, vertical: { _unit: "pixelsUnit", _value: 0 } },
        },
      ],
      "place_image",
    );
    // The placed layer is the new one, never just "the selected layer": a file Photoshop can't read places nothing,
    // and the selected layer would then be moved and scaled as if it were the image (seen live).
    const layer = doc.activeLayers.find((l) => !before.has(l.id)) ?? Array.from(layerIds(doc)).filter((id) => !before.has(id)).map((id) => findLayer(doc, id))[0];
    if (!layer) fail("PS_ERROR", `Photoshop did not place ${a.path}: no new layer appeared.`, UNREADABLE_HINT);

    // Size: Photoshop may already have scaled it (preferences, ppi), so compute from what is there now.
    const cur = await placedBox(doc, layer);
    const sw = a.source_width ?? cur.w;
    const sh = a.source_height ?? cur.h;
    let w = sw;
    let h = sh;
    if (a.fit === "stretch") {
      w = doc.width;
      h = doc.height;
    } else if (a.fit === "contain" || a.fit === "cover") {
      const k = (a.fit === "contain" ? Math.min : Math.max)(doc.width / sw, doc.height / sh);
      w = sw * k;
      h = sh * k;
    }
    if (cur.w > 0 && cur.h > 0 && (Math.abs(w - cur.w) > 0.5 || Math.abs(h - cur.h) > 0.5)) {
      // No anchor: Photoshop rejected the forms tried; the translate below centres the layer exactly anyway.
      await layer.scale((w / cur.w) * 100, (h / cur.h) * 100);
    }
    const now = await placedBox(doc, layer);
    const cx = a.x ?? doc.width / 2;
    const cy = a.y ?? doc.height / 2;
    const dx = cx - (now.l + now.w / 2);
    const dy = cy - (now.t + now.h / 2);
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) await layer.translate(dx, dy);

    if (a.name !== undefined) layer.name = a.name;
    if (a.opacity !== undefined) layer.opacity = a.opacity;
    if (a.locked === true) layer.allLocked = true;
    const out = await placedBox(doc, layer);
    return {
      layer: { id: layer.id, name: layer.name },
      box: [round(out.l), round(out.t), round(out.l + out.w), round(out.t + out.h)],
      scale: round((out.w / sw) * 100),
    };
  });
};

/** Replaces every "_path" (checked by the server) with the session token Photoshop needs; a file that doesn't exist yet
 * (a save target) gets a new entry. */
async function tokenizePaths(v: unknown): Promise<unknown> {
  if (Array.isArray(v)) return Promise.all(v.map(tokenizePaths));
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === "_path" && typeof x === "string") {
      let entry: unknown;
      try {
        entry = await uxp.storage.localFileSystem.getEntryWithUrl("file:" + x);
      } catch {
        try {
          entry = await uxp.storage.localFileSystem.createEntryWithUrl("file:" + x, { overwrite: false });
        } catch (e) {
          fail("NOT_FOUND", `Photoshop can't use ${x}: ${toErr(e).message}`, "The folder must exist.");
        }
      }
      out[k] = uxp.storage.localFileSystem.createSessionToken(entry);
    } else out[k] = await tokenizePaths(x);
  }
  return out;
}

commands.batch_play = async (a) => {
  const doc = a.document_id !== undefined ? findDoc(a.document_id) : ps.app.activeDocument;
  return modal("batch_play", doc, async () => {
    if (doc) activate(doc);
    const r = await play((await tokenizePaths(a.descriptors)) as object[], "batch_play");
    // Photoshop echoes each descriptor back; keep only what is new: "get" results and ids of layers made.
    const out: Record<string, unknown> = { ran: r.length };
    const gets: unknown[] = [];
    const ids: number[] = [];
    r.forEach((x, i) => {
      if (a.descriptors[i] && a.descriptors[i]._obj === "get") gets.push(x);
      // "make" gives a number; ignore the arrays "select" echoes back.
      if (x && typeof x.layerID === "number" && a.descriptors[i] && a.descriptors[i]._obj !== "select") ids.push(x.layerID);
    });
    if (gets.length) out.results = gets;
    if (ids.length) out.layer_ids = ids;
    return out;
  });
};

/** Averages 8-bit chunky pixels down to w x h. */
function shrinkPixels(src: Uint8Array, sw: number, sh: number, n: number, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h * n);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * sh) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * sh) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * sw) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * sw) / w));
      for (let c = 0; c < n; c++) {
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += src[(yy * sw + xx) * n + c];
        out[(y * w + x) * n + c] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return out;
}

interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

/** The composite (or a region of it) as RGB, fitted into cw x ch, never enlarged. */
async function readPixels(doc: PsDocument, region: number[] | null, cw: number, ch: number): Promise<Pixels> {
  const b = region ?? [0, 0, doc.width, doc.height];
  const w = b[2] - b[0];
  const h = b[3] - b[1];
  const k = Math.min(1, cw / w, ch / h);
  const opts: Record<string, unknown> = { documentID: doc.id, componentSize: 8, applyAlpha: true, colorSpace: "RGB" };
  // See commands.preview: sourceBounds and targetSize can't be combined.
  if (region) opts.sourceBounds = { left: b[0], top: b[1], right: b[2], bottom: b[3] };
  else if (k < 1) opts.targetSize = { width: Math.max(1, Math.round(w * k)) };
  const { imageData: im } = await ps.imaging.getPixels(opts);
  try {
    const n = im.components;
    let data = await im.getData({ chunky: true });
    let { width, height } = im;
    if (region && k < 1) {
      width = Math.max(1, Math.round(im.width * k));
      height = Math.max(1, Math.round(im.height * k));
      data = shrinkPixels(data, im.width, im.height, n, width, height);
    }
    if (n === 3) return { data, width, height };
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = data[i * n + Math.min(c, n - 1)];
    return { data: rgb, width, height };
  } finally {
    im.dispose();
  }
}

const TILE_GAP = 8;

/** Several views in one image, left to right then top to bottom: one image costs less than several. */
commands.preview_tiles = async (a) => {
  const doc = findDoc(a.document_id);
  const comps = Array.from(doc.layerComps);
  let views: Array<{ label: string; region: number[] | null; comp: PsLayerComp | null }>;
  const made = a.variations !== undefined ? findLayer(doc, a.variations) : null;
  if (made) {
    const b = made.bounds;
    const pad = Math.round(Math.max(b.right - b.left, b.bottom - b.top) * 0.2);
    const region = [Math.max(0, b.left - pad), Math.max(0, b.top - pad), Math.min(doc.width, b.right + pad), Math.min(doc.height, b.bottom + pad)].map(Math.round);
    views = [1, 2, 3].map((n) => ({ label: String(n), region, comp: null }));
  } else if (a.comps) {
    if (!comps.length) fail("NOT_FOUND", "The document has no layer comps.", "comps save makes one.");
    views = comps.slice(0, 9).map((comp) => ({ label: comp.name, region: null, comp }));
  } else {
    views = (a.regions as number[][]).map((z) => {
      const r = [Math.max(0, z[0]), Math.max(0, z[1]), Math.min(doc.width, z[2]), Math.min(doc.height, z[3])].map(Math.round);
      if (r[2] <= r[0] || r[3] <= r[1]) fail("BAD_ARGS", `Region [${z}] shows nothing: the canvas is ${doc.width}x${doc.height}.`);
      return { label: `[${r}]`, region: r, comp: null };
    });
  }
  const size = (v: { region: number[] | null }) => (v.region ? [v.region[2] - v.region[0], v.region[3] - v.region[1]] : [doc.width, doc.height]);
  const mw = Math.max(...views.map((v) => size(v)[0]));
  const mh = Math.max(...views.map((v) => size(v)[1]));
  // The grid that shows the views largest inside max_edge x max_edge.
  const fit = (c: number) => {
    const rows = Math.ceil(views.length / c);
    return Math.min(1, (a.max_edge - TILE_GAP * (c - 1)) / (c * mw), (a.max_edge - TILE_GAP * (rows - 1)) / (rows * mh));
  };
  let cols = 1;
  for (let c = 2; c <= views.length; c++) if (fit(c) > fit(cols) + 1e-9) cols = c;
  const k = fit(cols);
  const cw = Math.max(1, Math.floor(mw * k));
  const ch = Math.max(1, Math.floor(mh * k));

  const tiles: Pixels[] = [];
  const read = async () => {
    for (const v of views) {
      if (v.comp) await v.comp.apply();
      if (made) await pickVariation(doc, made, Number(v.label));
      tiles.push(await readPixels(doc, v.region, cw, ch));
    }
  };
  // Comps and variations are shown one after another, then everything is put back.
  if (a.comps || made) await dryRun("preview", doc, read);
  else await modal("preview", null, read);

  const width = cols * cw + TILE_GAP * (cols - 1);
  const rows = Math.ceil(tiles.length / cols);
  const height = rows * ch + TILE_GAP * (rows - 1);
  const sheet = new Uint8Array(width * height * 3).fill(128);
  tiles.forEach((t, i) => {
    const x0 = (i % cols) * (cw + TILE_GAP);
    const y0 = Math.floor(i / cols) * (ch + TILE_GAP);
    const tw = Math.min(t.width, cw);
    for (let y = 0; y < Math.min(t.height, ch); y++) sheet.set(t.data.subarray(y * t.width * 3, (y * t.width + tw) * 3), ((y0 + y) * width + x0) * 3);
  });
  return modal("preview", null, async () => {
    const image = await ps.imaging.createImageDataFromBuffer(sheet, { width, height, components: 3, chunky: true, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1" });
    try {
      const data = await ps.imaging.encodeImageData({ imageData: image, base64: true });
      return { width, height, columns: cols, views: views.map((v) => v.label), data, ...(a.comps && comps.length > 9 ? { not_shown: comps.length - 9 } : {}) };
    } finally {
      image.dispose();
    }
  });
};

commands.preview = async (a) => {
  const doc = findDoc(a.document_id);
  const layer = a.layer_id !== undefined ? findLayer(doc, a.layer_id) : null;
  const full = layer ? layer.bounds : { left: 0, top: 0, right: doc.width, bottom: doc.height };
  // bounds: only that region, clipped to what there is, so small detail is readable without a large image.
  const z = a.bounds as number[] | undefined;
  const b = z ? { left: Math.max(full.left, z[0]), top: Math.max(full.top, z[1]), right: Math.min(full.right, z[2]), bottom: Math.min(full.bottom, z[3]) } : full;
  if (z && (b.right <= b.left || b.bottom <= b.top)) fail("BAD_ARGS", `bounds [${z}] show nothing: the ${layer ? "layer" : "canvas"} is [${box(full)}].`);
  const w = b.right - b.left;
  const h = b.bottom - b.top;
  if (w <= 0 || h <= 0) fail("BAD_ARGS", `Layer ${a.layer_id} has no pixels to show.`);
  const k = Math.min(1, a.max_edge / Math.max(w, h));
  const opts: Record<string, unknown> = { documentID: doc.id, componentSize: 8, applyAlpha: true, colorSpace: "RGB" };
  if (layer) opts.layerID = layer.id;
  if (z) opts.sourceBounds = { left: Math.round(b.left), top: Math.round(b.top), right: Math.round(b.right), bottom: Math.round(b.bottom) };
  // Never sourceBounds with targetSize: Photoshop then returns another region (seen live, 28.1). Shrunk below instead.
  if (k < 1 && !z) opts.targetSize = w >= h ? { width: Math.max(1, Math.round(w * k)) } : { height: Math.max(1, Math.round(h * k)) };
  return modal("preview", null, async () => {
    const px = await ps.imaging.getPixels(opts);
    let image = px.imageData;
    try {
      if (z && k < 1) {
        const { width: sw, height: sh, components } = px.imageData;
        const width = Math.max(1, Math.round(sw * k));
        const height = Math.max(1, Math.round(sh * k));
        const small = shrinkPixels(await px.imageData.getData({ chunky: true }), sw, sh, components, width, height);
        image = await ps.imaging.createImageDataFromBuffer(small, { width, height, components, chunky: true, colorSpace: "RGB", colorProfile: "sRGB IEC61966-2.1" });
      }
      const data = await ps.imaging.encodeImageData({ imageData: image, base64: true });
      const out: Record<string, unknown> = { width: image.width, height: image.height, data };
      if (k < 1) out.scale = round(k * 100);
      // Not px.sourceBounds: with targetSize Photoshop gives it in scaled pixels.
      if (layer || z) out.bounds = box(b);
      return out;
    } finally {
      if (image !== px.imageData) image.dispose();
      px.imageData.dispose();
    }
  });
};
