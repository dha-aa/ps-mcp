// Layers: set_layer (properties, transform, order) and layer_ops (new, duplicate, delete, group, merge, rasterize).

function layerBrief(l: PsLayer): Record<string, unknown> {
  return { id: l.id, name: l.name, kind: l.kind, bounds: box(l.bounds) };
}

function centreOf(l: PsLayer): { x: number; y: number } {
  const b = l.bounds;
  return { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
}

/** The point of the unit square's perspective map onto corners [top-left, top-right, bottom-right, bottom-left]. */
function perspective(c: number[][]): (u: number, v: number) => number[] {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const [dx1, dx2, sx] = [x1 - x2, x3 - x2, x0 - x1 + x2 - x3];
  const [dy1, dy2, sy] = [y1 - y2, y3 - y2, y0 - y1 + y2 - y3];
  const d = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(d) < 1e-6) fail("BAD_ARGS", "corners do not make a four-sided shape.", "[top-left, top-right, bottom-right, bottom-left], none in line.");
  const g = (sx * dy2 - dx2 * sy) / d;
  const h = (dx1 * sy - sx * dy1) / d;
  return (u, v) => {
    const w = g * u + h * v + 1;
    return [((x1 - x0 + g * x1) * u + (x3 - x0 + h * x3) * v + x0) / w, ((y1 - y0 + g * y1) * u + (y3 - y0 + h * y3) * v + y0) / w];
  };
}

/** Fits a pixel layer's box to four corners. Photoshop ignores a transform's quadrilateral from a plugin, so this is a
 * custom warp whose 16 mesh points lie on the perspective map. On a smart object it lands elsewhere: pixels only. */
async function fitCorners(layer: PsLayer, corners: number[][]): Promise<void> {
  const b = layer.boundsNoEffects;
  const at = perspective(corners);
  const meshPoints: object[] = [];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const [x, y] = at(i / 3, j / 3);
      meshPoints.push({ _obj: "rationalPoint", horizontal: pxDesc(x), vertical: pxDesc(y) });
    }
  }
  const warp = {
    _obj: "warp", warpStyle: { _enum: "warpStyle", _value: "warpCustom" }, warpValue: 0, warpPerspective: 0, warpPerspectiveOther: 0, warpRotate: { _enum: "orientation", _value: "horizontal" },
    bounds: { _obj: "rectangle", top: pxDesc(b.top), left: pxDesc(b.left), bottom: pxDesc(b.bottom), right: pxDesc(b.right) }, uOrder: 4, vOrder: 4,
    customEnvelopeWarp: { _obj: "customEnvelopeWarp", meshPoints },
  };
  await play([{ _obj: "transform", _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }], freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" }, warp }], "set_layer");
}

/** Blend If (Layer Style > Blending Options): [fully hidden below, visible from, visible to, hidden above], 0-255. */
async function blendIf(a: { this?: number[]; under?: number[] }): Promise<void> {
  const [s, d] = [a.this ?? [0, 0, 255, 255], a.under ?? [0, 0, 255, 255]];
  const range = {
    _obj: "blendRange", channel: { _ref: "channel", _enum: "channel", _value: "gray" },
    srcBlackMin: s[0], srcBlackMax: s[1], srcWhiteMin: s[2], srcWhiteMax: s[3], destBlackMin: d[0], destBlackMax: d[1], destWhiteMin: d[2], desaturate: d[3],
  };
  await play([{ _obj: "set", _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }], to: { _obj: "layer", blendRange: [range] } }], "set_layer");
}

