// guide: which tool does each job, their arguments and recipes. Needs no Photoshop.
import * as z from "zod/v4";
import { PsToolError } from "../errors.ts";
import { guideText, TOPICS, type Topic } from "../guide.ts";
import { suggest } from "../suggest.ts";
import { PlainText, type ToolRegistry } from "./registry.ts";

export function registerGuideTool(r: ToolRegistry): void {
  r.tool(
    "guide",
    {
      title: "Guide",
      description: "Which tool does each job (map, the default), recipes by topic, and any tool's exact arguments (tools), to use in batch. Needs no Photoshop.",
      readOnly: true,
      idempotent: true,
    },
    z.strictObject({
      topics: z.array(z.enum(TOPICS)).min(1).optional(),
      tools: z.array(z.string()).min(1).optional().describe("Tool names"),
    }),
    async (a) => {
      const tools = [...new Set(a.tools ?? [])].map((n) => {
        const spec = r.specs.get(n);
        if (!spec) throw new PsToolError("NOT_FOUND", `No tool ${n}.`, `${suggest(n, r.names) ? `Did you mean ${suggest(n, r.names)}? ` : ""}guide lists every tool.`);
        return { name: n, ...spec };
      });
      return new PlainText(guideText([...new Set<Topic>(a.topics ?? (tools.length ? [] : ["map"]))], tools));
    },
  );
}
