// What the guide tool serves. Clients like Claude Code show a model only tool names until it loads each definition, so
// this is the one place it can learn every tool cheaply: a map, compact signatures made from the real schemas (enough to
// run any tool through batch without loading its definition), and recipes.
// test/guide.test.ts keeps it true: the map names exactly the registered tools, every example passes the schemas.
import * as z from "zod/v4";
import { slimSchema } from "./slim.ts";
import { BLEND_MODES } from "./tools/schemas.ts";

type Json = Record<string, any>;

export const TOOL_MAP: Array<[area: string, rows: Array<[tool: string, use: string]>]> = [
  ["Start", [
    ["guide", "this map, signatures (tools) and recipes (topics)"],
    ["batch", "several steps in one call: the normal way to build"],
    ["get_document", "open documents and the active one's layers (ids, kinds, bounds)"],
    ["preview", "see the document, one layer, or zoom in on a region"],
  ]],
  ["Documents", [
    ["create_document", "new document"],
    ["open_image", "an image file as its own document"],
    ["place_image", "an image as a layer, fitted to the canvas"],
    ["canvas", "crop, resize, trim, rotate, flatten, save or close the document"],
    ["comps", "versions of a design in one document (layer comps)"],
    ["export", "save PNG / JPEG / PSD / GIF"],
    ["history", "undo, redo, go to a state"],
  ]],
  ["Layers", [
    ["set_text", "make or change text: a line, a wrapping paragraph (box), curved (warp)"],
    ["find_fonts", "PostScript names for set_text (never guess one)"],
    ["add_fill", "solid or gradient layer, whole canvas or a shape (backgrounds, bars, cards, glows)"],
    ["set_layer", "move, scale, rotate, opacity, blend, clip, lock, order, rename"],
    ["layer_ops", "new, duplicate, delete, group, merge, rasterize"],
  ]],
  ["Looks and pixels", [
    ["set_style", "layer styles: stroke, shadow, glows, overlays, bevel"],
    ["add_adjustment", "adjustment layer: levels, curves, hue / saturation, gradient map ..."],
    ["apply_filter", "blur, noise, sharpen, high pass ... on pixels"],
    ["select", "selection by shape, subject or layer; turn it into a layer mask"],
    ["sample_colors", "exact colours at points, or a palette (cheaper than a preview to match colours)"],
  ]],
  ["Anything else", [
    ["batch_play", "raw action descriptors, when no tool covers it"],
    ["record_actions", "record what the user does, as descriptors"],
    ["uxp_docs", "Adobe's reference, to check a descriptor or method"],
  ]],
];

/** In the server instructions and the design topic. Sizes relative to the canvas's short side, so they hold for any format. */
export const DESIGN_RULES = `Work like a senior designer. S = the canvas's short side:
- Copy text exactly as given. One focal point; 2 type sizes far apart: headline 10-18% of S, supporting text 3-5%, nothing under 2%; at most 2 font families.
- Margins at least 5% of S; align to shared edges or centres; leave empty space. Social formats: 1080x1350 feed, 1080x1920 story (no text in the top 10% and bottom 20%).
- Depth: backgrounds with a gradient, vignette or light, not flat unless asked; soft shadows (low opacity, large size), never hard boxes; one accent colour, sparingly.
- Text over a photo needs contrast: a gradient fill between photo and text, not a box.
- Stay editable: adjustments, masks, clips and styles rather than merged pixels; name layers.
- Before finishing: preview, and fix overlaps, clipped text, weak contrast and uneven margins.`;

