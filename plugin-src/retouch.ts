// mask (make, fade, invert, density, apply ...) and paint (strokes and areas: colour, erase, hide / reveal on the mask,
// remove an object). Every descriptor here was tried on Photoshop 28.1 first.

const LAYER_TARGET = { _ref: "layer", _enum: "ordinal", _value: "targetEnum" };
const channelRef = (v: string) => ({ _ref: "channel", _enum: "channel", _value: v });
const MASK_CHANNEL = channelRef("mask");
/** Painting and filling act on the selected channel: the mask, or the layer's own pixels. */
const selectChannel = (v: "mask" | "RGB") => ({ _obj: "select", _target: [channelRef(v)], makeVisible: false });
const makeMask = (hide: boolean) => ({ _obj: "make", new: { _class: "channel" }, at: MASK_CHANNEL, using: { _enum: "userMaskEnabled", _value: hide ? "hideAll" : "revealAll" } });

async function hasMask(layer: PsLayer): Promise<boolean> {
  const r = await play([{ _obj: "get", _target: [{ _ref: "property", _property: "hasUserMask" }, { _ref: "layer", _id: layer.id }] }], "mask");
  return r[0].hasUserMask === true;
}

/** Selects the layer and runs the steps on its mask, then goes back to its pixels: left on the mask, the user's next
 * brush stroke (or our next fill) would land there. */
async function onMask(doc: PsDocument, layer: PsLayer, steps: object[], what: string): Promise<void> {
  selectLayer(doc, layer);
  await play([selectChannel("mask"), ...steps, { _obj: "select", _target: [{ _ref: "layer", _id: layer.id }], makeVisible: false }, selectChannel("RGB")], what);
}

/** gray is ink, not light: 0 is white (shows the layer), 100 black (hides it). */
const grayStop = (gray: number, location: number) => ({ _obj: "colorStop", color: { _obj: "grayscale", gray }, type: { _enum: "colorStopType", _value: "userStop" }, location, midpoint: 50 });
const fullStop = (location: number) => ({ _obj: "transferSpec", opacity: pctDesc(100), location, midpoint: 50 });

commands.mask = async (a) => {
  const doc = findDoc(a.document_id);
  const layer = findLayer(doc, a.layer_id);
  if (layer.isBackgroundLayer) fail("BAD_ARGS", "The Background layer can't have a mask.", "Duplicate it (layer_ops duplicate) and mask the copy.");
  if (layer.allLocked) fail("BAD_ARGS", `Layer ${layer.id} is locked.`, "set_layer locked: false first.");
  if (a.op === "gradient" && !(a.from && a.to)) fail("BAD_ARGS", "mask gradient needs from and to [x,y]: fully visible at from, hidden at to.");
  if (a.op === "set" && a.density === undefined && a.feather === undefined && a.enabled === undefined) fail("BAD_ARGS", "mask set needs density, feather or enabled.");
  return modal("mask " + a.op, doc, async () => {
    selectLayer(doc, layer);
    const had = await hasMask(layer);
    if (!had && a.op !== "add" && a.op !== "gradient") fail("BAD_ARGS", `Layer ${layer.id} has no mask.`, "Make one: mask add or gradient, or select with mask_layer_id.");
    switch (a.op) {
      case "add":
        if (had) fail("EXISTS", `Layer ${layer.id} already has a mask.`, "Change it (paint hide / reveal, mask gradient / invert / set), or mask delete first.");
        await doc.selection.deselect();
        await play([makeMask(a.hide === true)], "mask");
        break;
      case "gradient": {
        await doc.selection.deselect(); // a selection would limit the gradient
        if (!had) await play([makeMask(false)], "mask");
        const at = (p: number[]) => ({ _obj: "paint", horizontal: pctDesc((p[0] / doc.width) * 100), vertical: pctDesc((p[1] / doc.height) * 100) });
        const g = { _obj: "gradientClassEvent", name: "Mask", gradientForm: { _enum: "gradientForm", _value: "customStops" }, interfaceIconFrameDimmed: 4096, colors: [grayStop(0, 0), grayStop(100, 4096)], transparency: [fullStop(0), fullStop(4096)] };
        await onMask(doc, layer, [{ _obj: "gradientClassEvent", from: at(a.from), to: at(a.to), type: { _enum: "gradientType", _value: a.radial === true ? "radial" : "linear" }, dither: true, useMask: true, gradient: g }], "mask");
        break;
      }
      case "invert":
        await onMask(doc, layer, [{ _obj: "invert" }], "mask");
        break;
      case "set": {
        const to: Record<string, unknown> = { _obj: "layer" };
        if (a.density !== undefined) to.userMaskDensity = pctDesc(a.density);
        if (a.feather !== undefined) to.userMaskFeather = a.feather; // a plain number: with a pixel unit it silently becomes 0
        if (a.enabled !== undefined) to.userMaskEnabled = a.enabled === true;
        await play([{ _obj: "set", _target: [LAYER_TARGET], to }], "mask");
        break;
      }
      case "apply":
        if (layer.kind !== "pixel") fail("BAD_ARGS", `Only a pixel layer's mask can be applied (layer ${layer.id} is ${layer.kind}).`, "Keep the mask, or layer_ops rasterize first.");
        await play([{ _obj: "delete", _target: [MASK_CHANNEL], apply: true }], "mask");
        return { layer: layerBrief(layer), applied: true };
      case "delete":
        await play([{ _obj: "delete", _target: [MASK_CHANNEL] }], "mask");
        return { layer: layerBrief(layer), mask_deleted: true };
      default:
        fail("BAD_ARGS", `Unknown op ${a.op}.`);
    }
    return { layer: layerBrief(layer), replaced: a.op === "gradient" && had ? true : undefined };
  });
};

