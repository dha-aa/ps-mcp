// Text: set_text creates a text layer (no layer_id) or edits one; find_fonts looks up PostScript names.

const CAPS = { normal: "NORMAL", all: "ALLCAPS", small: "SMALLCAPS" } as const;
const ALIGN = { left: "LEFT", center: "CENTER", right: "RIGHT" } as const;

function solidColor(c: number[]): PsSolidColor {
  const s = new ps.app.SolidColor();
  s.rgb.red = Math.round(c[0] * 255);
  s.rgb.green = Math.round(c[1] * 255);
  s.rgb.blue = Math.round(c[2] * 255);
  return s;
}

function rgb01(c: { red: number; green: number; blue: number } | undefined): number[] | undefined {
  return c ? [round(c.red / 255, 1000), round(c.green / 255, 1000), round(c.blue / 255, 1000)] : undefined;
}

function textInfo(layer: PsLayer): Record<string, unknown> {
  const t = layer.textItem;
  const cs = t.characterStyle;
  return {
    layer: { id: layer.id, name: layer.name },
    bounds: box(layer.bounds),
    font: cs.font,
    size: round(cs.size),
    color: rgb01(cs.color && cs.color.rgb),
  };
}

const WARPS = { none: "None", arc: "Arc", arc_lower: "ArcLower", arc_upper: "ArcUpper", arch: "Arch", bulge: "Bulge", shell_lower: "ShellLower", shell_upper: "ShellUpper",
  flag: "Flag", wave: "Wave", fish: "Fish", rise: "Rise", fisheye: "Fisheye", inflate: "Inflate", squeeze: "Squeeze", twist: "Twist" } as const;

/** Changes the selected text layer's textKey (text boxes and warps have no working DOM call). */
async function setTextKey(to: Record<string, unknown>): Promise<void> {
  await play([{ _obj: "set", _target: [{ _ref: "textLayer", _enum: "ordinal", _value: "targetEnum" }], to: { _obj: "textLayer", ...to } }], "set_text");
}

async function getTextKey(layer: PsLayer): Promise<Record<string, any>> {
  const r = await play([{ _obj: "get", _target: [{ _ref: "property", _property: "textKey" }, { _ref: "layer", _id: layer.id }] }], "set_text");
  return r[0].textKey;
}

/** A text box's frame. Photoshop measures it in points from textClickPoint, its top-left corner. */
const boxShape = (w: number, h: number) => [
  { _obj: "textShape", char: { _enum: "char", _value: "box" }, orientation: { _enum: "orientation", _value: "horizontal" }, bounds: { _obj: "rectangle", top: 0, left: 0, bottom: h, right: w } },
];

/** Photoshop hides the lines that don't fit a text box without a word: measure the text in a much taller box
 * (then put the real one back) and report what is hidden, which the model could only guess from a preview. */
async function hiddenText(doc: PsDocument, layer: PsLayer): Promise<Record<string, unknown> | undefined> {
  const k = await getTextKey(layer);
  const shape = k.textShape && k.textShape[0];
  if (!shape || shape.char._value !== "box") return undefined;
  const { right, left, bottom, top } = shape.bounds;
  const bottomOf = (t: Record<string, any>): number => t.boundingBox.bottom._value;
  await setTextKey({ textClickPoint: k.textClickPoint, textShape: boxShape(right - left, (bottom - top) * 20 + 2000) });
  const needs = bottomOf(await getTextKey(layer));
  await setTextKey({ textClickPoint: k.textClickPoint, textShape: boxShape(right - left, bottom - top) });
  if (needs <= bottomOf(k) + 0.5) return undefined;
  const px = (pt: number) => Math.ceil((pt * doc.resolution) / 72);
  return { text_height: px(needs), box_height: px(bottom - top), hint: "The text does not fit: its last lines are hidden. Use a taller or wider box, or a smaller size." };
}

interface StyleRange {
  from: number;
  to: number;
  textStyle: Record<string, any>;
}