const HOWTO = {
  build: `1. One batch: document, background, images, text, styles, then a preview. Name steps with as, use "$name.id":
  batch {"steps":[{"tool":"create_document","args":{"width":1080,"height":1350,"name":"Poster"}},{"tool":"add_fill","as":"bg","args":{"type":"gradient","colors":[{"color":[0.05,0.07,0.16]},{"color":[0.16,0.1,0.35]}],"angle":60,"name":"BG"}},{"tool":"set_text","as":"title","args":{"text":"Night Market","size":150,"color":[1,1,1],"x":540,"y":520,"name":"Title"}},{"tool":"set_style","args":{"layer_id":"$title.id","drop_shadow":{"opacity":35,"size":40,"distance":10}}},{"tool":"preview"}]}
2. Fix what the preview shows in one more batch, ending with a preview.
3. Export only when asked:
  export {"path":"/absolute/path/poster.png"}
- Shared arguments once, in defaults:
  batch {"defaults":{"set_text":{"size":40,"color":[1,1,1],"x":540}},"steps":[{"tool":"set_text","args":{"text":"Fri 8 pm","y":700}},{"tool":"set_text","args":{"text":"Pier 4","y":760}}]}
- A step failed: the server kept the rest. Send only the fix (or skip: true):
  batch {"resume":{"batch_id":"ab12cd34","step":{"tool":"set_text","args":{"text":"Pier 4","y":760}}}}
- Results show the outcome (ids, bounds, font used): don't re-read to confirm. Text bounds tell you if it fits; change size or x,y from them without a preview.
- Body text: box wraps it; text_hidden in the result means it does not fit:
  set_text {"text":"Street food, vinyl and late trains. Every Friday until the last plate is gone.","size":40,"color":[1,1,1],"box":[140,900,940,1080],"align":"center"}
- Curved text for badges:
  set_text {"text":"EST. 2026","size":60,"warp":{"style":"arc","bend":35}}
- Check small type with a zoom, not a bigger image:
  preview {"bounds":[140,900,940,1080]}
- Versions: change layers, save each as a comp, then export them all:
  batch {"steps":[{"tool":"comps","args":{"op":"save","name":"Dark"}},{"tool":"set_layer","args":{"layer_id":3,"visible":false}},{"tool":"comps","args":{"op":"save","name":"Light"}},{"tool":"comps","args":{"op":"apply","name":"Dark"}},{"tool":"export","args":{"path":"/absolute/path/dark.png"}},{"tool":"comps","args":{"op":"apply","name":"Light"}},{"tool":"export","args":{"path":"/absolute/path/light.png"}}]}
- New layers go above the last one made or changed; pass above to place one elsewhere.
- Undo a whole batch: history undo with steps = the steps that changed something.`,
  photo: `- Cut out the subject (a mask, the pixels stay; unlock a locked layer first):
  select {"shape":"subject","layer_id":12,"contract":1,"feather":1,"mask_layer_id":12}
- Photo inside a shape or text: place it just above, then clip:
  batch {"steps":[{"tool":"place_image","as":"photo","args":{"path":"/absolute/path/photo.jpg","fit":"cover","above":7}},{"tool":"set_layer","args":{"layer_id":"$photo.id","clip":true}}]}
- Grade with adjustment layers; clip: true limits one to the layer below:
  add_adjustment {"type":"curves","points":[[0,12],[64,56],[192,205],[255,250]]}
  add_adjustment {"type":"hue_saturation","saturation":-15}
- Duotone: gradient_map with a dark and a light colour.
  add_adjustment {"type":"gradient_map","colors":[{"color":[0.08,0.05,0.25]},{"color":[1,0.75,0.5]}]}
- Vignette or text contrast: a gradient fill that fades out, multiply:
  add_fill {"type":"gradient","colors":[{"color":[0,0,0],"opacity":80},{"color":[0,0,0],"opacity":0}],"angle":90,"blend":"multiply","name":"Shade"}
- Sharpen: duplicate, high_pass on the copy, blend overlay:
  batch {"steps":[{"tool":"layer_ops","as":"copy","args":{"op":"duplicate","layer_ids":[12]}},{"tool":"apply_filter","args":{"layer_id":"$copy.layers.0.id","filter":"high_pass","radius":2,"rasterize":true}},{"tool":"set_layer","args":{"layer_id":"$copy.layers.0.id","blend":"overlay"}}]}`,
  reference: `Recreating a reference: an image shown in the chat does not reach the server, use its file path.
1. Open it and read its colours (exact, and cheaper than looking):
  batch {"steps":[{"tool":"open_image","as":"ref","args":{"path":"/absolute/path/ref.png"}},{"tool":"sample_colors","args":{"document_id":"$ref.id","palette":6}},{"tool":"preview","args":{"document_id":"$ref.id"}}]}
2. New document at its size with the reference locked on top at 40% to build under, then hide it to compare:
  place_image {"path":"/absolute/path/ref.png","opacity":40,"locked":true,"name":"Reference"}
  set_layer {"layer_id":5,"visible":false}
3. Compare previews at the same max_edge; match positions from bounds, not by eye.`,
  effects: `- Metal / 3D type: gradient overlay, bevel, and a hard shadow as extrusion:
  set_style {"layer_id":7,"gradient_overlay":{"colors":[{"color":[1,0.9,0.5]},{"color":[0.7,0.4,0.1]}],"angle":90},"bevel":{"style":"inner","technique":"chisel","size":8,"depth":200},"drop_shadow":{"color":[0.25,0.12,0.02],"size":0,"spread":100,"distance":14,"opacity":100}}
- Neon: a light text colour with outer_glow in the accent colour:
  set_style {"layer_id":7,"outer_glow":{"color":[0.2,0.8,1],"size":45,"opacity":80,"blend":"screen"}}
- Light spot: an ellipse fill with a large feather, blend screen:
  add_fill {"type":"solid","color":[0.4,0.3,1],"shape":"ellipse","bounds":[200,100,900,800],"feather":180,"blend":"screen","opacity":60}
- Film grain: a 50% grey fill, noise, overlay at low opacity:
  batch {"steps":[{"tool":"add_fill","as":"grain","args":{"type":"solid","color":[0.5,0.5,0.5],"blend":"overlay","opacity":25,"name":"Grain"}},{"tool":"apply_filter","args":{"layer_id":"$grain.id","filter":"add_noise","amount":12,"distribution":"gaussian","monochromatic":true,"rasterize":true}}]}
- No tool for it: uxp_docs or record_actions for the descriptor, then batch_play:
  batch_play {"descriptors":[{"_obj":"autoCutout","sampleAllLayers":false}]}`,
} as const;

