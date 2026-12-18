// Documents and images: inspect, create, open, place, cut out, preview.
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { basename, extname, join } from "node:path";
import * as z from "zod/v4";
import { ALLOWED_DIRS, TEMP_DIR } from "../config.ts";
import { PsToolError } from "../errors.ts";
import { imageFromData, imageFromPath, type ImageFile } from "../images.ts";
import { review, type ReviewInput } from "../review.ts";
import { WithImages, type ToolRegistry } from "./registry.ts";

const docId = z.number().int().describe("Document id from get_document (default: the active document)");
/** Longest side of a preview while working, and of the one final look. Asked to choose, models take 900-1100 px nearly every
 * time (over 5 times the tokens of 384), so larger sizes need final: true. At 384 a 4:5 poster's layout, faces and small
 * lines are still clear; at 256 cut-out edges and faces are not. review checks text by numbers. */
const EDGE = { whole: 384, zoom: 640, tiled: 768, final: 1024 } as const;
const region = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const imagePath = z.string().min(1).describe("Absolute path of an image file");
const imageData = z.string().min(1).describe("Base64 image bytes or a data: URL, when there is no file on disk");

function oneImage(a: { path?: string; data?: string }): Promise<ImageFile> | ImageFile {
  if ((a.path === undefined) === (a.data === undefined)) {
    throw new PsToolError("BAD_ARGS", "Pass exactly one of path or data.", "path for a file on disk, data for base64 bytes.");
  }
  return a.path !== undefined ? imageFromPath(a.path, ALLOWED_DIRS) : imageFromData(a.data!, TEMP_DIR);
}