commands.set_layer = async (a) => {
  const doc = findDoc(a.document_id);
  const layer = findLayer(doc, a.layer_id);
  const rel = a.above ?? a.below ?? a.into;
  const relLayer = rel !== undefined ? findLayer(doc, rel) : null;
  if (a.into !== undefined && relLayer && relLayer.kind !== "group") fail("BAD_ARGS", `Layer ${rel} is not a group.`);
  if (layer.isBackgroundLayer && (a.x !== undefined || a.y !== undefined || a.dx || a.dy || a.scale || a.rotate || a.skew || a.corners || a.order || rel !== undefined)) {
    fail("BAD_ARGS", "The Background layer can't be moved, transformed or reordered.", "Duplicate it (layer_ops duplicate) and change the copy.");
  }
  if (a.corners && layer.kind !== "pixel" && a.rasterize !== true) fail("BAD_ARGS", `corners needs a pixel layer (layer ${layer.id} is ${layer.kind}).`, "Pass rasterize: true; duplicate the layer first to keep the original.");
  return modal("set_layer", doc, async () => {
    // Selected first (the lock follows the selection); unlocked before and locked after the other changes,
    // which a locked layer would silently ignore.
    selectLayer(doc, layer);
    if (a.locked === false) layer.allLocked = false;
    if (a.name !== undefined) layer.name = a.name;
    if (a.visible !== undefined) layer.visible = a.visible === true;
    if (a.opacity !== undefined) layer.opacity = a.opacity;
    if (a.fill_opacity !== undefined) layer.fillOpacity = a.fill_opacity;
    if (a.blend !== undefined) layer.blendMode = constant("BlendMode", a.blend) as string;
    // Photoshop throws when the clip is already as asked ("Release Clipping Mask is not currently available").
    if (a.clip !== undefined && layer.isClippingMask !== (a.clip === true)) layer.isClippingMask = a.clip === true;
    // Transforms keep the layer's centre: Photoshop rejected every anchor value we tried (see CLAUDE.md).
    if (a.scale !== undefined || a.rotate !== undefined || a.flip !== undefined || a.skew) {
      const c = centreOf(layer);
      if (a.scale !== undefined) {
        const [w, h] = Array.isArray(a.scale) ? a.scale : [a.scale, a.scale];
        await layer.scale(w, h);
      }
      if (a.rotate) await layer.rotate(a.rotate);
      if (a.skew) await layer.skew(a.skew[0], a.skew[1]);
      // Photoshop 27.10 has no constants.FlipAxis (the docs list it): flip with Edit > Transform's descriptor.
      if (a.flip) {
        for (const axis of a.flip === "both" ? ["horizontal", "vertical"] : [a.flip]) {
          await play([{ _obj: "flip", _target: [{ _ref: "layer", _id: layer.id }], axis: { _enum: "orientation", _value: axis } }], "set_layer");
        }
      }
      if (a.x === undefined && a.y === undefined) await centreAt(layer, c.x, c.y);
    }
    if (a.x !== undefined || a.y !== undefined) await centreAt(layer, a.x, a.y);
    if (a.dx || a.dy) await layer.translate(a.dx ?? 0, a.dy ?? 0);
    if (a.corners) {
      if (layer.kind !== "pixel") await rasterizeChecked(doc, layer);
      await fitCorners(layer, a.corners);
    }
    if (a.blend_if) await blendIf(a.blend_if);
    if (a.order === "front") await layer.bringToFront();
    if (a.order === "back") await layer.sendToBack();
    if (relLayer) {
      // Moving releases a clipped layer's clip (seen live): put it back unless the call says otherwise.
      const wasClipped = layer.isClippingMask;
      const place = a.above !== undefined ? "PLACEBEFORE" : a.below !== undefined ? "PLACEAFTER" : "PLACEINSIDE";
      await layer.move(relLayer, ps.constants.ElementPlacement[place as "PLACEBEFORE"]);
      if (wasClipped && a.clip === undefined && !layer.isClippingMask) layer.isClippingMask = true;
    }
    if (a.locked === true) layer.allLocked = true;
    const out = layerBrief(layer);
    if (a.locked !== undefined && layer.allLocked !== (a.locked === true)) fail("PS_ERROR", `Photoshop did not ${a.locked ? "lock" : "unlock"} layer ${layer.id}.`);
    if (layer.allLocked) out.locked = true;
    if (layer.opacity !== 100) out.opacity = round(layer.opacity, 1);
    if (layer.blendMode && layer.blendMode !== "normal") out.blend = layer.blendMode;
    if (!layer.visible) out.visible = false;
    return out;
  });
};

