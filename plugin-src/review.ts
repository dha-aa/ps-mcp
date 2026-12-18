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
  return { width: doc.width, height: doc.height, layers: out };
};
