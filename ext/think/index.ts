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
 *   - agent_before_settle: when the run is really over (completed, and no other extension asked for a
 *     continuation), return one `context_edit {replacement: null}` per remembered ID. The UI and
 *     session file keep everything; only future model context shrinks.
 *     Collapsing at settle, not at the final answer, keeps the run's thinking and tool calls in context while
 *     other extensions use the continuation (memory checkpoint, README note) to ask the agent for follow-up
 *     work. This extension must therefore load after memory and workspace (see context-management/index.ts).
 *
 * Sliding window: besides its own tool turns, a finished run also drops every exchange older than the last
 * PI_THINKER_KEEP (default 2; 0 = keep all), so a long session stays close to a fresh session's context. The memory
 * extension supplies the durable record (index + active task state) in the system prompt (src/window.ts).
 *
 * Run snippets + ledger + recall: when a run collapses, its tool results are saved VERBATIM to
 * .pi/think/snippets/<runId>/ (src/snippets.ts) — always on. The rolling ledger (src/ledger.ts,
 * ONE `custom_message`) and the `recall` tool (src/recall.ts) are PARKED by default (2026-12-11):
 * agents rarely used them, re-running commands instead. Enable with PI_THINKER_LEDGER=1. Each
 * module owns its prompt sentences (PROMPT_NOTE export) so the model is only ever told about what
 * is active; the tool is registered once at startup and refused in code while off.
 *
 * No report tool, no child process, no extra LLM request.
 *
 * Interrupted runs: if a run is aborted or errors there is no final answer, so its
 * entries are dropped at the first turn_end of the NEXT run (and the model is told).
 *
 * Compaction (threshold only; manual /compact and overflow recovery stay default): no model
 * call and no compaction entry. session_before_compact CANCELS the threshold compaction and stashes
 * a plan built by src/summary.ts from the last window-sized pairs of prompts + final answers plus a
 * list of the unfinished run's tool calls. The next turn_end applies it: context_edit entries drop
 * the pre-cut entries from the model's context (the UI and session file keep them — no transcript
 * wipe), the previous summary custom_message is replaced by the new one, and a `think-compaction`
 * custom entry renders the summary in the UI. Falls back to pi's default when the tail is huge.
 * Caveat: the request that triggered the cancelled compaction runs one turn over threshold.
 *
 * Commands: /think [on|off]   Env: PI_THINKER=1 enables; PI_THINKER_VERBOSE=1
 * shows a notice with the number of entries collapsed.
 *
 * Replaces index.ts / index.native.ts — don't load them together.
 */

import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { SUMMARY_TYPE, UI_COMPACT_TYPE, buildThinkerSummary, isFinalAnswer, type ThinkerSummary } from "./src/summary.ts";
import { olderExchangeIds } from "./src/window.ts";
import { LEDGER_PROMPT_NOTE, LEDGER_TYPE, MAX_LEDGER_RUNS, buildRunRecord, findLedgerEntry, renderLedger, type RunRecord } from "./src/ledger.ts";
import { runSlug, saveSnippets, snippetsRoot, textOfResult, type SnippetItem } from "./src/snippets.ts";
import { RECALL_PROMPT_NOTE, createRecallTool } from "./src/recall.ts";

const THINKER_RULES = `

## Thinker mode (ON)
Work exactly as you normally would: use tools and narrate progress as you go.
Your FINAL message of each request (the one with no tool calls) is the only part of the work that stays in your context: once you finish, all earlier tool calls, tool results and intermediate messages are dropped, and so are older requests and answers (only the last few exchanges stay).
So make the final message a complete, self-contained answer. Include every fact, file path, decision, command result and caveat that later turns will need, and do not refer to "above" or to earlier messages.
Past work is not lost, only out of context: dropped tool results are saved verbatim under .pi/think/snippets/<runId>/ and can be searched before re-reading files or re-running commands.
Durable knowledge belongs in project memory (memory tools); work that must outlive this session belongs in files.
`;