/** A curve through the points, as a hand draws it: short straight pieces of [x, y]. */
function smoothLine(pts: number[][]): number[][] {
  if (pts.length < 3) return pts;
  const per = Math.max(2, Math.min(8, Math.floor(160 / pts.length)));
  const out: number[][] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b, c, d] = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)]];
    for (let k = 1; k <= per; k++) {
      const t = k / per;
      out.push([0, 1].map((n) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t * t * t)));
    }
  }
  return out;
}

/** A thick line from p to q with round ends, as a polygon. */
function capsule(p: number[], q: number[], r: number, rq = r): Array<{ x: number; y: number }> {
  const dir = Math.atan2(q[1] - p[1], q[0] - p[0]);
  const out: Array<{ x: number; y: number }> = [];
  const arc = (c: number[], from: number, r: number) => {
    for (let i = 0; i <= 12; i++) {
      const t = from + (Math.PI * i) / 12;
      out.push({ x: c[0] + r * Math.cos(t), y: c[1] + r * Math.sin(t) });
    }
  };
  arc(q, dir - Math.PI / 2, rq);
  arc(p, dir + Math.PI / 2, r);
  return out;
}

/** Selects what to paint: a brush stroke through points, or a rect / ellipse / polygon, or keeps the selection. */
async function selectArea(doc: PsDocument, a: Args): Promise<void> {
  const s = doc.selection;
  if (a.area === "selection") {
    if (!s.bounds) fail("BAD_ARGS", "area selection: nothing is selected.", "select something first, or pass another area.");
    if (a.feather) await s.feather(a.feather);
    return;
  }
  if (a.area === "stroke") {
    const feather = a.feather ?? a.size / (a.taper ? 25 : 5); // ink has a crisp edge
    // Feathering spreads outwards too: a thinner core keeps the stroke about `size` wide.
    const r = Math.max(0.5, a.size / 2 - feather / 2);
    let pts = smoothLine(a.points as number[][]);
    if (a.taper && pts.length < 12) pts = pts.slice(0, -1).flatMap((p, i) => [0, 1, 2, 3, 4, 5].map((k) => [p[0] + ((pts[i + 1][0] - p[0]) * k) / 6, p[1] + ((pts[i + 1][1] - p[1]) * k) / 6])).concat([pts[pts.length - 1]]);
    // Pen pressure: thin at both ends, full in the middle.
    const at = (i: number) => (a.taper && pts.length > 1 ? Math.max(0.4, r * Math.sin(Math.PI * (0.04 + (0.92 * i) / (pts.length - 1))) ** 0.7) : r);
    const M = ps.constants.SelectionType;
    for (let i = 0; i < Math.max(1, pts.length - 1); i++) await s.selectPolygon(capsule(pts[i], pts[i + 1] ?? pts[i], at(i), at(Math.min(i + 1, pts.length - 1))), i ? M.EXTEND : M.REPLACE, 0, true);
    if (feather >= 0.1) await s.feather(feather);
    return;
  }
  await selectShape(doc, { ...a, shape: a.area });
}

