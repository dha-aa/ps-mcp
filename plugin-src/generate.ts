// generate: Photoshop's own generative AI. It runs on Adobe's servers and spends credits of the account signed in to
// Photoshop, so everything that can be checked is checked before the request, and nothing fails after it: an error
// would roll the paid result back. Only upscale is in the UXP docs; the other descriptors are the ones in the actions
// Adobe ships (Photoshop 28.1, Required/Essentials.atn, set "Subject & Background") and, for an image from text, the one
// Photoshop records. All were run live on 28.1.

const AI_HINT = "Look in Photoshop for a message: the account must be signed in and have credits, and Preferences > Generative AI must allow it. Before trying again check get_document, because every try spends credits.";

/** Which of Adobe's models does what, as the shipped actions have it. */
const AI_SERVICES = {
  in_painting: "clio4",
  generate_background: "clio3",
  out_painting: "clio4",
  generate_similar: "clio3",
  text_to_image: "clio3",
  instruct_edit: "clio3",
  generativeUpscale: "clio_f16_async",
  gen_harmonize: "gen_harmonize",
};

type Workflow = "in_painting" | "out_painting" | "text_to_image" | "gen_harmonize";
const AI_COMMANDS: Record<Workflow, string> = { in_painting: "syntheticFill", out_painting: "syntheticFill", text_to_image: "syntheticTextToImage", gen_harmonize: "syntheticGenHarmonize" };

function generativeDesc(workflow: Workflow, doc: PsDocument, layer: PsLayer, prompt: string): object {
  const harmonize = workflow === "gen_harmonize";
  const clio: Record<string, unknown> = {
    _obj: "clio",
    gi_PROMPT: prompt,
    gi_MODE: prompt ? "tinp" : "ginp", // with a text, or from the surroundings only
    gi_SEED: -1,
    gi_NUM_STEPS: -1,
    gi_GUIDANCE: 6,
    gi_SIMILARITY: 0,
    gi_CROP: false,
    gi_DILATE: false,
    gi_CONTENT_PRESERVE: 0,
    gi_ENABLE_PROMPT_FILTER: true,
    dualCrop: true,
  };
  if (workflow === "text_to_image") clio.clio_advanced_options = { text_to_image_styles_options: { text_to_image_content_type: "none", text_to_image_effects_count: 0, text_to_image_effects_list: ["none", "none", "none"] } };
  return {
    _obj: AI_COMMANDS[workflow],
    _target: [{ _ref: "document", _enum: "ordinal", _value: "targetEnum" }],
    ...(harmonize || workflow === "text_to_image" ? { workflow } : {}),
    documentID: doc.id,
    layerID: layer.id,
    prompt,
    serviceID: harmonize ? "gen_harmonize" : "clio",
    workflowType: { _enum: "genWorkflow", _value: workflow },
    serviceOptionsList: harmonize ? { clio, gen_harmonize: { _obj: "gen_harmonize", gi_SEED: -1, dualCrop: true } } : { clio },
    serviceVersion: AI_SERVICES[workflow],
    workflow_to_active_service_identifier_map: harmonize ? { ...AI_SERVICES, in_painting: "gen_harmonize" } : AI_SERVICES,
    _options: { dialogOptions: "dontDisplay" },
  };
}

/** The photo a generation belongs to: the topmost visible picture that covers b. The AI sees only its layer and what is
 * below (seen live, 28.1): on a white background under the photo it makes more white. */
function pictureAt(doc: PsDocument, b: PsBounds): PsLayer | undefined {
  const slack = Math.min(doc.width, doc.height) * 0.02;
  const covers = (l: PsLayer) => l.bounds.left <= b.left + slack && l.bounds.top <= b.top + slack && l.bounds.right >= b.right - slack && l.bounds.bottom >= b.bottom - slack;
  const find = (ls: PsLayer[]): PsLayer | undefined => {
    for (const l of ls) {
      if (!l.visible) continue;
      const hit = l.layers ? find(l.layers) : (l.kind === "pixel" || l.kind === "smartObject") && l.opacity >= 50 && !l.isClippingMask && covers(l) ? l : undefined;
      if (hit) return hit;
    }
    return undefined;
  };
  return find(doc.layers);
}

/** Shows one of the results a generation made (from 1). They are already paid for. */
async function pickVariation(doc: PsDocument, layer: PsLayer, pick: number): Promise<void> {
  selectLayer(doc, layer);
  await play([{ _obj: "selectGeneratedVariation", _target: [LAYER_TARGET], index: pick - 1 }], "variation");
}

/** Grows the canvas to b (in px of the canvas as it is) and selects what is new, with a little of the picture so that
 * the two join. */
async function growCanvas(doc: PsDocument, b: number[]): Promise<void> {
  const { width: w, height: h } = doc;
  const join = Math.max(8, Math.round(Math.min(w, h) / 100));
  await doc.crop({ left: b[0], top: b[1], right: b[2], bottom: b[3] });
  await doc.selection.selectAll();
  const old = { left: -b[0] + (b[0] < 0 ? join : 0), top: -b[1] + (b[1] < 0 ? join : 0), right: w - b[0] - (b[2] > w ? join : 0), bottom: h - b[1] - (b[3] > h ? join : 0) };
  await doc.selection.selectRectangle(old, ps.constants.SelectionType.DIMINISH, 0, true);
}