/** Gives parts of a text their own look: each style applies to every place its text occurs. Returns fonts not installed. */
async function stylePartsOf(layer: PsLayer, styles: Args[]): Promise<string[]> {
  const key = await getTextKey(layer);
  const whole = String(key.textKey);
  // Photoshop keeps point sizes; ours are the DOM's, so scale by what the first characters have in both.
  const unit = key.textStyleRange[0].textStyle.size._value / layer.textItem.characterStyle.size;
  let ranges: StyleRange[] = key.textStyleRange.map((r: StyleRange) => ({ from: r.from, to: r.to, textStyle: r.textStyle }));
  for (const s of styles) {
    const part = String(s.text).replace(/\r?\n/g, "\r");
    const hits: number[] = [];
    for (let i = whole.indexOf(part); i >= 0; i = whole.indexOf(part, i + part.length)) hits.push(i);
    if (!hits.length) fail("NOT_FOUND", `styles: "${s.text}" is not in the text "${whole.replace(/\r/g, "\n").trim()}".`, "Copy the part exactly, capitals included.");
    const change: Record<string, unknown> = {};
    if (s.font !== undefined) change.fontPostScriptName = s.font;
    if (s.size !== undefined) change.size = { _unit: "pointsUnit", _value: s.size * unit };
    if (s.color) change.color = rgbDesc(s.color);
    if (s.tracking !== undefined) change.tracking = s.tracking;
    if (s.baseline !== undefined) change.baselineShift = { _unit: "pointsUnit", _value: s.baseline * unit };
    if (s.strike !== undefined) change.strikethrough = { _enum: "strikethrough", _value: s.strike ? "xHeightStrikethroughOn" : "strikethroughOff" };
    for (const at of hits) {
      const end = at + part.length;
      ranges = ranges.flatMap((r) => {
        if (r.to <= at || r.from >= end) return [r];
        const mine = { ...r.textStyle, ...change };
        // What Photoshop worked out for the old font and size would win over the new ones.
        for (const k of Object.keys(mine)) if (/^implied/.test(k) || (s.font !== undefined && /^font(Name|StyleName|Script|Technology|Available)$/.test(k))) delete mine[k];
        return [
          { from: r.from, to: Math.max(r.from, at), textStyle: r.textStyle },
          { from: Math.max(r.from, at), to: Math.min(r.to, end), textStyle: mine },
          { from: Math.min(r.to, end), to: r.to, textStyle: r.textStyle },
        ].filter((x) => x.to > x.from);
      });
    }
  }
  await setTextKey({ textStyleRange: ranges.map((r) => ({ _obj: "textStyleRange", ...r })) });
  const used = new Set(((await getTextKey(layer)).textStyleRange as StyleRange[]).map((r) => r.textStyle.fontPostScriptName));
  return styles.map((s) => s.font).filter((f) => f !== undefined && !used.has(f));
}

