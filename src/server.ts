// createServer(bridge): one McpServer with every tool registered.
import { McpServer } from "@modelcontextprotocol/server";
import type { Bridge } from "./bridge.ts";
import { VERSION } from "./config.ts";
import { adaptToolHandlers } from "./slim.ts";
import { DESIGN_RULES } from "./guide.ts";
import { registerActionTools } from "./tools/actions.ts";
import { registerBatchTool } from "./tools/batch.ts";
import { registerDocsTools } from "./tools/docs.ts";
import { registerDocumentTools } from "./tools/document.ts";
import { registerEditTools } from "./tools/edit.ts";
import { registerGenerateTool } from "./tools/generate.ts";
import { registerGuideTool } from "./tools/guide.ts";
import { registerLayerTools } from "./tools/layers.ts";
import { registerLookTools } from "./tools/looks.ts";
import { registerRetouchTools } from "./tools/retouch.ts";
import { ToolRegistry } from "./tools/registry.ts";

/** Claude Code shows a model at most 4,096 characters of this (test/guide.test.ts checks the length). */
export const SERVER_INSTRUCTIONS = `Controls a live Adobe Photoshop through its MCP panel (Plugins > Photoshop MCP).
First call guide with topics ["map","build"] (no Photoshop needed): which tool does each job, with checked examples; guide tools: [names] gives exact arguments. Then get_document: the active document's layers (ids, kinds, bounds).
Work fast: put steps in one batch ("$title.id" uses an earlier step's result) ending with review (no image) and one preview; after an edit, preview changed: true shows only that area; final: true (large) once, at the end; make independent calls together. Results already show the outcome (ids, bounds, font used), so don't re-read or preview to confirm a move, a size or a wording: look when a photo, cut-out, colour or effect changed.
Units: pixels, x right and y down from the canvas's top-left; opacity 0-100; colours [r,g,b] 0-1. Layers and documents by numeric id; document_id defaults to the active document. Unknown arguments are rejected. Results leave out defaults.
Stacking: a new layer goes above the selected layer, which is the last one made or changed (moving a layer down keeps it selected); pass above: <layer id> to place it.
An image shown in the chat does not reach this server: use its file path (or base64 data). To recreate one, read guide topic reference.
${DESIGN_RULES}
Edit, don't generate: do the work with the editing tools, on a real photo (the user's, or one you find or ask them for) and a reference. generate (AI, spends the user's credits) is only for when the user says to generate; if nothing else can do the job, tell them and let them decide. Never for text.
Errors are {error:{code,message,hint}}: follow the hint. batch_play is a last resort, only for what no tool covers.`;

export function createServer(bridge: Bridge): { server: McpServer; tools: string[] } {
  const server = new McpServer({ name: "photoshop-mcp", version: VERSION }, { instructions: SERVER_INSTRUCTIONS });
  const r = new ToolRegistry(server, bridge);
  adaptToolHandlers(server, (tool) => Object.keys(r.specs.get(tool)?.schema.shape ?? {}));
  registerGuideTool(r);
  registerBatchTool(r);
  registerDocumentTools(r);
  registerActionTools(r);
  registerEditTools(r);
  registerLayerTools(r);
  registerLookTools(r);
  registerRetouchTools(r);
  registerGenerateTool(r);
  registerDocsTools(r);
  return { server, tools: r.names };
}