export function registerDocumentTools(r: ToolRegistry): void {
  r.bridged(
    "get_document",
    {
      title: "Get document",
      description:
        "One document's size, resolution, mode and layer tree (top first; ids, kinds, bounds [left,top,right,bottom] px). Defaults are left out: visible, opacity 100, blend normal, unlocked.",
      readOnly: true,
      idempotent: true,
      tooLargeHint: "The layer tree is too large: pass depth, parent_id or a smaller max_layers.",
    },
    z.strictObject({
      document_id: docId.optional(),
      depth: z.number().int().min(1).optional().describe("Levels of the layer tree to show (default all)"),
      parent_id: z.number().int().optional().describe("Show only this group's layers"),
      documents: z.boolean().optional().describe("List every open document (otherwise only their number)"),
      max_layers: z.number().int().min(1).max(2000).default(300).describe("Stop listing after this many layers (the rest are counted)"),
    }),
  );

  r.bridged(
    "create_document",
    {
      title: "Create document",
      description: "Creates a new RGB document and makes it active. To match a reference image's size, open_image it or pass its width and height.",
      destructive: false,
    },
    z.strictObject({
      width: z.number().int().min(1).max(300000).describe("Pixels"),
      height: z.number().int().min(1).max(300000).describe("Pixels"),
      resolution: z.number().min(1).max(10000).default(72).describe("Pixels per inch"),
      name: z.string().min(1).optional(),
      fill: z.enum(["white", "black", "transparent"]).default("white"),
    }),
  );

  r.bridged(
    "open_image",
    {
      title: "Open image",
      description: "Opens an image file (or base64 data) as its own document, e.g. a reference to inspect or sample. To add it to an existing document, use place_image.",
      destructive: false,
    },
    z.strictObject({ path: imagePath.optional(), data: imageData.optional(), reuse: z.boolean().optional().describe("Go on in the document if the file is already open with edits") }),
    async (a) => {
      const img = await oneImage(a);
      return { path: img.path, reuse: a.reuse };
    },
  );

  r.tool(
    "cutout",
    {
      title: "Cut out",
      description:
        "Cuts a person or object out of a photo as its own layer, with clean edges (hair on a plain background too). path: from an image file, at its full size, as a smart object to scale and rotate after. layer_id: from a picture in the document, in place, e.g. to put it in front of text. Without box: the main subject; box: the one thing inside it.",
      destructive: false,
    },
    z.strictObject({
      path: imagePath.optional(),
      layer_id: z.number().int().optional(),
      document_id: docId.optional(),
      box: region.optional().describe("[left, top, right, bottom] around the object, a little larger: px of the picture (layer_id: of the canvas), or 0-1 fractions"),
      height: z.number().positive().optional().describe("Size of the cut-out in px (or width)"),
      width: z.number().positive().optional(),
      x: z.number().optional().describe("Centre (default: canvas centre)"),
      y: z.number().optional(),
      name: z.string().min(1).optional(),
      above: z.number().int().optional(),
    }),
    async (a, signal) => {
      if ((a.path === undefined) === (a.layer_id === undefined)) throw new PsToolError("BAD_ARGS", "Pass exactly one of path or layer_id.");
      if (a.layer_id !== undefined) return r.call("cutout", a, signal);
      // A copy with its own name: Photoshop would otherwise bring back the file's open document, edits and all.
      const img = await imageFromPath(a.path!, ALLOWED_DIRS);
      mkdirSync(TEMP_DIR, { recursive: true });
      const copy = join(TEMP_DIR, `cut-${randomUUID().slice(0, 8)}${extname(img.path)}`);
      copyFileSync(img.path, copy);
      try {
        return await r.call("cutout", { ...a, path: copy, name: a.name ?? basename(img.path, extname(img.path)) }, signal);
      } finally {
        rmSync(copy, { force: true });
      }
    },
  );

  r.bridged(
    "place_image",
    {
      title: "Place image",
      description:
        "Places an image file (or base64 data) into a document as a smart-object layer above the selected layer, sized by fit, centred on x,y. A locked, semi-transparent reference layer to build over: opacity 30-50, locked true.",
    },
    z.strictObject({
      path: imagePath.optional(),
      data: imageData.optional(),
      document_id: docId.optional(),
      fit: z
        .enum(["contain", "cover", "stretch", "none"])
        .default("contain")
        .describe("contain: whole image inside the canvas; cover: fills the canvas, cropped; stretch: exactly the canvas; none: the image's own pixel size"),
      x: z.number().optional().describe("Centre x in px (default: canvas centre)"),
      y: z.number().optional().describe("Centre y in px (default: canvas centre)"),
      name: z.string().min(1).optional(),
      opacity: z.number().min(0).max(100).optional(),
      locked: z.boolean().optional(),
      above: z.number().int().optional().describe("Put it above this layer (default: above the selected layer)"),
    }),
    async (a) => {
      const img = await oneImage(a);
      const { data: _data, ...rest } = a;
      return { ...rest, path: img.path, source_width: img.width, source_height: img.height };
    },
  );

  r.tool(
    "preview",
    {
      title: "Preview",
      description:
        "A picture of a document as composited (or one layer alone). Costs about width x height / 750 tokens, so run review first (no image) and stay small while working: changed shows only the area changed since the last preview, bounds zooms in on small text or edges, several bounds or comps (every saved version) come tiled in one image. final: true once, at the end: the large one (1024 px).",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      document_id: docId.optional(),
      layer_id: z.number().int().optional().describe("Show only this layer"),
      bounds: z.union([region, z.array(region).min(1).max(9)]).optional().describe("[left, top, right, bottom] px, or up to 9 of them"),
      changed: z.boolean().optional(),
      comps: z.boolean().optional(),
      final: z.boolean().optional(),
      max_edge: z.number().int().min(64).max(2048).optional().describe("Longest side px, to go smaller (at most 384; zooms 640, tiled 768, final 1024)"),
    }),
    async (a, signal) => {
      const { document_id, layer_id, changed, comps, max_edge } = a;
      if ([a.bounds, changed, comps].filter(Boolean).length > 1) throw new PsToolError("BAD_ARGS", "Pass only one of bounds, changed and comps.");
      const tiles = Array.isArray(a.bounds?.[0]) ? (a.bounds as number[][]) : undefined;
      let bounds = tiles?.length === 1 ? tiles[0] : (a.bounds as number[] | undefined);
      if (layer_id !== undefined && (comps || (tiles && tiles.length > 1))) throw new PsToolError("BAD_ARGS", "layer_id shows one layer: it can't be combined with comps or several bounds.");
      let note: string | undefined;
      if (changed) {
        bounds = r.changes.area(document_id) ?? undefined;
        if (!bounds) note = "No recorded change since the last preview: this is the whole document.";
      }
      const tiled = comps || (tiles && tiles.length > 1);
      const whole = !bounds && !tiled && layer_id === undefined;
      const most = a.final ? EDGE.final : tiled ? EDGE.tiled : whole ? EDGE.whole : EDGE.zoom;
      const edge = Math.min(max_edge ?? (a.final || tiled || whole ? most : 512), most);
      if ((max_edge ?? 0) > most && !a.final) note = [note, `Shown at ${most} px, the most while working: bounds zooms in on detail, final: true is the large one for the end.`].filter(Boolean).join(" ");
      const { data, ...info } = (await (tiled
        ? r.call("preview_tiles", { document_id, regions: tiles, comps, max_edge: edge }, signal)
        : r.call("preview", { document_id, layer_id, bounds, max_edge: edge }, signal))) as { data: string; [k: string]: unknown };
      if (!layer_id && (changed || !a.bounds)) r.changes.clear(); // a zoom elsewhere doesn't show what changed
      return new WithImages(note ? { ...info, note } : info, [{ data, mimeType: "image/jpeg" }]);
    },
  );

  r.tool(
    "review",
    {
      title: "Review",
      description:
        "Checks the visible design without an image (a few dozen tokens): text cut off, off the canvas, too close to the edge, too small, low in contrast, covered or overlapping; uneven gaps, near-miss alignment, too many fonts. Run it after building and fix what matters. It can't judge taste: finish with one preview.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({ document_id: docId.optional() }),
    async (a, signal) => {
      const got = (await r.call("review_layers", a, signal)) as ReviewInput;
      const px = (await r.call("thumbnail_pixels", { document_id: a.document_id, size: 512 }, signal)) as { data: string; width: number; height: number; components: number };
      return review({ ...got, thumb: { ...px, data: new Uint8Array(Buffer.from(px.data, "base64")) } });
    },
  );
}
