// Layers and the document: set_layer, layer_ops, canvas, history.
import * as z from "zod/v4";
import { ALLOWED_DIRS } from "../config.ts";
import { imageFromPath } from "../images.ts";
import type { ToolRegistry } from "./registry.ts";
import { BLEND_MODES } from "./schemas.ts";

const docId = z.number().int().describe("Document id (default: the active document)");

const point = z.tuple([z.number(), z.number()]);
const v255 = z.number().min(0).max(255);
const levels4 = z.tuple([v255, v255, v255, v255]);

export function registerLayerTools(r: ToolRegistry): void {
  r.bridged(
    "set_layer",
    {
      title: "Set layer",
      description:
        "Changes one layer: name, visibility, opacity, fill opacity, blend mode, lock, clipping mask; moves it (x,y = new centre, or dx,dy), scales (percent), rotates and skews (degrees), flips, all about its centre; reorders it (front / back, above / below another layer, into a group). corners fits it to a screen, poster or wall in perspective; blend_if hides it by brightness.",
    },
    z.strictObject({
      document_id: docId.optional(),
      layer_id: z.number().int(),
      name: z.string().min(1).optional(),
      visible: z.boolean().optional(),
      opacity: z.number().min(0).max(100).optional(),
      fill_opacity: z.number().min(0).max(100).optional(),
      blend: z.enum(BLEND_MODES).optional(),
      locked: z.boolean().optional(),
      clip: z.boolean().optional().describe("Clip to the layer below"),
      x: z.number().optional(),
      y: z.number().optional(),
      dx: z.number().optional(),
      dy: z.number().optional(),
      scale: z.union([z.number().positive(), z.tuple([z.number().positive(), z.number().positive()])]).optional().describe("Percent, or [w%, h%]"),
      rotate: z.number().min(-360).max(360).optional(),
      flip: z.enum(["horizontal", "vertical", "both"]).optional(),
      skew: point.optional().describe("[horizontal, vertical] degrees"),
      corners: z.array(point).length(4).optional().describe("Fit to 4 points: top-left, top-right, bottom-right, bottom-left"),
      rasterize: z.boolean().optional().describe("corners: turn a smart object / text into pixels first"),
      blend_if: z.strictObject({ this: levels4.optional(), under: levels4.optional() }).optional().describe("Blend If by brightness of this layer / of what is under it: [hidden below, visible from, visible to, hidden above] 0-255, e.g. this [40,90,255,255] drops its darks softly"),
      order: z.enum(["front", "back"]).optional(),
      above: z.number().int().optional().describe("Move just above this layer"),
      below: z.number().int().optional().describe("Move just below this layer"),
      into: z.number().int().optional().describe("Move into this group"),
    }),
  );

  r.bridged(
    "layer_ops",
    {
      title: "Layer operations",
      description:
        "new_layer / new_group (empty, named), duplicate, delete, group (into a new group), merge (2+ layers into one), rasterize (smart objects, text, shapes into pixels), smart_object (layers into one), replace_contents (swap a smart object's image for path, keeping size, effects and mask: mockups). Returns the ids made or removed.",
    },
    z.strictObject({
      document_id: docId.optional(),
      op: z.enum(["new_layer", "new_group", "duplicate", "delete", "group", "merge", "rasterize", "smart_object", "replace_contents"]),
      layer_ids: z.array(z.number().int()).optional(),
      name: z.string().min(1).optional(),
      above: z.number().int().optional().describe("new_layer / new_group: put it above this layer (default: above the selected layer)"),
      path: z.string().min(1).optional().describe("replace_contents: absolute path of the image"),
    }),
    async (a) => (a.path === undefined ? a : { ...a, path: (await imageFromPath(a.path, ALLOWED_DIRS)).path }),
  );

  r.bridged(
    "align",
    {
      title: "Align",
      description: "Lines layers up on the canvas (inside margin) or on each other (to: layers), and / or spaces them evenly (distribute; gap px fixes the space, otherwise they fill the width or height). Each layer moves on its own: group them first to move them as one.",
    },
    z.strictObject({
      document_id: docId.optional(),
      layer_ids: z.array(z.number().int()).min(1),
      x: z.enum(["left", "center", "right"]).optional(),
      y: z.enum(["top", "middle", "bottom"]).optional(),
      distribute: z.enum(["horizontal", "vertical"]).optional(),
      gap: z.number().optional(),
      to: z.enum(["canvas", "layers"]).default("canvas"),
      margin: z.number().min(0).optional(),
    }),
  );

  r.bridged(
    "canvas",
    {
      title: "Canvas",
      description:
        "Changes the whole document: crop to bounds, resize_image (one side keeps the aspect ratio), resize_canvas (evenly on all sides), trim transparent edges, rotate (degrees), flatten (all layers into one), convert (colour mode and / or ICC profile, for print: cmyk last, it can't be undone by converting back). save (to its own PSD / TIFF file) or close it (needs document_id; unsaved changes only with discard: true).",
    },
    z.strictObject({
      document_id: docId.optional(),
      op: z.enum(["crop", "resize_image", "resize_canvas", "trim", "rotate", "flatten", "convert", "save", "close"]),
      mode: z.enum(["rgb", "cmyk", "grayscale", "lab"]).optional(),
      profile: z.string().min(1).optional(),
      bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe("[left, top, right, bottom] for crop"),
      width: z.number().int().min(1).max(300000).optional(),
      height: z.number().int().min(1).max(300000).optional(),
      resolution: z.number().min(1).max(10000).optional(),
      angle: z.number().min(-360).max(360).optional(),
      discard: z.boolean().optional().describe("close: lose unsaved changes"),
    }),
  );

  r.bridged(
    "comps",
    {
      title: "Layer comps",
      description: "Layer comps: named versions of a design in one document. save records every layer's visibility, position and style under name (updates it if it exists); apply switches to it; list; delete.",
    },
    z.strictObject({
      document_id: docId.optional(),
      op: z.enum(["list", "save", "apply", "delete"]),
      name: z.string().min(1).optional(),
      comp_id: z.number().int().optional(),
    }),
  );

  r.bridged(
    "history",
    {
      title: "History",
      description: "The document's History panel: list the latest states, undo / redo steps, or go to a state by id. Each tool call is one state.",
      destructive: false,
    },
    z.strictObject({
      document_id: docId.optional(),
      op: z.enum(["list", "undo", "redo", "go"]),
      steps: z.number().int().min(1).max(1000).optional(),
      state_id: z.number().int().optional(),
      limit: z.number().int().min(1).max(200).optional().describe("States to list (latest; default 20)"),
    }),
  );
}
