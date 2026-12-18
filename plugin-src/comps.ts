// comps: layer comps, named versions of a design in one document (visibility, position and style of every layer).

function compInfo(c: PsLayerComp): Record<string, unknown> {
  return { id: c.id, name: c.name };
}

commands.comps = async (a) => {
  const doc = findDoc(a.document_id);
  const all = Array.from(doc.layerComps);
  if (a.op === "list") return { comps: all.map(compInfo) };
  const hits = all.filter((c) => (a.comp_id !== undefined ? c.id === a.comp_id : c.name === a.name));
  const one = (): PsLayerComp => {
    if (a.comp_id === undefined && a.name === undefined) fail("BAD_ARGS", `comps ${a.op} needs name or comp_id.`);
    if (!hits.length) fail("NOT_FOUND", `No layer comp ${a.comp_id ?? `"${a.name}"`}.`, all.length ? "Comps: " + all.map((c) => `${c.name} (${c.id})`).join(", ") : "The document has none: save one first.");
    if (hits.length > 1) fail("BAD_ARGS", `${hits.length} comps are named "${a.name}".`, "Pass comp_id: " + hits.map((c) => c.id).join(", "));
    return hits[0];
  };
  if (a.op === "save" && a.name === undefined && a.comp_id === undefined) fail("BAD_ARGS", "comps save needs a name.");
  if (a.op === "save" && doc.layers.length === 1 && doc.layers[0].isBackgroundLayer) fail("BAD_ARGS", "A document with only a Background has nothing to save as a comp.", "Add a layer first.");
  const target = a.op === "save" && !hits.length && a.comp_id === undefined ? null : one();
  return modal("comps " + a.op, doc, async () => {
    activate(doc);
    if (a.op === "save") {
      const what = { visibility: true, position: true, appearance: true };
      if (!target) return { comp: compInfo(await doc.layerComps.add({ name: a.name, ...what })), count: all.length + 1 };
      await target.recapture(what);
      return { comp: compInfo(target), updated: true };
    }
    const info = compInfo(target!);
    if (a.op === "apply") {
      await target!.apply();
      return { applied: info };
    }
    if (a.op === "delete") {
      await target!.remove();
      return { deleted: info };
    }
    return fail("BAD_ARGS", `Unknown op ${a.op}.`);
  });
};