/** Of the whole picture: the docs say "the selected layers", but Photoshop 28.1 takes the composite whatever is selected. */
async function generativeUpscale(doc: PsDocument, scale: number): Promise<unknown> {
  if (typeof doc.generativeUpscale !== "function") fail("UNSUPPORTED", `Photoshop ${ps.app.version} has no generative upscale for plugins.`, "It needs Photoshop 27.2 or newer. canvas resize_image enlarges without AI.");
  const model = constant("GenerativeUpscaleModel", "firefly");
  const before = new Set(docs().map((d) => d.id));
  return modal("generate upscale", null, async () => {
    activate(doc);
    const made = (await doc.generativeUpscale!(model, { scale })) ?? docs().find((d) => !before.has(d.id));
    if (!made) fail("PS_ERROR", "Photoshop made no upscaled document.", AI_HINT);
    return { document: docBrief(made), was: { id: doc.id, width: doc.width, height: doc.height } };
  });
}

commands.generate = async (a) => {
  const doc = findDoc(a.document_id);
  if (a.op === "upscale") return generativeUpscale(doc, a.scale ?? 2);
  const given = a.layer_id !== undefined ? findLayer(doc, a.layer_id) : null;
  const bottom = doc.layers[doc.layers.length - 1];
  const b = a.bounds ? (a.bounds as number[]).map(Math.round) : null;
  switch (a.op) {
    case "variation":
      if (!given || !a.pick) fail("BAD_ARGS", "variation needs layer_id (a layer generate made) and pick (1, 2 or 3).");
      return modal("generate variation", doc, async () => {
        await pickVariation(doc, given, a.pick);
        return { layer: layerBrief(given), pick: a.pick };
      });
    case "harmonize":
      if (!given) fail("BAD_ARGS", "harmonize needs layer_id: the cut-out to match to the layers below it.");
      if (given.isBackgroundLayer || bottom.id === given.id) fail("BAD_ARGS", `Layer ${given.id} has nothing below it to match.`, "Put the cut-out above the scene it belongs in.");
      break;
    case "fill":
      if (!b && !doc.selection.bounds) fail("BAD_ARGS", "fill needs an area: bounds, or a selection.", "Pass bounds [left, top, right, bottom], or select the area first.");
      break;
    case "image":
      if (!a.prompt) fail("BAD_ARGS", "image needs prompt: what to show.");
      break;
    case "expand": {
      const bad = !b || b[0] > 0 || b[1] > 0 || b[2] < doc.width || b[3] < doc.height || (b[2] - b[0] === doc.width && b[3] - b[1] === doc.height);
      if (bad) fail("BAD_ARGS", `expand needs bounds: the new canvas around the old one (${doc.width}x${doc.height}).`, `Below 0 on the left or top, past ${doc.width} / ${doc.height} on the right or bottom: [0, -200, ${doc.width}, ${doc.height + 200}] adds 200 px above and below.`);
      break;
    }
    default:
      fail("BAD_ARGS", `Unknown op ${a.op}.`);
  }
  const workflow = ({ fill: "in_painting", expand: "out_painting", image: "text_to_image", harmonize: "gen_harmonize" } as Record<string, Workflow>)[a.op];
  return modal("generate " + a.op, doc, async () => {
    activate(doc);
    const where = a.op === "expand" ? { left: 0, top: 0, right: doc.width, bottom: doc.height } : b ? { left: b[0], top: b[1], right: b[2], bottom: b[3] } : doc.selection.bounds;
    const photo = given || a.op === "image" || !where ? undefined : pictureAt(doc, where);
    const layer = given ?? photo ?? (a.op === "expand" ? bottom : (doc.activeLayers[0] ?? bottom));
    selectLayer(doc, layer);
    if (a.op === "expand") await growCanvas(doc, b!);
    else if (a.op === "image") await doc.selection.deselect();
    else if (a.op === "fill" && b) {
      await doc.selection.selectRectangle({ left: b[0], top: b[1], right: b[2], bottom: b[3] }, ps.constants.SelectionType.REPLACE, 0, true);
      if (!doc.selection.bounds) fail("BAD_ARGS", "The area is outside the canvas.");
    }
    const before = layerIds(doc);
    await play([generativeDesc(workflow, doc, layer, a.prompt ?? "")], "generate " + a.op);
    const made = Array.from(layerIds(doc)).filter((id) => !before.has(id)).map((id) => findLayer(doc, id));
    if (!made.length) fail("PS_ERROR", `Photoshop made no layer for ${a.op}.`, AI_HINT);
    if (a.op === "expand") return { document: docBrief(doc), layer: layerBrief(made[0]) };
    if (a.op !== "harmonize") return { layer: layerBrief(made[0]) };
    // Harmonize's layer is as large as the canvas (seen live, 28.1): where the cut-out is says more. That one stays
    // visible underneath.
    const { bounds: _all, ...brief } = layerBrief(made[0]);
    return { layer: brief, box: box(layer.bounds) };
  });
};
