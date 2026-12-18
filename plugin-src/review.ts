// review_layers: what the server's review needs to know about every visible layer. Changes nothing (see dryRun).

commands.review_layers = async (a) => {
  const doc = findDoc(a.document_id);
  const out: Record<string, unknown>[] = [];
  const visit = async (ls: PsLayer[]): Promise<void> => {
    for (const l of ls) {
      if (!l.visible || l.opacity === 0 || l.isBackgroundLayer) continue;
      if (l.layers) {
        await visit(l.layers);
        continue;
      }
      const o: Record<string, unknown> = { id: l.id, name: l.name, kind: l.kind, bounds: box(l.boundsNoEffects) };
      if (Math.round(l.opacity) !== 100) o.opacity = round(l.opacity, 1);
      if (l.blendMode !== "normal") o.blend = l.blendMode;
      const got = (await play([{ _obj: "get", _target: [{ _ref: "layer", _id: l.id }, { _ref: "document", _id: doc.id }] }], "review"))[0] ?? {};
      if (got.hasUserMask || l.isClippingMask) o.masked = true;
      if (l.kind === "text") {
        const cs = l.textItem.characterStyle;
        const fx = got.layerEffects ?? {};
        const on = (k: string) => fx[k] && fx[k].enabled !== false;
        const text: Record<string, unknown> = { size: round(cs.size), font: cs.font, color: rgb01(cs.color && cs.color.rgb) };
        if (on("solidFill") || on("gradientFill")) text.recolored = true;
        if (!l.allLocked) {
          selectLayer(doc, l);
          const hidden = await hiddenText(doc, l);
          if (hidden) text.hidden = { text_height: hidden.text_height, box_height: hidden.box_height };
        }
        o.text = text;
      }
      out.push(o);
    }
  };
  await dryRun("review", doc, () => visit(doc.layers));
  await dryRun("review", doc, () => lookBehind(doc, out));
  return { width: doc.width, height: doc.height, layers: out };
};

/** Two checks numbers can't make: hides layers one at a time (put back after) and compares small pictures.
 * Adds `covered` (how much of a text is hidden behind what is above it, %) and `cut_edge` (a picture that ends in a
 * straight line inside the canvas: a cut-out that was cropped). */
async function lookBehind(doc: PsDocument, infos: Record<string, any>[]): Promise<void> {
  const all = flatLayers(doc.layers).filter((l) => !l.layers);
  const layers = infos.map((i) => all.find((l) => l.id === i.id)!);
  const W = 400;
  const shot = () => readPixels(doc, null, W, W);
  const hit = (p: number[], q: number[]) => Math.min(p[2], q[2]) > Math.max(p[0], q[0]) && Math.min(p[3], q[3]) > Math.max(p[1], q[1]);
  const size = (b: number[]) => (b[2] - b[0]) * (b[3] - b[1]);
  const canvas = doc.width * doc.height;
  const without = async (hide: PsLayer[]): Promise<Pixels> => {
    const was = hide.map((l) => l.visible);
    hide.forEach((l) => (l.visible = false));
    try {
      return await shot();
    } finally {
      hide.forEach((l, i) => (l.visible = was[i]));
    }
  };
  const diff = (p: Pixels, q: Pixels, i: number) => Math.abs(p.data[i * 3] - q.data[i * 3]) + Math.abs(p.data[i * 3 + 1] - q.data[i * 3 + 1]) + Math.abs(p.data[i * 3 + 2] - q.data[i * 3 + 2]);
  const now = await shot();
  let budget = 10;
  for (let i = 0; i < infos.length && budget > 0; i++) {
    const info = infos[i];
    const l = layers[i];
    if (l.isClippingMask) continue;
    if (info.text) {
      const over = layers.slice(0, i).filter((o, j) => !infos[j].text && ["pixel", "smartObject", "solidColor"].includes(o.kind) && (infos[j].opacity ?? 100) > 60 && (infos[j].blend ?? "normal") === "normal" && hit(infos[j].bounds, info.bounds) && size(infos[j].bounds) < canvas * 3);
      if (!over.length) continue;
      budget--;
      const gone = await without([l]);
      const bare = await without(over);
      const none = await without([...over, l]);
      let seen = 0;
      let full = 0;
      for (let p = 0; p < now.width * now.height; p++) {
        if (diff(bare, none, p) <= 60) continue;
        full++;
        if (diff(now, gone, p) > 40) seen++;
      }
      if (full > 12) info.covered = Math.round((1 - seen / full) * 100);
    } else if ((l.kind === "pixel" || l.kind === "smartObject") && size(info.bounds) < canvas * 0.95 && size(info.bounds) > canvas * 0.01) {
      budget--;
      const gone = await without([l]);
      const { width: w, height: h } = now;
      let box = [w, h, 0, 0];
      let count = 0;
      const on = new Uint8Array(w * h);
      for (let p = 0; p < w * h; p++) {
        const v = diff(now, gone, p);
        if (v <= 45) continue;
        on[p] = v > 110 ? 2 : 1;
        count++;
        const x = p % w;
        const y = (p / w) | 0;
        box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x + 1), Math.max(box[3], y + 1)];
      }
      const bw = box[2] - box[0];
      const bh = box[3] - box[1];
      if (count < 80 || count > bw * bh * 0.93) continue; // too small to tell, or a whole rectangular picture
      const run = (x0: number, y0: number, dx: number, dy: number, len: number) => {
        let best = 0;
        let cur = 0;
        for (let j = 0; j < len; j++) best = Math.max(best, (cur = on[(y0 + dy * j) * w + x0 + dx * j] === 2 ? cur + 1 : 0));
        return best;
      };
      const sides: string[] = [];
      if (box[0] > 2 && run(box[0], box[1], 0, 1, bh) > Math.max(8, bh * 0.14)) sides.push("left");
      if (box[2] < w - 2 && run(box[2] - 1, box[1], 0, 1, bh) > Math.max(8, bh * 0.14)) sides.push("right");
      if (box[1] > 2 && run(box[0], box[1], 1, 0, bw) > Math.max(8, bw * 0.14)) sides.push("top");
      if (box[3] < h - 2 && run(box[0], box[3] - 1, 1, 0, bw) > Math.max(8, bw * 0.14)) sides.push("bottom");
      if (sides.length) info.cut_edge = sides.join(" and ");
    }
  }
}