commands.set_text = async (a) => {
  const doc = findDoc(a.document_id);
  const existing = a.layer_id !== undefined ? findLayer(doc, a.layer_id) : null;
  if (existing && existing.kind !== "text") fail("BAD_ARGS", `Layer ${existing.id} is a ${existing.kind} layer, not text.`, "Omit layer_id to make a new text layer.");
  if (!existing && a.text === undefined) fail("BAD_ARGS", "text is required for a new text layer.");
  if (a.box && (a.x !== undefined || a.y !== undefined)) fail("BAD_ARGS", "Pass box or x,y, not both.", "box already places the text: [left, top, right, bottom].");
  if (a.box && !(a.box[2] > a.box[0] && a.box[3] > a.box[1])) fail("BAD_ARGS", "box must be [left, top, right, bottom] with right > left and bottom > top.");
  const above = !existing && a.above !== undefined ? findLayer(doc, a.above) : null;
  return modal("set_text", doc, async () => {
    activate(doc);
    if (above) doc.activeLayers = [above];
    const contents = a.text === undefined ? undefined : String(a.text).replace(/\r?\n/g, "\r");
    let layer = existing;
    if (!layer) {
      layer = await doc.createTextLayer({
        name: a.name,
        contents: contents!,
        fontName: a.font,
        fontSize: a.size,
        textColor: a.color ? solidColor(a.color) : undefined,
      });
      if (!layer) fail("PS_ERROR", "Photoshop did not create the text layer.");
      // Photoshop ignores createTextLayer's name (it names text after its contents).
      if (a.name !== undefined) layer.name = a.name;
    } else {
      if (contents !== undefined) layer.textItem.contents = contents;
      if (a.name !== undefined) layer.name = a.name;
    }
    // Style after contents: new contents can take the first character's style.
    const t = layer.textItem;
    const cs = t.characterStyle;
    if (existing && a.font !== undefined) cs.font = a.font;
    if (existing && a.size !== undefined) cs.size = a.size;
    if (existing && a.color) cs.color = solidColor(a.color);
    if (a.tracking !== undefined) cs.tracking = a.tracking;
    if (a.leading !== undefined) {
      cs.useAutoLeading = false;
      cs.leading = a.leading;
    }
    if (a.caps !== undefined) cs.capitalization = ps.constants.TextCase[CAPS[a.caps as keyof typeof CAPS]];
    if (a.faux_bold !== undefined) cs.fauxBold = a.faux_bold === true;
    if (a.faux_italic !== undefined) cs.fauxItalic = a.faux_italic === true;
    if (a.align !== undefined) t.paragraphStyle.justification = ps.constants.Justification[ALIGN[a.align as keyof typeof ALIGN]];
    if (a.box || a.warp || a.styles || existing) selectLayer(doc, layer);
    const noFont = a.styles ? await stylePartsOf(layer, a.styles) : [];
    if (a.box) {
      const [l, tp, r, b] = a.box as number[];
      const pt = 72 / doc.resolution;
      const pct = (v: number) => ({ _unit: "percentUnit", _value: v * 100 });
      await setTextKey({ textClickPoint: { _obj: "paint", horizontal: pct(l / doc.width), vertical: pct(tp / doc.height) }, textShape: boxShape((r - l) * pt, (b - tp) * pt) });
    }
    const hidden = a.box || existing ? await hiddenText(doc, layer) : undefined;
    if (a.warp) {
      const style = WARPS[a.warp.style as keyof typeof WARPS];
      await setTextKey({
        warp: { _obj: "warp", warpStyle: { _enum: "warpStyle", _value: "warp" + style }, warpValue: style === "None" ? 0 : a.warp.bend ?? 50, warpPerspective: a.warp.horizontal ?? 0, warpPerspectiveOther: a.warp.vertical ?? 0, warpRotate: { _enum: "orientation", _value: "horizontal" } },
      });
    }
    const x = a.box ? undefined : a.x ?? (existing ? undefined : doc.width / 2);
    const y = a.box ? undefined : a.y ?? (existing ? undefined : doc.height / 2);
    await centreAt(layer, x, y);
    const out = textInfo(layer);
    if (hidden) out.text_hidden = hidden;
    // A missing font is silently replaced: say so, the model can't see it otherwise.
    if (a.font !== undefined && out.font !== a.font) out.font_substituted = `${a.font} is not installed; Photoshop used ${out.font}. find_fonts lists installed fonts.`;
    else if (noFont.length) out.font_substituted = `${noFont.join(", ")} not installed; Photoshop used another. find_fonts lists installed fonts.`;
    return out;
  });
};

commands.find_fonts = async (a) => {
  const q = String(a.query || "").toLowerCase();
  const all = Array.from(ps.app.fonts);
  const hits = all.filter((f) => !q || f.name.toLowerCase().indexOf(q) >= 0 || f.postScriptName.toLowerCase().indexOf(q) >= 0 || f.family.toLowerCase().indexOf(q) >= 0);
  const limit = a.limit ?? 30;
  return {
    total: hits.length,
    fonts: hits.slice(0, limit).map((f) => ({ postscript: f.postScriptName, family: f.family, style: f.style })),
  };
};