commands.layer_ops = async (a) => {
  const doc = findDoc(a.document_id);
  const ids: number[] = a.layer_ids ?? [];
  const layers = ids.map((id) => findLayer(doc, id));
  const need = (n: number) => {
    if (layers.length < n) fail("BAD_ARGS", `${a.op} needs ${n === 1 ? "a layer" : "at least " + n + " layers"} in layer_ids.`);
  };
  const above = a.above !== undefined ? findLayer(doc, a.above) : null;
  const entry = a.path !== undefined ? await fileEntry(a.path) : null;
  return modal("layer_ops " + a.op, doc, async () => {
    activate(doc);
    if (above) doc.activeLayers = [above];
    switch (a.op) {
      // createPixelLayer / createLayerGroup put the layer on top whatever is selected (seen live): move it.
      case "new_layer": {
        const l = await doc.createPixelLayer({ name: a.name });
        if (above) await l.move(above, ps.constants.ElementPlacement.PLACEBEFORE);
        return { layer: layerBrief(l) };
      }
      case "new_group": {
        const g = await doc.createLayerGroup({ name: a.name });
        if (above) await g.move(above, ps.constants.ElementPlacement.PLACEBEFORE);
        return { layer: layerBrief(g) };
      }
      case "duplicate": {
        need(1);
        const made: unknown[] = [];
        for (const l of layers) {
          const d = await l.duplicate();
          if (a.name !== undefined && layers.length === 1) d.name = a.name;
          made.push(layerBrief(d));
        }
        return { layers: made };
      }
      case "delete": {
        need(1);
        for (const l of layers) await l.delete();
        return { deleted: ids };
      }
      case "group": {
        need(1);
        const g = await doc.groupLayers(layers);
        if (a.name !== undefined) g.name = a.name;
        return { layer: layerBrief(g), grouped: ids };
      }
      case "merge": {
        need(2);
        // Merge the selected layers into the top one (Layer > Merge Layers).
        doc.activeLayers = layers;
        await play([{ _obj: "mergeLayersNew" }], "set_layer");
        const m = doc.activeLayers[0];
        if (a.name !== undefined) m.name = a.name;
        return { layer: layerBrief(m), merged: ids };
      }
      case "smart_object": {
        need(1);
        doc.activeLayers = layers;
        await play([{ _obj: "newPlacedLayer" }], "layer_ops");
        const s = doc.activeLayers[0];
        if (s.kind !== "smartObject") fail("PS_ERROR", "Photoshop did not make a smart object.");
        if (a.name !== undefined) s.name = a.name;
        return { layer: layerBrief(s), converted: ids };
      }
      case "replace_contents": {
        need(1);
        if (!entry) fail("BAD_ARGS", "replace_contents needs path: the new image.");
        const made: unknown[] = [];
        for (const l of layers) {
          if (l.kind !== "smartObject") fail("BAD_ARGS", `Layer ${l.id} is a ${l.kind} layer, not a smart object.`, "layer_ops smart_object converts it.");
          selectLayer(doc, l);
          await play([{ _obj: "placedLayerReplaceContents", null: { _path: uxp.storage.localFileSystem.createSessionToken(entry), _kind: "local" } }], "layer_ops");
          made.push(layerBrief(doc.activeLayers[0] ?? l));
        }
        return { layers: made };
      }
      case "rasterize": {
        need(1);
        for (const l of layers) await rasterizeChecked(doc, l);
        return { rasterized: ids };
      }
    }
    return fail("BAD_ARGS", `Unknown op ${a.op}.`);
  });
};