function envBool(name: string, fallback: boolean): boolean {
	const v = process.env[name];
	if (v === undefined || v === "") return fallback;
	return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

/** How many of the latest exchanges (prompt + final answer) stay in context; older ones are dropped. 0 keeps all. */
function keepExchanges(): number {
	const n = Number(process.env.PI_THINKER_KEEP ?? "2");
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 2;
}

const STALE_NOTE = `

Note: your previous run was interrupted before it gave a final answer. Its tool calls and results are being dropped from your context; re-read whatever you still need.
`;

function thinkerDir(cwd: string): string {
	return join(cwd, ".pi", "think");
}
function thinkerEnabled(cwd: string): boolean {
	return envBool("PI_THINKER", false) || existsSync(join(thinkerDir(cwd), "enabled"));
}

/** Ledger + recall are parked by default (PI_THINKER_LEDGER=1 re-enables). Snippets always save. */
function ledgerRecallEnabled(): boolean {
	return envBool("PI_THINKER_LEDGER", false);
}

export default function (pi: ExtensionAPI) {
	// Registered once at startup — a byte-stable tool list; refusal while off happens in the tool itself.
	// Parked with the ledger (PI_THINKER_LEDGER=1 re-enables).
	if (ledgerRecallEnabled()) pi.registerTool(createRecallTool(thinkerEnabled) as any);

	// Entry IDs (assistant messages + tool results) of tool-using turns since the
	// last final answer. Only valid for the current branch: reset on session start.
	let pendingIds: string[] = [];
	// Entries left over from a run that never produced a final answer (aborted/errored). They are
	// dropped at the first turn_end of the next run: that run's work has no answer to keep.
	let staleIds: string[] = [];
	// Compaction plan stashed when pi's threshold compaction is cancelled; applied at the next turn_end.
	let pendingCompact: (ThinkerSummary & { tokensBefore: number }) | null = null;

	// Per-run collection for the ledger and the snippets: the run's prompt, its tool calls
	// (name + arguments), its tool results (verbatim) and its final answer. Reset when a new user
	// run starts; consumed at settle.
	let runPrompt: string | null = null;
	let runCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
	let runResults: SnippetItem[] = [];
	let runAnswer: string | null = null;
	const resetRunData = () => {
		runPrompt = null;
		runCalls = [];
		runResults = [];
		runAnswer = null;
	};

	pi.on("session_start", () => {
		pendingIds = [];
		staleIds = [];
		pendingCompact = null;
		resetRunData();
	});

	// The compaction summary renders in the UI like pi's own compaction notice (expandable). pi-tui is
	// only resolvable when loaded through pi (it is aliased to the bundled module), so import it lazily
	// and skip silently in tests / non-interactive mode.
	void (async () => {
		try {
			const { Box, Text } = (await import("@earendil-works/pi-tui")) as any;
			pi.registerEntryRenderer(UI_COMPACT_TYPE, (entry: any, options: any, theme: any) => {
				const d = entry.data ?? {};
				const box = new Box(0, 0, (t: any) => theme.bg("customMessageBg", t));
				box.addChild(new Text(`${theme.fg("accent", "[compaction]")} Compacted from ${Number(d.tokensBefore ?? 0).toLocaleString()} tokens by the thinker (no model call; transcript kept)`, 0, 0));
				if (options?.expanded) box.addChild(new Text(String(d.summary ?? ""), 0, 0));
				return box;
			});
		} catch {
				// pi-tui unavailable — the entry then renders as a bare custom entry
		}
	})();

	// The rules go in a prompt SECTION, never in a returned `systemPrompt`: returning systemPrompt replaces the
	// whole prompt for the run, which silently discards the sections that extensions loaded after this one
	// (workspace README, flow stage context) add to the same event.
	pi.on("before_agent_start", async (event: any, ctx: any) => {
		const sections = event.systemPromptOptions?.sections;
		if (!thinkerEnabled(ctx.cwd)) {
			if (sections) delete sections.thinker;
			return;
		}
		staleIds = [...staleIds, ...pendingIds];
		pendingIds = [];
		// A user prompt starts a genuinely new run: anything still collected belongs to an interrupted run.
		if (event.messageType === "user") {
			resetRunData();
			runPrompt = event.prompt;
		}
		const note = staleIds.length ? STALE_NOTE : "";
		const moduleNotes = ledgerRecallEnabled() ? `\n${LEDGER_PROMPT_NOTE}\n${RECALL_PROMPT_NOTE}` : "";
		if (sections) sections.thinker = (THINKER_RULES + moduleNotes + note).trim();
	});

	// Compaction with the thinker on: cancel the threshold compaction (manual /compact and overflow recovery keep
	// pi's default behavior) and stash the plan; turn_end applies it with context_edit entries, so the UI and session
	// file keep the full transcript. The summary is built by code — no model call.
	pi.on("session_before_compact", async (event: any, ctx: any) => {
		if (!thinkerEnabled(ctx.cwd) || event.reason !== "threshold") return;
		const r = buildThinkerSummary(event.branchEntries ?? [], keepExchanges());
		if (!r) return; // huge tail: pi's default compaction is the better tool
		pendingCompact = { ...r, tokensBefore: event.preparation?.tokensBefore ?? 0 };
		if (envBool("PI_THINKER_VERBOSE", false)) ctx.ui?.notify?.(`thinker: cancelled model compaction; will drop ${r.droppedIds.length} entries via context_edit at the next turn end`, "info");
		return { cancel: true };
	});

	pi.on("turn_end", async (event: any, ctx: any) => {
		if (!thinkerEnabled(ctx.cwd)) {
			pendingIds = [];
			staleIds = [];
			resetRunData();
			return;
		}

		// Leftovers of an interrupted run go as soon as the next run's first turn ends (even if that turn is not final).
		const stale = staleIds.filter(Boolean);
		staleIds = [];
		const staleEdits = stale.map((targetId) => ({ type: "context_edit" as const, targetId, replacement: null }));

		// Tool-using turns are remembered; the collapse itself waits for agent_before_settle.
		if (!isFinalAnswer(event.message)) pendingIds.push(event.messageEntryId, ...(event.toolResultEntryIds ?? []));

		// Collect for the ledger + snippets: calls and their results of this run (verbatim).
		const blocks: any[] = Array.isArray(event.message?.content) ? event.message.content : [];
		const callById = new Map<string, { name: string; args: Record<string, unknown> }>();
		for (const b of blocks) {
			if (b?.type !== "toolCall") continue;
			const c = { name: String(b.name ?? "tool"), args: (b.arguments as Record<string, unknown>) ?? {} };
			runCalls.push(c);
			callById.set(String(b.id), c);
		}
		for (const tr of event.toolResults ?? []) {
			const c = callById.get(String(tr.toolCallId));
			runResults.push({ name: String(tr.toolName ?? c?.name ?? "tool"), args: c ? String(c.args?.path ?? c.args?.file_path ?? c.args?.command ?? c.args?.pattern ?? c.args?.query ?? "") : "", content: textOfResult(tr.content) });
		}
		if (isFinalAnswer(event.message)) runAnswer = textOfResult(event.message.content);

		// The compaction plan stashed by session_before_compact is applied here: the cancelled compaction
		// fired just before this turn's model call, and these context_edit entries shrink the context it
		// read from. A cancelled compaction whose request is aborted instead waits for the next turn_end.
		const compact: any[] = [];
		if (pendingCompact) {
			const p = pendingCompact;
			pendingCompact = null;
			pendingIds = pendingIds.filter((id) => !p.droppedIds.includes(id));
			staleIds = staleIds.filter((id) => !p.droppedIds.includes(id));
			compact.push(
				...p.droppedIds.map((targetId) => ({ type: "context_edit" as const, targetId, replacement: null })),
				...(p.prevSummaryEntryId ? [{ type: "context_edit" as const, targetId: p.prevSummaryEntryId, replacement: null }] : []),
				{ type: "custom_message" as const, customType: SUMMARY_TYPE, content: p.summary, display: false, details: { tokensBefore: p.tokensBefore } },
				{ type: "custom" as const, customType: UI_COMPACT_TYPE, data: { summary: p.summary, tokensBefore: p.tokensBefore } },
			);
			if (envBool("PI_THINKER_VERBOSE", false)) ctx.ui?.notify?.(`thinker: compaction applied — ${p.droppedIds.length} entries left the model's context (transcript kept)`, "info");
		}

		if (!staleEdits.length && !compact.length) return;
		return { entries: [...(event.entries ?? []), ...staleEdits, ...compact] };
	});

	// The run is over: collapse its tool turns (and the exchanges older than the window). Skipped when the run did not
	// complete (its entries go stale and are dropped at the next run's first turn) or when an earlier boundary handler
	// asked for a continuation: the next settle collapses the whole run, so the agent keeps its work while it follows up.
	pi.on("agent_before_settle", async (event: any, ctx: any) => {
		if (!thinkerEnabled(ctx.cwd)) {
			pendingIds = [];
			staleIds = [];
			resetRunData();
			return;
		}
		if (event.outcome !== "completed" || event.continue) return;

		const targets = pendingIds.filter(Boolean);
		pendingIds = [];
		// Whole exchanges older than the window leave the context too (src/window.ts).
		const old = olderExchangeIds(event.context?.contextEntries ?? [], keepExchanges());
		const ids = [...new Set([...targets, ...old])];
		const edits = ids.map((targetId) => ({ type: "context_edit" as const, targetId, replacement: null }));

		// Snippets always save (verbatim copies of what is being collapsed). Ledger parked by default:
		// PI_THINKER_LEDGER=1 re-enables the rolling record entry.
		const when = new Date();
		const runId = runSlug(when, runPrompt ?? "");
		let snippetsStatus: string;
		try {
			const r = saveSnippets(join(snippetsRoot(ctx.cwd), runId), runId, runResults);
			if (!runResults.length) snippetsStatus = "none this run";
			else snippetsStatus = r.truncated ? `${r.saved} saved, some truncated` : `${r.saved} saved verbatim`;
		} catch {
			// read-only fs etc. — snippets just capture nothing this run
			snippetsStatus = "capture failed";
		}
		let ledger: any = null;
		let records: RunRecord[] = [];
		const prev = ledgerRecallEnabled() ? findLedgerEntry(event.context?.contextEntries ?? []) : null;
		if (ledgerRecallEnabled()) {
			const record = buildRunRecord({ runId, time: when.toISOString(), prompt: runPrompt ?? "(run started by an extension, not the user)", answer: runAnswer, snippets: snippetsStatus, rawCalls: runCalls });
			records = [...(prev?.records ?? []), record].slice(-MAX_LEDGER_RUNS);
			ledger = { type: "custom_message" as const, customType: LEDGER_TYPE, content: renderLedger(records), display: false, details: { records } };
		}
		const out = [...(event.entries ?? []), ...edits, ...(prev ? [{ type: "context_edit" as const, targetId: prev.id, replacement: null }] : []), ...(ledger ? [ledger] : [])];
		resetRunData();

		if (envBool("PI_THINKER_VERBOSE", false)) {
			ctx.ui?.notify?.(`thinker: collapsed ${edits.length} entries from model context (snippets: ${snippetsStatus}${ledgerRecallEnabled() ? `, ledger: ${records.length} runs` : ""})`, "info");
		}
		// Verified (pi 1.5.0 emitBoundary): a handler's returned `entries` REPLACE the
		// accumulated list, so the spread of event.entries is required.
		return { entries: out };
	});

	pi.registerCommand("think", {
		getArgumentCompletions: (prefix: string) => {
			const hits = [["on", "enable the thinker for this project"], ["off", "disable it"]].filter(([w]) => w!.startsWith(prefix)).map(([w, d]) => ({ value: w!, label: w!, description: d }));
			return hits.length ? hits : null;
		},
		description: "Toggle the thinker for this project, or show status",
		handler: async (args: string, ctx) => {
			const arg = args.trim();
			if (!arg) {
				ctx.ui.notify(
					thinkerEnabled(ctx.cwd)
						? `thinker: ON — after each run only the final answer stays in the model's context; dropped tool results are saved to .pi/think/snippets/<runId>/${ledgerRecallEnabled() ? " (recall tool + run ledger active)" : " (recall + ledger parked; PI_THINKER_LEDGER=1 re-enables)"}. \`/think off\` to pause.`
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
