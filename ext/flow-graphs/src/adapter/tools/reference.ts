/** graph_reference: the capability reference (generated once at build time, see src/reference-gen.ts). */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { GRAPH_REFERENCE } from "../../core/reference.ts";
import { text } from "../runtime.ts";

export function registerReferenceTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "graph_reference",
    label: "Graph Reference",
    description:
      "Capability reference for improving how you work: the workflow graph format (node types, fields, what each can and cannot do), the run records to learn from, and ALL the improvement methods (graph edit, AGENTS.md/README, memory, project scripts, harness changes) with what each does and its limits. Read it before proposing any improvement.",
    parameters: { type: "object", properties: {}, required: [] },
    executionMode: "sequential",
    async execute() {
      return text(GRAPH_REFERENCE);
    },
  } as any);
}