commands.paint = async (a) => {
  const doc = findDoc(a.document_id);
  const layer = findLayer(doc, a.layer_id);
  const onTheMask = a.op === "hide" || a.op === "reveal";
  if (layer.allLocked) fail("BAD_ARGS", `Layer ${layer.id} is locked.`, "set_layer locked: false first.");
  const copies = a.op === "clone" || a.op === "heal";
  if (copies && !a.from) fail("BAD_ARGS", `${a.op} needs from: the centre of the place to copy.`);
  if (a.op === "paint" && !a.color) fail("BAD_ARGS", "paint needs color.");
  if (a.area === "stroke" && !(a.points && a.points.length && a.size)) fail("BAD_ARGS", "area stroke needs points [[x,y], ...] and size (brush diameter in px).");
  if ((a.area === "rect" || a.area === "ellipse") && !a.bounds) fail("BAD_ARGS", `area ${a.area} needs bounds.`);
  if (a.area === "polygon" && !(a.points && a.points.length >= 3)) fail("BAD_ARGS", "area polygon needs at least 3 points.");
  if (layer.isBackgroundLayer && (onTheMask || a.op === "erase")) fail("BAD_ARGS", `The Background layer can't be transparent, so ${a.op} does nothing there.`, "Duplicate it (layer_ops duplicate) and use the copy.");
  if (!onTheMask && layer.kind !== "pixel") {
    if (layer.kind === "group") fail("BAD_ARGS", `Layer ${layer.id} is a group.`, "Use a pixel layer (layer_ops new_layer), or hide / reveal on its mask.");
    if (a.rasterize !== true) fail("BAD_ARGS", `Layer ${layer.id} is a ${layer.kind} layer; ${a.op} needs pixels.`, "Paint on a new layer above it (layer_ops new_layer), use hide / reveal (its mask), or pass rasterize: true.");
  }
  return modal("paint " + a.op, doc, async () => {
    selectLayer(doc, layer);
    if (!onTheMask && layer.kind !== "pixel") await rasterizeChecked(doc, layer);
    await selectArea(doc, a);
    const painted = doc.selection.bounds;
    if (!painted) fail("BAD_ARGS", "The area is outside the canvas.");
    const fill = (using: string, more: object = {}) => ({ _obj: "fill", using: { _enum: "fillContents", _value: using }, opacity: pctDesc(a.opacity ?? 100), mode: blendDesc(a.blend ?? "normal"), ...more });
    if (onTheMask) {
      if (!(await hasMask(layer))) {
        // Making a mask with a selection active would turn the selection into the mask.
        await doc.selection.deselect();
        await play([makeMask(false)], "paint");
        if (a.area === "selection") fail("BAD_ARGS", `Layer ${layer.id} has no mask yet.`, "Use select with mask_layer_id to make the selection its mask, or mask add first.");
        await selectArea(doc, a);
      }
      await onMask(doc, layer, [fill(a.op === "hide" ? "black" : "white")], "paint");
    } else if (a.op === "paint") {
      await play([selectChannel("RGB"), fill("color", { color: rgbDesc(a.color) })], "paint");
    } else if (copies) {
      await cloneArea(doc, layer, a);
    } else if (a.op === "erase") {
      await play([selectChannel("RGB"), { _obj: "delete" }], "paint");
    } else {
      await play([selectChannel("RGB"), fill("contentAware", { contentAwareColorAdaptationFill: true, contentAwareRotateFill: false, contentAwareScaleFill: false, contentAwareMirrorFill: false })], "paint");
    }
    await doc.selection.deselect();
    return { layer: layerBrief(layer), [a.op]: box(painted) };
  });
};
