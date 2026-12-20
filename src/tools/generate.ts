// generate: Photoshop's own generative AI, for what the other tools can't do (the rule: edit, and generate only
// when the user says so, never for text). It spends the user's Adobe credits, so the schema itself asks for their yes:
// a call (or a whole batch) without it is refused before anything runs. Every result says what it cost.
import * as z from "zod/v4";
import { GENERATE_TIMEOUT_MS } from "../config.ts";
import { PsToolError, toErrorBody } from "../errors.ts";
import type { ToolRegistry } from "./registry.ts";
import { docId } from "./schemas.ts";

/** Credits per generation [least, most], from Photoshop 28.1's own labels and Adobe's credits FAQ (December 2026).
 * Photoshop gives plugins neither the real cost nor the balance. */
export const CREDITS = { fill: [1, 1], expand: [1, 1], image: [1, 1], harmonize: [5, 5], upscale: [5, 10], variation: [0, 0] } as const;

/** Which ops take an argument: a wrong one is caught before a credit is spent. */
const FOR: Record<string, string[]> = {
  prompt: ["fill", "expand", "image"],
  bounds: ["fill", "expand"],
  layer_id: ["fill", "expand", "image", "harmonize", "variation"],
  scale: ["upscale"],
  pick: ["variation"],
};

const range = ([a, b]: readonly number[]) => (a === b ? String(a) : `${a}-${b}`);

export function registerGenerateTool(r: ToolRegistry): void {
  const spent = [0, 0];
  r.tool(
    "generate",
    {
      title: "Generate",
      description:
        `Photoshop's own generative AI: only when the user says to generate. Otherwise edit: a real photo (theirs, or one you find or ask for), a reference, and the other tools (select, mask, paint remove / heal / clone, adjustments, camera_raw). If those can't do it, e.g. a different animal in the photo, picture past its edge, a photo too poor in quality, say so and let the user decide. Never for text, lettering, logos or layout: set_text and add_shape. It spends credits of the user's Adobe account: say what you will make and what it costs, get their yes, then call; afterwards tell them credits and the session's total from the result. fill (${range(CREDITS.fill)} credit): makes prompt inside bounds (or the selection), in the photo's light; without prompt it removes what is there (small things: paint remove, free). expand (${range(CREDITS.expand)}): more picture around the canvas, e.g. a square photo to a story. image (${range(CREDITS.image)}): a new picture from prompt, filling the canvas; only if the user wants a generated one. harmonize (${range(CREDITS.harmonize)}): matches a cut-out (layer_id) to the layers below it (colour, light, shadow). upscale (${range(CREDITS.upscale)}): the whole picture larger and finer, flattened into a new document. variation (free): fill, expand and image make 3 results each; see them with preview variations, choose with pick instead of generating again.`,
      destructive: false,
      openWorld: true,
    },
    z
      .strictObject({
        document_id: docId.optional(),
        op: z.enum(["fill", "expand", "image", "harmonize", "upscale", "variation"]),
        credits_ok: z.boolean().optional().describe("true: the user said yes to this generation (all but variation)"),
        layer_id: z.number().int().optional().describe("harmonize: the cut-out; variation: the generated layer; else goes above it and sees only it and below (default: the photo there)"),
        prompt: z.string().min(1).max(1000).optional().describe("What to see there, not an instruction: \"red vintage car\""),
        bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional().describe("[left, top, right, bottom]; expand: the new canvas around the old, e.g. [0, -285, 1080, 1635]"),
        scale: z.union([z.literal(2), z.literal(4)]).optional().describe("Default 2"),
        pick: z.number().int().min(1).max(3).optional(),
      })
      .refine((a) => a.op === "variation" || a.credits_ok === true, {
        path: ["credits_ok"],
        error: "this spends credits of the user's Adobe account. Tell them what it will make and what it costs, and pass true only after they said yes",
      }),
    async (a, signal) => {
      for (const [key, ops] of Object.entries(FOR)) {
        if (a[key as keyof typeof a] !== undefined && !ops.includes(a.op)) throw new PsToolError("BAD_ARGS", `${key} is for ${ops.join(" / ")}, not ${a.op}.`, "Nothing was generated.");
      }
      const { credits_ok: _ok, ...args } = a;
      const cost = CREDITS[a.op];
      try {
        const out = (await r.call("generate", args, signal, GENERATE_TIMEOUT_MS)) as Record<string, unknown>;
        if (!cost[1]) return out;
        spent[0] += cost[0];
        spent[1] += cost[1];
        return { ...out, credits: range(cost), session_credits: range(spent) };
      } catch (e) {
        if (toErrorBody(e).code === "TIMEOUT") spent[1] += cost[1]; // Adobe may have made it
        throw e;
      }
    },
  );
}
