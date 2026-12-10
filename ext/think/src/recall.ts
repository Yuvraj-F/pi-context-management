/**
 * The `recall` tool: read-only access to the snippets the thinker saved (src/snippets.ts). It is
 * registered once at startup (a byte-stable tool list, like the memory extension's) and REFUSED in
 * code when the thinker is off — registration never changes, so the model's tool declarations stay
 * cache-friendly. Pure factory (no pi imports); index.ts wires it.
 */

import { runSlug, searchSnippets, snippetsRoot, textOfResult } from "./snippets.ts";

const RECALL_TOOL_NAME = "recall";

function createRecallTool(isEnabled: (cwd: string) => boolean) {
	return {
		name: RECALL_TOOL_NAME,
		label: "Recall",
		description:
			"Read-only search over the verbatim tool results the thinker dropped from context (saved under .pi/think/snippets/<runId>/). Without a query it lists the saved runs. Use it before re-reading files or re-running commands: earlier runs in this session may already have the answer. Refused while the thinker is off.",
		promptSnippet: "Search tool results dropped from context by the thinker (.pi/think/snippets/).",
		parameters: {
			type: "object",
			properties: {
				query: { type: "string", description: "Case-insensitive substring to find in the saved snippets (optional: without it, the runs are listed)." },
				run: { type: "string", description: "Restrict the search to one run id, as shown in the thinker run ledger." },
			},
		} as any,
		async execute(_id: string, params: any, _signal: unknown, _onUpdate: unknown, ctx: any) {
			// pi's TUI renders tool results via result.content.filter(...) with no guard: a bare string
			// return crashes pi. Always return the wrapped AgentToolResult shape (same as memory tools).
			const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
			const cwd = ctx?.cwd;
			if (typeof cwd !== "string") return text("recall: no project directory in the tool context.");
			if (!isEnabled(cwd)) return text("recall: refused — the thinker is off for this project, so no snippets are being captured. Re-read what you need directly; `/think on` enables capture.");
			return text(searchSnippets(snippetsRoot(cwd), String(params?.query ?? ""), typeof params?.run === "string" && params.run.trim() ? params.run.trim() : undefined));
		},
	};
}

export { RECALL_TOOL_NAME, createRecallTool, runSlug, textOfResult };

/** The prompt sentences describing recall — owned here so the model is only told about it while it is active. */
export const RECALL_PROMPT_NOTE = "- Their full verbatim tool results are saved under .pi/think/snippets/<runId>/ — use the `recall` tool (or read those files) to search them before re-reading files or re-running commands.";
