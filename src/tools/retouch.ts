// mask, paint and add_shape.
import * as z from "zod/v4";
import type { ToolRegistry } from "./registry.ts";
import { PsToolError } from "../errors.ts";
import { fitPath, parseSvgPath } from "../svgpath.ts";
import { BLEND_MODES, docId, rgb, stops } from "./schemas.ts";

const point = z.tuple([z.number(), z.number()]);
const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()]).describe("[left, top, right, bottom]");

export function registerRetouchTools(r: ToolRegistry): void {
  r.bridged(
    "mask",
    {
      title: "Mask",
      description:
        "A layer's mask: add (showing everything, or hide: true), gradient (fades the layer from visible at from to hidden at to; replaces the mask), invert, set (density %, feather px, enabled), apply (into the pixels), delete. From a selection or subject: select with mask_layer_id. By hand: paint hide / reveal.",
    },
    z.strictObject({
      document_id: docId.optional(),
      layer_id: z.number().int(),
      op: z.enum(["add", "gradient", "invert", "set", "apply", "delete"]),
      hide: z.boolean().optional(),
      from: point.optional(),
      to: point.optional(),
      radial: z.boolean().optional().describe("gradient: round, from is the centre"),
      density: z.number().min(0).max(100).optional(),
      feather: z.number().min(0).max(1000).optional(),
      enabled: z.boolean().optional(),
    }),
  );

  r.bridged(
    "paint",
    {
      title: "Paint",
      description:
        "Retouches an area of a layer: paint (color), erase, hide / reveal (on its mask, made if missing: nothing is lost), remove (fills it from its surroundings: objects, blemishes; make the area a bit larger than the object), clone (copies the area around from), heal (the same, taking on the light and colour around it: skin, sky). area: a smooth brush stroke through points with size (taper: thin ends, like ink), a rect / ellipse / polygon, or the current selection. Shade on a new layer above, not on the photo.",
    },
    z.strictObject({
      document_id: docId.optional(),
      layer_id: z.number().int(),
      op: z.enum(["paint", "erase", "hide", "reveal", "remove", "clone", "heal"]),
      from: point.optional().describe("clone / heal: centre of the clean place to copy"),
      taper: z.boolean().optional(),
      area: z.enum(["stroke", "rect", "ellipse", "polygon", "selection"]),
      points: z.array(point).min(1).max(100).optional(),
      size: z.number().min(1).max(5000).optional().describe("Brush diameter px"),
      bounds: bounds.optional(),
      feather: z.number().min(0).max(1000).optional().describe("Edge softness px (default: a fifth of size for strokes, crisp with taper, else 0)"),
      color: rgb.optional(),
      opacity: z.number().min(1).max(100).optional(),
      blend: z.enum(BLEND_MODES).optional(),
      rasterize: z.boolean().optional(),
    }),
  );

  r.bridged(
    "add_shape",
    {
      title: "Add shape",
      description: "Adds a vector shape layer (sharp and editable): buttons, cards, badges, dividers, arrows, curves, icons, blobs. Filled with color or a gradient (colors, angle), and / or outlined with stroke.",
      destructive: false,
    },
    z.strictObject({
      document_id: docId.optional(),
      type: z.enum(["rect", "ellipse", "polygon", "line", "path"]),
      d: z.string().min(4).max(20000).optional().describe("path: SVG path data, px; with bounds, fitted inside in proportion. An inner subpath is a hole"),
      bounds: bounds.optional(),
      radius: z.union([z.number().min(0), z.array(z.number().min(0)).length(4)]).optional().describe("rect corners px, or [top-left, top-right, bottom-right, bottom-left]"),
      points: z.array(point).min(2).max(500).optional().describe("polygon corners, or a line's 2 ends"),
      width: z.number().positive().optional().describe("line thickness"),
      color: rgb.optional(),
      colors: stops.optional(),
      angle: z.number().optional(),
      stroke: z.strictObject({ color: rgb.optional(), width: z.number().positive().optional(), position: z.enum(["inside", "center", "outside"]).optional() }).optional(),
      name: z.string().min(1).optional(),
      opacity: z.number().min(0).max(100).optional(),
      blend: z.enum(BLEND_MODES).optional(),
      clip: z.boolean().optional(),
      above: z.number().int().optional(),
    }),
    (a) => {
      if (a.d === undefined) return a;
      if (a.type !== "path") throw new PsToolError("BAD_ARGS", `d is for type path, not ${a.type}.`);
      const { d, ...rest } = a;
      const subpaths = parseSvgPath(d);
      return { ...rest, subpaths: a.bounds ? fitPath(subpaths, a.bounds) : subpaths };
    },
  );
}
