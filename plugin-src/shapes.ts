// add_shape: vector shape layers (they stay sharp and editable), and align: line layers up and space them out.

const pointDesc = (p: number[]) => ({ _obj: "paint", horizontal: pxDesc(p[0]), vertical: pxDesc(p[1]) });
const WORK_PATH = { _ref: "path", _property: "workPath" };

commands.add_shape = async (a) => {
  const doc = findDoc(a.document_id);
  if ((a.type === "rect" || a.type === "ellipse") && !a.bounds) fail("BAD_ARGS", `${a.type} needs bounds [left, top, right, bottom].`);
  if (a.type === "polygon" && !(a.points && a.points.length >= 3)) fail("BAD_ARGS", "polygon needs at least 3 points.");
  if (a.type === "line" && !(a.points && a.points.length === 2 && a.width)) fail("BAD_ARGS", "line needs 2 points and width.");
  if (a.type === "path" && !a.subpaths) fail("BAD_ARGS", "path needs d: SVG path data.");
  if (!a.color && !a.colors && !a.stroke) fail("BAD_ARGS", "A shape needs color, colors (gradient) or stroke.");
  const above = a.above !== undefined ? findLayer(doc, a.above) : null;
  return modal("add_shape", doc, async () => {
    activate(doc);
    await doc.selection.deselect(); // a selection would become the shape's mask
    if (above) doc.activeLayers = [above];
    const before = layerIds(doc);
    const filled = !!(a.color || a.colors);
    const using: Record<string, unknown> = {
      _obj: "contentLayer",
      type: a.colors ? gradientDesc({ colors: a.colors, angle: a.angle, gradient: a.gradient, doc_w: doc.width, doc_h: doc.height }, "Shape") : { _obj: "solidColorLayer", color: rgbDesc(a.color ?? [0, 0, 0]) },
    };
    if (a.stroke || !filled) {
      using.strokeStyle = {
        _obj: "strokeStyle", strokeStyleVersion: 2, strokeEnabled: !!a.stroke, fillEnabled: filled,
        strokeStyleLineWidth: pxDesc(a.stroke.width ?? 4),
        strokeStyleLineAlignment: { _enum: "strokeStyleLineAlignment", _value: "strokeStyleAlign" + ({ inside: "Inside", center: "Center", outside: "Outside" } as Record<string, string>)[a.stroke.position ?? "inside"] },
        strokeStyleContent: { _obj: "solidColorLayer", color: rgbDesc(a.stroke.color ?? [0, 0, 0]) }, strokeStyleOpacity: pctDesc(100),
      };
    }
    const make = { _obj: "make", _target: [{ _ref: "contentLayer" }], using };
    if (a.type === "rect" || a.type === "ellipse") {
      const [left, top, right, bottom] = (a.bounds as number[]).map(pxDesc);
      const shape: Record<string, unknown> = { _obj: a.type === "rect" ? "rectangle" : "ellipse", unitValueQuadVersion: 1, top, left, bottom, right };
      if (a.type === "rect" && a.radius !== undefined) {
        const r = Array.isArray(a.radius) ? a.radius : [a.radius, a.radius, a.radius, a.radius];
        ["topLeft", "topRight", "bottomRight", "bottomLeft"].forEach((k, i) => (shape[k] = pxDesc(r[i])));
      }
      using.shape = shape;
      await play([make], "add_shape");
    } else {
      let pts = (a.points ?? []) as number[][];
      if (a.type === "line") {
        const [p, q] = pts;
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (!len) fail("BAD_ARGS", "The line's two points are the same.");
        const nx = (-(q[1] - p[1]) / len) * (a.width / 2);
        const ny = ((q[0] - p[0]) / len) * (a.width / 2);
        pts = [[p[0] + nx, p[1] + ny], [q[0] + nx, q[1] + ny], [q[0] - nx, q[1] - ny], [p[0] - nx, p[1] - ny]];
      }
      const subs: Array<{ closed: boolean; points: number[][] }> = a.type === "path" ? a.subpaths : [{ closed: true, points: pts }];
      const list = subs.map((u) => ({
        _obj: "subpathsList",
        closedSubpath: u.closed || filled,
        points: u.points.map((p) => (p.length < 6 ? { _obj: "pathPoint", anchor: pointDesc(p) } : { _obj: "pathPoint", anchor: pointDesc(p), forward: pointDesc([p[2], p[3]]), backward: pointDesc([p[4], p[5]]), smooth: false })),
      }));
      // xor: a subpath inside another is a hole.
      const path = { _obj: "pathClass", pathComponents: [{ _obj: "pathComponent", shapeOperation: { _enum: "shapeOperation", _value: "xor" }, subpathListKey: list }] };
      await play([{ _obj: "set", _target: [WORK_PATH], to: path }, make, { _obj: "delete", _target: [WORK_PATH] }], "add_shape");
    }
    const layer = doc.activeLayers[0];
    if (!layer || before.has(layer.id)) fail("PS_ERROR", "Photoshop did not make the shape layer.");
    layer.name = a.name ?? { rect: "Rectangle", ellipse: "Ellipse", polygon: "Polygon", line: "Line", path: "Path" }[a.type as "rect"]; // the descriptor's name is ignored for shapes
    if (a.opacity !== undefined) layer.opacity = a.opacity;
    if (a.blend !== undefined) layer.blendMode = constant("BlendMode", a.blend) as string;
    if (a.clip === true) layer.isClippingMask = true;
    return { layer: layerBrief(layer) };
  });
};

