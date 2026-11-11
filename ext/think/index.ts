/**
 * Thinker (context_edit) — work happens in the MAIN session and streams like
 * normal chat. When a run finishes, everything except the final answer is
 * removed from the MODEL's context with persisted `context_edit` entries.
 *
 * Why context_edit (not the `context` hook): pi's footer %, compaction
 * thresholds and the compaction summariser all read the session *projection*,
 * which honours `context_edit` entries. A `context`-hook rewrite is per-request
 * and in-memory only, so those would keep seeing the raw transcript.
 *
 * Flow:
 *   - before_agent_start: while enabled, append rules telling the agent that its
 *     final message is the only thing it will remember, so it must be complete
 *     and self-contained.
 *   - turn_end: for each LLM turn that is NOT a final answer (it called tools),
 *     remember the entry IDs of the assistant message and its tool results.
 *     When a turn IS a final answer (stopReason "stop", text, no tool calls),
 *     return one `context_edit {replacement: null}` per remembered ID. The UI and
 *     session file keep everything; only future model context shrinks.
 *
 * No report tool, no child process, no extra LLM request. If a run is aborted
 * or errors, nothing is collapsed and the pending IDs wait for the next
 * successful final answer.
 *
 * Commands: /think [on|off]   Env: PI_THINKER=1 enables; PI_THINKER_VERBOSE=1
 * shows a notice with the number of entries collapsed.
 *
 * Replaces index.ts / index.native.ts — don't load them together.
 */

import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const THINKER_RULES = `

## Thinker mode (ON)
Work exactly as you normally would: use tools and narrate progress as you go.
Your FINAL message of each request (the one with no tool calls) is the only part of the work you will remember afterwards: once you finish, all earlier tool calls, tool results and intermediate messages are dropped from your context.
So make the final message a complete, self-contained answer. Include every fact, file path, decision, command result and caveat that later turns will need, and do not refer to "above" or to earlier messages.
`;

function envBool(name: string, fallback: boolean): boolean {
	const v = process.env[name];
	if (v === undefined || v === "") return fallback;
	return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function thinkerDir(cwd: string): string {
	return join(cwd, ".pi", "think");
}
function thinkerEnabled(cwd: string): boolean {
	return envBool("PI_THINKER", false) || existsSync(join(thinkerDir(cwd), "enabled"));
}

/** A completed assistant turn with text and no tool calls = the run's answer. */
function isFinalAnswer(msg: any): boolean {
	if (msg?.role !== "assistant" || msg.stopReason !== "stop" || !Array.isArray(msg.content)) return false;
	const hasTool = msg.content.some((b: any) => b?.type === "toolCall");
	const hasText = msg.content.some((b: any) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== "");
	return !hasTool && hasText;
}

export default function (pi: ExtensionAPI) {
	// Entry IDs (assistant messages + tool results) of tool-using turns since the
	// last final answer. Only valid for the current branch: reset on session start.
	let pendingIds: string[] = [];

	pi.on("session_start", () => {
		pendingIds = [];
	});

	pi.on("before_agent_start", async (event: any, ctx: any) => {
		if (!thinkerEnabled(ctx.cwd)) return;
		return { systemPrompt: event.systemPrompt + THINKER_RULES };
	});

	pi.on("turn_end", async (event: any, ctx: any) => {
		if (!thinkerEnabled(ctx.cwd)) {
			pendingIds = [];
			return;
		}

		if (!isFinalAnswer(event.message)) {
			pendingIds.push(event.messageEntryId, ...(event.toolResultEntryIds ?? []));
			return;
		}

		const targets = pendingIds.filter(Boolean);
		pendingIds = [];
		if (targets.length === 0) return; // trivial run: nothing to collapse

		const edits = targets.map((targetId) => ({ type: "context_edit" as const, targetId, replacement: null }));
		if (envBool("PI_THINKER_VERBOSE", false)) {
			ctx.ui?.notify?.(`thinker: collapsed ${edits.length} entries from model context`, "info");
		}
		// Verified (pi 1.5.0 emitBoundary): a handler's returned `entries` REPLACE the
		// accumulated list, so the spread of event.entries is required.
		return { entries: [...(event.entries ?? []), ...edits] };
	});

	pi.registerCommand("think", {
		description: "Toggle the thinker for this project, or show status",
		handler: async (args: string, ctx) => {
			const arg = args.trim();
			if (!arg) {
				ctx.ui.notify(
					thinkerEnabled(ctx.cwd)
						? "thinker: ON — after each run only the final answer stays in the model's context. `/think off` to pause."
						: "thinker: OFF for this project. `/think on` to enable.",
					"info",
				);
			} else if (arg === "on") {
				const dir = thinkerDir(ctx.cwd);
				mkdirSync(dir, { recursive: true });
				const gi = join(dir, ".gitignore");
				if (!existsSync(gi)) writeFileSync(gi, "*\n");
				writeFileSync(join(dir, "enabled"), "");
				ctx.ui.notify("thinker: enabled for this project.", "info");
			} else if (arg === "off") {
				rmSync(join(thinkerDir(ctx.cwd), "enabled"), { force: true });
				pendingIds = [];
				ctx.ui.notify("thinker: disabled for this project.", "info");
			} else {
				ctx.ui.notify("Usage: /think [on|off]", "warning");
			}
		},
	});
}