export const TOPICS = ["map", "build", "photo", "reference", "effects", "design"] as const;
export type Topic = (typeof TOPICS)[number];

/** An example line in a topic: two spaces, a tool name, its JSON arguments. */
export const EXAMPLE = /^ {2}([a-z_]+) (\{.*\})$/;

function typeText(s: Json): string {
  if (Array.isArray(s.enum)) return s.enum.join("|");
  if ("const" in s) return String(s.const);
  if (Array.isArray(s.anyOf)) return s.anyOf.map(typeText).join(" | ");
  const d = typeof s.description === "string" ? s.description : "";
  if (s.type === "array") {
    if (/^\[[a-z,\s]+\]/i.test(d)) return /^\[[a-z,\s]+\]/i.exec(d)![0].replace(/\s/g, "");
    const item = typeText(s.items ?? {});
    if (s.minItems && s.minItems === s.maxItems) return `[${Array(s.minItems).fill(item).join(",")}]`;
    return item.includes("|") && !item.startsWith("{") ? `(${item})[]` : `${item}[]`;
  }
  if (s.properties) return `{${argsText(s)}}`;
  if (/^one of \d+ names/.test(d)) return "blend mode";
  return { integer: "int", number: "num", boolean: "bool", string: "str", object: "obj" }[s.type as string] ?? "any";
}

function argsText(schema: Json): string {
  const required = new Set<string>(schema.required ?? []);
  return Object.entries(schema.properties as Json)
    .filter(([k]) => k !== "document_id")
    .map(([k, v]) => `${k}${required.has(k) ? "" : "?"}: ${typeText(v as Json)}${(v as Json).default !== undefined ? `=${JSON.stringify((v as Json).default)}` : ""}`)
    .join(", ");
}

/** One line per tool, from its real schema: `set_layer(layer_id: int, name?: str, ...)`. */
export function signature(name: string, schema: z.ZodObject): string {
  return `${name}(${argsText(slimSchema(z.toJSONSchema(schema, { io: "input" })) as Json)})`;
}

const mapText = () =>
  `Every tool by job. Call this with tools: [names] for exact arguments (then use them in batch), or topics: build (the normal flow, read it first), photo (cut-outs, clips, grading), reference (recreating an image), effects (metal, neon, light, grain), design (rules).\n${TOOL_MAP.map(([area, rows]) => `${area}:\n${rows.map(([t, use]) => `- ${t}: ${use}`).join("\n")}`).join("\n")}`;

export function topicText(t: Topic): string {
  return t === "map" ? mapText() : t === "design" ? DESIGN_RULES : HOWTO[t];
}

export function guideText(topics: readonly Topic[], tools: ReadonlyArray<{ name: string; schema: z.ZodObject; description: string }>): string {
  const parts = topics.map((t) => `# ${t}\n${topicText(t)}`);
  if (tools.length) {
    const lines = tools.map((t) => `${signature(t.name, t.schema)}\n  ${t.description}`);
    const blends = lines.some((l) => l.includes("blend mode")) ? `\nBlend modes: ${BLEND_MODES.join(", ")}.` : "";
    parts.push(`# arguments\nMost also take document_id (default: the active document).\n${lines.join("\n")}${blends}`);
  }
  return parts.join("\n\n");
}