commands.align = async (a) => {
  const doc = findDoc(a.document_id);
  const layers = (a.layer_ids as number[]).map((id) => findLayer(doc, id));
  for (const l of layers) {
    if (l.isBackgroundLayer || l.allLocked) fail("BAD_ARGS", `Layer ${l.id} (${l.name}) ${l.isBackgroundLayer ? "is the Background" : "is locked"} and can't move.`);
  }
  if (!a.x && !a.y && !a.distribute) fail("BAD_ARGS", "align needs x, y or distribute.");
  if (a.distribute && layers.length < 2) fail("BAD_ARGS", "distribute needs at least 2 layers.");
  return modal("align", doc, async () => {
    const at = (l: PsLayer) => l.boundsNoEffects;
    // Selected first: a shape layer that isn't the selected one silently stays where it is (seen live).
    const shift = async (l: PsLayer, dx: number, dy: number) => {
      if (Math.abs(dx) <= 0.01 && Math.abs(dy) <= 0.01) return;
      selectLayer(doc, l);
      await l.translate(dx, dy);
    };
    const m = a.margin ?? 0;
    const bs = layers.map(at);
    const frame =
      a.to === "layers"
        ? { left: Math.min(...bs.map((b) => b.left)), top: Math.min(...bs.map((b) => b.top)), right: Math.max(...bs.map((b) => b.right)), bottom: Math.max(...bs.map((b) => b.bottom)) }
        : { left: m, top: m, right: doc.width - m, bottom: doc.height - m };
    if (a.distribute) {
      const [lo, hi] = a.distribute === "horizontal" ? (["left", "right"] as const) : (["top", "bottom"] as const);
      const row = [...layers].sort((p, q) => at(p)[lo] - at(q)[lo]);
      const total = row.reduce((n, l) => n + at(l)[hi] - at(l)[lo], 0);
      // No gap: spread between the frame's edges. With one: keep the first layer's start (or centre the row on the canvas).
      const gap = a.gap ?? (frame[hi] - frame[lo] - total) / (row.length - 1);
      let pos = a.gap === undefined ? frame[lo] : a.to === "layers" ? at(row[0])[lo] : (frame[lo] + frame[hi] - total - gap * (row.length - 1)) / 2;
      for (const l of row) {
        const size = at(l)[hi] - at(l)[lo];
        const d = pos - at(l)[lo];
        await shift(l, lo === "left" ? d : 0, lo === "top" ? d : 0);
        pos += size + gap;
      }
    }
    for (const l of layers) {
      const b = at(l);
      const dx = a.x === "left" ? frame.left - b.left : a.x === "right" ? frame.right - b.right : a.x === "center" ? (frame.left + frame.right - b.left - b.right) / 2 : 0;
      const dy = a.y === "top" ? frame.top - b.top : a.y === "bottom" ? frame.bottom - b.bottom : a.y === "middle" ? (frame.top + frame.bottom - b.top - b.bottom) / 2 : 0;
      await shift(l, dx, dy);
    }
    return { layers: layers.map((l) => ({ id: l.id, bounds: box(at(l)) })) };
  });
};
