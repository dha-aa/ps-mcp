// The whole document: canvas (crop, resize, trim, rotate, flatten) and history (list, undo, go to a state).

/** Never prompts (a dialog would block Photoshop): unsaved changes are refused unless discard is passed. */
async function closeDocument(doc: PsDocument, a: Args): Promise<unknown> {
  if (a.document_id === undefined) fail("BAD_ARGS", "close needs document_id, so that the wrong document is never closed.", "get_document lists the open documents.");
  const unsaved = !doc.saved;
  if (unsaved && a.discard !== true) fail("BAD_ARGS", `"${doc.title}" has unsaved changes.`, "op save (or export as .psd with as_copy: false) first, or pass discard: true to lose them.");
  const closed = { id: doc.id, title: doc.title };
  await modal("close", null, () => doc.close(ps.constants.SaveOptions.DONOTSAVECHANGES));
  return unsaved ? { closed, discarded_changes: true } : { closed };
}

async function saveDocument(doc: PsDocument): Promise<unknown> {
  // Anything Photoshop can't save in place opens its Save dialog and blocks: only layered formats with a file.
  if (!doc.path || !/\.(psd|psb|tiff?)$/i.test(doc.path)) {
    fail("BAD_ARGS", `"${doc.title}" is not a PSD, PSB or TIFF file on disk, so Photoshop would open its Save dialog.`, "export to a .psd path with as_copy: false; after that, save works.");
  }
  await modal("save", null, () => doc.save());
  return { saved: doc.path };
}

commands.canvas = async (a) => {
  const doc = findDoc(a.document_id);
  if (a.op === "close") return closeDocument(doc, a);
  if (a.op === "save") return saveDocument(doc);
  const before = { width: doc.width, height: doc.height };
  return modal("canvas " + a.op, doc, async () => {
    switch (a.op) {
      case "crop":
        if (!a.bounds) fail("BAD_ARGS", "crop needs bounds [left, top, right, bottom].");
        await doc.crop({ left: a.bounds[0], top: a.bounds[1], right: a.bounds[2], bottom: a.bounds[3] });
        break;
      case "resize_image": {
        if (!a.width && !a.height) fail("BAD_ARGS", "resize_image needs width and/or height.");
        // One side given: keep the aspect ratio.
        const w = a.width ?? Math.round((doc.width * a.height) / doc.height);
        const h = a.height ?? Math.round((doc.height * a.width) / doc.width);
        await doc.resizeImage(w, h, a.resolution);
        break;
      }
      case "resize_canvas":
        if (!a.width || !a.height) fail("BAD_ARGS", "resize_canvas needs width and height (it grows or shrinks evenly on all sides).");
        await doc.resizeCanvas(a.width, a.height);
        break;
      case "trim":
        await doc.trim(ps.constants.TrimType.TRANSPARENT, true, true, true, true);
        break;
      case "rotate":
        if (!a.angle) fail("BAD_ARGS", "rotate needs angle (degrees).");
        await doc.rotate(a.angle);
        break;
      case "flatten": {
        const n = doc.layers.length;
        await doc.flatten();
        return { document: docBrief(doc), flattened: n };
      }
      case "convert": {
        if (!a.mode && !a.profile) fail("BAD_ARGS", "convert needs mode or profile.");
        const now = doc.mode;
        const count = layerIds(doc).size;
        const CLASSES: Record<string, string> = { rgb: "RGBColorMode", cmyk: "CMYKColorMode", grayscale: "grayscaleMode", lab: "labColorMode" };
        // merge and rasterize false: without them Photoshop would ask, or flatten.
        if (a.mode && doc.mode.toLowerCase() !== CLASSES[a.mode].toLowerCase()) await play([{ _obj: "convertMode", to: { _class: CLASSES[a.mode] }, merge: false, rasterize: false }], "convert");
        if (a.profile) {
          try {
            await doc.convertProfile(a.profile, ps.constants.Intent.RELATIVECOLORIMETRIC, true, true);
          } catch (e) {
            fail("BAD_ARGS", `Photoshop can't convert to "${a.profile}": ${toErr(e).message}`, 'Use the profile\'s exact name, e.g. "Coated FOGRA39 (ISO 12647-2:2004)", "Adobe RGB (1998)" or "Working CMYK".');
          }
        }
        const left = layerIds(doc).size;
        return { mode: doc.mode.replace(/ColorMode$|Mode$/, ""), was: now.replace(/ColorMode$|Mode$/, ""), ...(a.profile ? { profile: a.profile } : {}), ...(left < count ? { layers_lost: count - left } : {}) };
      }
      default:
        fail("BAD_ARGS", `Unknown op ${a.op}.`);
    }
    return { document: docBrief(doc), was: before };
  });
};

commands.history = async (a) => {
  const doc = findDoc(a.document_id);
  // Photoshop 27.10 answers historyStates / activeHistoryState for the ACTIVE document, whichever document they
  // are read from: activate this one first, or undo would act on another document. No history step of its own.
  return modal("history", null, async () => {
    activate(doc);
    const states = Array.from(doc.historyStates);
    const cur = states.findIndex((s) => s.id === doc.activeHistoryState.id);
    if (a.op === "list") {
      const limit = a.limit ?? 20;
      const from = Math.max(0, states.length - limit);
      return {
        states: states.slice(from).map((s, i) => (from + i === cur ? { id: s.id, name: s.name, current: true } : { id: s.id, name: s.name })),
        total: states.length,
      };
    }
    let target = cur;
    if (a.op === "undo") target = cur - (a.steps ?? 1);
    else if (a.op === "redo") target = cur + (a.steps ?? 1);
    else if (a.op === "go") target = states.findIndex((s) => s.id === a.state_id);
    if (target < 0 || target >= states.length) {
      fail(
        "BAD_ARGS",
        a.op === "go" ? `No history state ${a.state_id}.` : `Can't ${a.op} ${a.steps ?? 1} step(s): ${cur} before and ${states.length - 1 - cur} after the current state.`,
        "history op list shows the states.",
      );
    }
    doc.activeHistoryState = states[target];
    return { current: { id: states[target].id, name: states[target].name } };
  });
};
