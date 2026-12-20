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
    ["get_document", "the active document's layers (ids, kinds, bounds); documents: true lists the open ones"],
    ["review", "find cut-off, tiny, low-contrast, overlapping or misaligned things without an image: run it first"],
    ["preview", "see the document (small while working, final: true at the end), what changed, a zoom, or several views tiled"],
  ]],
  ["Documents", [
    ["create_document", "new document"],
    ["open_image", "an image file as its own document"],
    ["place_image", "an image as a layer, fitted to the canvas"],
    ["canvas", "crop, resize, trim, rotate, flatten, convert (CMYK, profiles), save or close the document"],
    ["comps", "versions of a design in one document (layer comps)"],
    ["export", "save PNG / JPEG / PSD / GIF / TIFF / PDF"],
    ["history", "undo, redo, go to a state"],
  ]],
  ["Layers", [
    ["set_text", "make or change text: a line, a wrapping paragraph (box), curved (warp), words with their own look (styles)"],
    ["find_fonts", "PostScript names for set_text (never guess one)"],
    ["add_fill", "solid or gradient layer, whole canvas or a soft-edged area (backgrounds, glows, shades)"],
    ["add_shape", "crisp vector shapes: cards, buttons, badges, lines, any curve (SVG path)"],
    ["align", "line layers up and space them evenly"],
    ["set_layer", "move, scale, rotate, skew, fit to 4 corners, opacity, blend, Blend If, clip, lock, order, rename"],
    ["layer_ops", "new, duplicate, delete, group, merge, rasterize, smart object, replace its image"],
  ]],
  ["Looks and pixels", [
    ["set_style", "layer styles: stroke, shadow, glows, overlays, bevel"],
    ["add_adjustment", "adjustment layer: levels, curves, hue / saturation, gradient map ..."],
    ["apply_filter", "blur, noise, sharpen ...; camera_raw to develop a photo; liquify"],
    ["select", "selection by shape, subject, sky, colour or layer; turn it into a layer mask (remove a background)"],
    ["mask", "fade, invert, soften, switch, apply or delete a layer's mask"],
    ["paint", "brush or fill an area: colour, erase, hide / reveal, remove an object, clone, heal"],
    ["generate", "only when the user says to generate; edit with the other tools otherwise. Photoshop's AI, spends their Adobe credits: add or remove by prompt, extend a photo, image from text, match a cut-out to its scene, upscale"],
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
- Before finishing: review and fix what it finds, then one preview final: true to judge the look.`;

const HOWTO = {
  build: `1. One batch: document, background, images, text, styles, then review and a preview. Name steps with as, use "$name.id":
  batch {"steps":[{"tool":"create_document","args":{"width":1080,"height":1350,"name":"Poster"}},{"tool":"add_fill","as":"bg","args":{"type":"gradient","colors":[{"color":[0.05,0.07,0.16]},{"color":[0.16,0.1,0.35]}],"angle":60,"name":"BG"}},{"tool":"set_text","as":"title","args":{"text":"Night Market","size":150,"color":[1,1,1],"x":540,"y":520,"name":"Title"}},{"tool":"set_style","args":{"layer_id":"$title.id","drop_shadow":{"opacity":35,"size":40,"distance":10}}},{"tool":"review"},{"tool":"preview"}]}
2. Fix in one more batch, ending with review and only the changed area (a fraction of the tokens):
  preview {"changed":true}
3. When review is clean, one large look:
  preview {"final":true}
4. Export only when asked:
  export {"path":"/absolute/path/poster.png"}
- Shared arguments once, in defaults:
  batch {"defaults":{"set_text":{"size":40,"color":[1,1,1],"x":540}},"steps":[{"tool":"set_text","args":{"text":"Fri 8 pm","y":700}},{"tool":"set_text","args":{"text":"Pier 4","y":760}}]}
- A step failed: the server kept the rest. Send only the fix (or skip: true):
  batch {"resume":{"batch_id":"ab12cd34","step":{"tool":"set_text","args":{"text":"Pier 4","y":760}}}}
- Results show the outcome (ids, bounds, font used): don't re-read to confirm. Text bounds tell you if it fits; change size or x,y from them without a preview.
- Body text: box wraps it; text_hidden in the result means it does not fit:
  set_text {"text":"Street food, vinyl and late trains. Every Friday until the last plate is gone.","size":40,"color":[1,1,1],"box":[140,900,940,1080],"align":"center"}
- One word bolder, larger or in the accent colour:
  set_text {"text":"big SALE now","font":"HelveticaNeue","size":60,"styles":[{"text":"SALE","font":"HelveticaNeue-Bold","size":120,"color":[1,0.3,0.2]}]}
- Curved text for badges:
  set_text {"text":"EST. 2026","size":60,"warp":{"style":"arc","bend":35}}
- Check small type with a zoom, not a bigger image; several zooms in one:
  preview {"bounds":[[140,900,940,1080],[390,1180,690,1270]]}
- Versions: change layers, save each as a comp, then export them all:
  batch {"steps":[{"tool":"comps","args":{"op":"save","name":"Dark"}},{"tool":"set_layer","args":{"layer_id":3,"visible":false}},{"tool":"comps","args":{"op":"save","name":"Light"}},{"tool":"comps","args":{"op":"apply","name":"Dark"}},{"tool":"export","args":{"path":"/absolute/path/dark.png"}},{"tool":"comps","args":{"op":"apply","name":"Light"}},{"tool":"export","args":{"path":"/absolute/path/light.png"}}]}
- Compare the saved versions side by side, in one image:
  preview {"comps":true}
- New layers go above the last one made or changed; pass above to place one elsewhere.
- Undo a whole batch: history undo with steps = the steps that changed something.`,
  photo: `- Cut out a person or object: place the photo, select the subject and make it the layer's mask (the pixels stay: fix the edge with paint hide / reveal), then size and place it. Mask first, scale after:
  batch {"steps":[{"tool":"place_image","as":"p","args":{"path":"/absolute/path/photo.jpg","name":"Me"}},{"tool":"select","args":{"shape":"subject","layer_id":"$p.id","contract":1,"feather":1,"mask_layer_id":"$p.id"}},{"tool":"set_layer","args":{"layer_id":"$p.id","scale":80,"x":900,"y":1500}}]}
- If the subject comes out wrong, or is the whole picture: the one thing inside bounds instead:
  select {"shape":"object","layer_id":12,"bounds":[200,900,700,1400],"contract":1,"feather":1,"mask_layer_id":12}
- Text behind something in the photo itself: a copy of the photo above the text, masked to its subject:
  batch {"steps":[{"tool":"set_text","as":"t","args":{"text":"time","size":900,"color":[1,1,1]}},{"tool":"layer_ops","as":"c","args":{"op":"duplicate","layer_ids":[12],"name":"In front"}},{"tool":"set_layer","args":{"layer_id":"$c.layers.0.id","above":"$t.id"}},{"tool":"select","args":{"shape":"subject","layer_id":"$c.layers.0.id","contract":1,"feather":1,"mask_layer_id":"$c.layers.0.id"}}]}
- generate (Photoshop's AI) is only for when the user says to generate, never for text, lettering or layout. First a real photo (theirs, or one you find or ask for), a reference and the tools above; if those can't do it, tell the user and let them decide. It spends the user's Adobe credits: say the cost and ask before every call, tell them the credits after it.
- A cut-out still looks pasted on after clipped curves, hue_saturation and a shadow: the AI gives it the scene's light:
  generate {"op":"harmonize","layer_id":12,"credits_ok":true}
- Something the photo doesn't have, like a different cat (say what is there, not what to do), or something large that paint remove, heal and clone can't take out (no prompt):
  generate {"op":"fill","bounds":[200,300,700,900],"prompt":"red vintage car","credits_ok":true}
- Each fill, expand or image has 3 results for the one price. Show them, then choose (free):
  preview {"variations":15}
  generate {"op":"variation","layer_id":15,"pick":2}
- A photo that must fill a wider or taller format and can't be cropped or scaled to it: the new canvas around the old one:
  generate {"op":"expand","bounds":[0,-420,1080,1500],"credits_ok":true}
- A picture from text alone, only when the user asks for one and has no photo:
  generate {"op":"image","prompt":"steaming chai on a wooden table, morning light","credits_ok":true}
- A photo too small or soft for the design (camera_raw and unsharp_mask first): open_image it and upscale that, not the design (the new document is flattened):
  generate {"op":"upscale","scale":2,"credits_ok":true}
- Photo inside a shape or text: place it just above, then clip:
  batch {"steps":[{"tool":"place_image","as":"photo","args":{"path":"/absolute/path/photo.jpg","fit":"cover","above":7}},{"tool":"set_layer","args":{"layer_id":"$photo.id","clip":true}}]}
- Develop a photo first (smart: true keeps it editable):
  apply_filter {"layer_id":12,"filter":"camera_raw","raw":{"exposure":0.3,"highlights":-40,"shadows":30,"temperature":8,"clarity":10},"smart":true}
- Grade with adjustment layers; clip: true limits one to the layer below:
  add_adjustment {"type":"curves","points":[[0,12],[64,56],[192,205],[255,250]]}
  add_adjustment {"type":"hue_saturation","saturation":-15}
- Duotone: gradient_map with a dark and a light colour.
  add_adjustment {"type":"gradient_map","colors":[{"color":[0.08,0.05,0.25]},{"color":[1,0.75,0.5]}]}
- Vignette or text contrast: a gradient fill that fades out, multiply:
  add_fill {"type":"gradient","colors":[{"color":[0,0,0],"opacity":80},{"color":[0,0,0],"opacity":0}],"angle":90,"blend":"multiply","name":"Shade"}
- Sharpen: duplicate, high_pass on the copy, blend overlay:
  batch {"steps":[{"tool":"layer_ops","as":"copy","args":{"op":"duplicate","layer_ids":[12]}},{"tool":"apply_filter","args":{"layer_id":"$copy.layers.0.id","filter":"high_pass","radius":2,"rasterize":true}},{"tool":"set_layer","args":{"layer_id":"$copy.layers.0.id","blend":"overlay"}}]}`,
  retouch: `- Remove an object, blemish or watermark of your own: on a copy of the photo, an area a bit larger than it:
  batch {"steps":[{"tool":"layer_ops","as":"copy","args":{"op":"duplicate","layer_ids":[12],"name":"Retouch"}},{"tool":"paint","args":{"layer_id":"$copy.layers.0.id","op":"remove","area":"ellipse","bounds":[420,300,520,390],"rasterize":true}},{"tool":"preview","args":{"bounds":[320,200,620,490]}}]}
- Blemishes and stray marks where remove smears: heal from clean skin, sky or wall close by (clone copies without matching):
  paint {"layer_id":12,"op":"heal","area":"ellipse","bounds":[420,300,450,330],"from":[480,315]}
- Fade a photo into the background (visible at from, gone at to):
  mask {"layer_id":12,"op":"gradient","from":[540,700],"to":[540,1100]}
- Clean a cut-out's edge: hide or bring back parts with soft strokes; nothing is lost:
  paint {"layer_id":12,"op":"hide","area":"stroke","points":[[300,420],[340,480],[360,560]],"size":40}
  mask {"layer_id":12,"op":"set","feather":1.5}
- Dodge and burn: a soft_light layer, white strokes brighten and black ones darken, at low opacity:
  batch {"steps":[{"tool":"layer_ops","as":"db","args":{"op":"new_layer","name":"Dodge & burn","above":12}},{"tool":"set_layer","args":{"layer_id":"$db.id","blend":"soft_light","clip":true}},{"tool":"paint","args":{"layer_id":"$db.id","op":"paint","area":"stroke","points":[[500,300],[560,340]],"size":120,"feather":50,"color":[1,1,1],"opacity":25}}]}
- Change one colour: select it, then add the adjustment (a selection becomes the new layer's mask):
  batch {"steps":[{"tool":"select","args":{"shape":"color","color":[0.8,0.1,0.1],"fuzziness":60,"feather":1}},{"tool":"add_adjustment","args":{"type":"hue_saturation","hue":120}},{"tool":"select","args":{"shape":"none"}}]}
- Replace the sky: select sky on the photo, mask it, invert the mask, put the new sky below.
- Drop a texture's darks (light leaks, smoke, snow): blend screen, or Blend If:
  set_layer {"layer_id":9,"blend_if":{"this":[30,90,255,255]}}
- Filters that stay editable: smart: true:
  apply_filter {"layer_id":12,"filter":"gaussian_blur","radius":8,"smart":true}`,
  layout: `- Button or card: a shape with its text centred on it (same x,y as the shape's centre):
  batch {"steps":[{"tool":"add_shape","as":"btn","args":{"type":"rect","bounds":[390,1100,690,1190],"radius":45,"color":[1,0.45,0.2],"name":"Button"}},{"tool":"set_style","args":{"layer_id":"$btn.id","drop_shadow":{"opacity":30,"size":24,"distance":8}}},{"tool":"set_text","args":{"text":"Book now","size":38,"color":[1,1,1],"x":540,"y":1145}}]}
- Row of cards with equal gaps, centred on the canvas:
  align {"layer_ids":[4,5,6],"distribute":"horizontal","gap":32,"y":"middle"}
- Left-align a text stack to a 72 px margin:
  align {"layer_ids":[7,8,9],"x":"left","margin":72}
- Waves and blobs: SVG path data in canvas px. Icons: any path with bounds, fitted inside in proportion (an inner subpath is a hole):
  add_shape {"type":"path","d":"M0 1150C270 1050 810 1250 1080 1130V1350H0Z","color":[0.2,0.5,0.9]}
  add_shape {"type":"path","d":"M50 0a50 50 0 1 1 0 100a50 50 0 1 1 0-100zM50 25a25 25 0 1 0 0 50a25 25 0 1 0 0-50z","bounds":[80,80,200,200],"color":[1,1,1]}
- For print, when the design is done: convert, then a PDF or TIFF:
  batch {"steps":[{"tool":"canvas","args":{"op":"convert","mode":"cmyk"}},{"tool":"export","args":{"path":"/absolute/path/poster.pdf"}}]}
- Divider:
  add_shape {"type":"line","points":[[72,900],[1008,900]],"width":2,"color":[1,1,1],"opacity":40}
- Mockup on a screen or wall: place the design above the photo, then fit it to the four corners (multiply or a little less opacity beds it in):
  batch {"steps":[{"tool":"place_image","as":"ui","args":{"path":"/absolute/path/screen.png","name":"Screen"}},{"tool":"set_layer","args":{"layer_id":"$ui.id","corners":[[412,220],[868,260],[850,930],[420,980]],"rasterize":true}}]}
- A mockup PSD with smart objects: swap the design in place:
  layer_ops {"op":"replace_contents","layer_ids":[14],"path":"/absolute/path/design.png"}`,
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

export const TOPICS = ["map", "build", "photo", "retouch", "layout", "reference", "effects", "design"] as const;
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
  `Every tool by job. Call this with tools: [names] for exact arguments (then use them in batch), or topics: build (the normal flow, read it first), photo (cut-outs, clips, grading, AI), retouch (remove objects, fades, dodge and burn), layout (cards, buttons, mockups), reference (recreating an image), effects (metal, neon, light, grain), design (rules).\n${TOOL_MAP.map(([area, rows]) => `${area}:\n${rows.map(([t, use]) => `- ${t}: ${use}`).join("\n")}`).join("\n")}`;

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
