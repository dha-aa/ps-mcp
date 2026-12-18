// select: make or change the selection (shapes, subject, a layer's pixels), and optionally turn it into a mask.

const MODES = { replace: "REPLACE", add: "EXTEND", subtract: "DIMINISH", intersect: "INTERSECT" } as const;

const SELECTION = { _ref: "channel", _property: "selection" };

const flatLayers = (ls: PsLayer[]): PsLayer[] => ls.flatMap((l) => (l.layers ? [l, ...flatLayers(l.layers)] : [l]));

/** sRGB 0-1 to Lab (D50, as Photoshop uses). */
function labOf(c: number[]): number[] {
  const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4361 * r + 0.3851 * g + 0.1431 * b) / 0.9642);
  const y = f(0.2225 * r + 0.7169 * g + 0.0606 * b);
  const z = f((0.0139 * r + 0.0971 * g + 0.7141 * b) / 0.8249);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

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

commands.select = async (a) => {
  const doc = findDoc(a.document_id);
  const layer = a.layer_id !== undefined ? findLayer(doc, a.layer_id) : null;
  const maskLayer = a.mask_layer_id !== undefined ? findLayer(doc, a.mask_layer_id) : null;
  if ((a.shape === "rect" || a.shape === "ellipse" || a.shape === "object") && !a.bounds) fail("BAD_ARGS", `shape ${a.shape} needs bounds [left, top, right, bottom].`);
  if (a.shape === "polygon" && !(a.points && a.points.length >= 3)) fail("BAD_ARGS", "shape polygon needs at least 3 points.");
  if (a.shape === "layer" && !layer) fail("BAD_ARGS", "shape layer needs layer_id: the layer whose pixels to select.");
  if (a.shape === "color" && !a.color) fail("BAD_ARGS", "shape color needs color [r,g,b].", "sample_colors gives exact colours.");
  return modal("select", doc, async () => {
    activate(doc);
    const s = doc.selection;
    const mode = ps.constants.SelectionType[MODES[(a.mode ?? "replace") as keyof typeof MODES]];
    const feather = a.feather ?? 0;
    const b = a.bounds ? { left: a.bounds[0], top: a.bounds[1], right: a.bounds[2], bottom: a.bounds[3] } : null;
    switch (a.shape) {
      case "rect":
        await s.selectRectangle(b!, mode, feather, true);
        break;
      case "ellipse":
        await s.selectEllipse(b!, mode, feather, true);
        break;
      case "polygon":
        await s.selectPolygon(a.points.map((p: number[]) => ({ x: p[0], y: p[1] })), mode, feather, true);
        break;
      case "all":
        await s.selectAll();
        break;
      case "none":
        await s.deselect();
        break;
      case "inverse":
        await s.inverse();
        break;
      case "subject":
        // Select Subject has no DOM call; it looks at the target layer unless sampling all layers.
        if (layer) doc.activeLayers = [layer];
        await play([{ _obj: "autoCutout", sampleAllLayers: !layer }], "select");
        break;
      case "object":
        await selectObject(doc, a.bounds);
        break;
      case "sky":
        await play([{ _obj: "selectSky", sampleAllLayers: true }], "select");
        break;
      case "color": {
        // Colour Range samples the visible image, but only while a pixel layer is the selected one.
        const pixels = flatLayers(doc.layers).find((l) => l.kind === "pixel" && l.visible);
        if (!pixels) fail("BAD_ARGS", "Selecting by colour needs a visible pixel layer in the document.", "layer_ops rasterize a copy of the image first.");
        doc.activeLayers = [pixels];
        const [luminance, la, lb] = labOf(a.color);
        const lab = { _obj: "labColor", luminance, a: la, b: lb };
        await play([{ _obj: "colorRange", fuzziness: a.fuzziness ?? 40, minimum: lab, maximum: lab, colorModel: 0 }], "select");
        break;
      }
      case "layer":
        await play([{ _obj: "set", _target: [SELECTION], to: { _ref: [{ _ref: "channel", _enum: "channel", _value: "transparencyEnum" }, { _ref: "layer", _id: layer!.id }] } }], "select");
        break;
      case undefined:
        break;
    }
    if (a.expand) await s.expand(a.expand);
    if (a.contract) await s.contract(a.contract);
    if (a.smooth) await s.smooth(a.smooth);
    if (a.shape === undefined && feather) await s.feather(feather);

    const bounds = s.bounds ? box(s.bounds) : null;
    const out: Record<string, unknown> = { selection: bounds };
    if (maskLayer) {
      if (!bounds) fail("BAD_ARGS", "Nothing is selected, so there is no mask to make.", "Select something first (shape, subject or layer).");
      doc.activeLayers = [maskLayer];
      await play([{ _obj: "make", new: { _class: "channel" }, at: { _ref: "channel", _enum: "channel", _value: "mask" }, using: { _enum: "userMaskEnabled", _value: "revealSelection" } }], "select");
      await s.deselect();
      out.mask_on = maskLayer.id;
    }
    return out;
  });
};
