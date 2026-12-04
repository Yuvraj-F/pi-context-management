/**
 * Thinker-aware compaction, without pi's compaction entry. Pure functions (no pi imports), tested in ../test/.
 *
 * With the thinker on, a finished run leaves only its final answer in context, and the window drops all but the
 * last PI_THINKER_KEEP exchanges anyway. Pi's default compaction would call the model (a slow call that re-adds the
 * raw work of exactly the run that triggered compaction) and append a compaction entry that hides the transcript in
 * the UI. Instead: the session_before_compact handler CANCELS the compaction and stashes a plan built here, and the
 * next turn_end drops the pre-cut entries with context_edit entries (model context only — the UI and session file
 * keep everything), swaps in the previous summary, and appends the new summary as a custom_message for the model
 * plus a custom entry for the UI.
 *
 * The plan summarizes only what the window would keep (last `keep` completed pairs) plus the current unfinished
 * prompt and a plain list of its tool calls. Tool results are dropped; their verbatim copies live in the snippets.
 */

export interface Entry {
	type: string;
	id: string;
	message?: any;
	customType?: string;
	/** context_edit entries: the entry they remove from the model's context. */
	targetId?: string;
}

export interface ThinkerSummary {
	/** Text for the model (custom_message) and the UI (custom entry). */
	summary: string;
	/** Ids of message entries that leave the model's context (context_edit keeps them in the UI). */
	droppedIds: string[];
	/** Previous compaction summary custom_message, replaced by this one; null when there is none. */
	prevSummaryEntryId: string | null;
}

/** custom_message / custom entry type carrying the thinker's compaction summary. */
export const SUMMARY_TYPE = "thinker-compaction";
/** UI-only custom entry type (custom_message is the model-facing twin). */
export const UI_COMPACT_TYPE = "think-compaction";

const PROMPT_CHARS = 800;
const ANSWER_CHARS = 2000;
const CURRENT_PROMPT_CHARS = 4000;
const MAX_CALLS = 30;
/** If the tail that must stay is bigger than this (est. tokens), do not cancel: pi's default compaction is better. */
export const MAX_TAIL_TOKENS = 12000;

/** pi only accepts context edits on these roles (window.ts has the same set). */
const EDITABLE_ROLES = new Set(["user", "assistant", "toolResult"]);

function textOf(msg: any): string {
	if (typeof msg?.content === "string") return msg.content;
	if (!Array.isArray(msg?.content)) return "";
	return msg.content
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}

/** A completed assistant turn with text and no tool calls = a run's answer. */
export function isFinalAnswer(msg: any): boolean {
	if (msg?.role !== "assistant" || msg.stopReason !== "stop" || !Array.isArray(msg.content)) return false;
	const hasTool = msg.content.some((b: any) => b?.type === "toolCall");
	const hasText = msg.content.some((b: any) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== "");
	return !hasTool && hasText;
}

const clip = (s: string, n: number) => {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** One short line for a tool call: name plus its most telling argument. */
export function describeCall(block: any): string {
	const a = block?.arguments ?? block?.input ?? {};
	const key = a.path ?? a.file_path ?? a.command ?? a.pattern ?? a.query ?? a.url ?? Object.values(a).find((v) => typeof v === "string");
	return `${block?.name ?? "tool"}${typeof key === "string" ? ` ${clip(key, 100)}` : ""}`;
}

const approxTokens = (e: Entry) => Math.ceil(JSON.stringify(e.message ?? "").length / 4);

/** Returns null when pi's default compaction should run instead. `keep`: window size (completed pairs kept in the summary; 0 = all). */
export function buildThinkerSummary(branch: Entry[], keep: number): ThinkerSummary | null {
	const dropped = new Set(branch.filter((e) => e.type === "context_edit" && e.targetId).map((e) => e.targetId));
	// Exchanges the sliding window already dropped must not come back through the summary.
	const msgs = branch.filter((e) => e.type === "message" && e.message && !dropped.has(e.id));
	let lastAssistant = -1;
	branch.forEach((e, i) => {
		if (e.type === "message" && e.message?.role === "assistant") lastAssistant = i;
	});
	if (lastAssistant < 0) return null;

	const tail = branch.slice(lastAssistant).filter((e) => e.type === "message");
	if (tail.reduce((n, e) => n + approxTokens(e), 0) > MAX_TAIL_TOKENS) return null;

	// Pair user prompts with their final answers; the last prompt without an answer is the unfinished run.
	const pairs: Array<{ prompt: string; answer: string | null }> = [];
	let unfinishedFrom = -1;
	msgs.forEach((e, i) => {
		const m = e.message;
		if (m.role === "user") {
			pairs.push({ prompt: textOf(m), answer: null });
			unfinishedFrom = i;
		} else if (isFinalAnswer(m) && pairs.length && pairs[pairs.length - 1].answer === null) {
			pairs[pairs.length - 1].answer = textOf(m);
			unfinishedFrom = -1;
		}
	});

	// Only what the window would keep: anything older is dropped at the next settle anyway, and baking it into the
	// summary would make it permanent context — exactly what the window is there to prevent.
	const doneAll = pairs.filter((p) => p.answer !== null);
	const done = keep > 0 ? doneAll.slice(-keep) : doneAll;
	const current = unfinishedFrom >= 0 ? pairs[pairs.length - 1] : null;

	const calls: string[] = [];
	if (unfinishedFrom >= 0) {
		for (const e of msgs.slice(unfinishedFrom + 1)) {
			if (e.message.role !== "assistant" || !Array.isArray(e.message.content)) continue;
			for (const b of e.message.content) if (b?.type === "toolCall") calls.push(describeCall(b));
		}
	}

	const out: string[] = ["Context was compacted by the thinker (no model call). The session transcript is unchanged; earlier exchanges below left the model's context, and tool results of the unfinished run were dropped — their verbatim copies live in the snippets (recall tool)."];
	if (done.length) {
		out.push("", "## Earlier requests and final answers");
		for (const p of done) out.push(`- User: ${clip(p.prompt, PROMPT_CHARS)}`, `  Answer: ${clip(p.answer!, ANSWER_CHARS)}`);
	}
	if (current) {
		out.push("", "## Current request (run unfinished)", clip(current.prompt, CURRENT_PROMPT_CHARS));
		if (calls.length) {
			const shown = calls.slice(-MAX_CALLS);
			out.push("", `## Tool calls made in this run${calls.length > shown.length ? ` (last ${shown.length} of ${calls.length})` : ""}`, ...shown.map((c) => `- ${c}`));
		}
		out.push("", "The results of those calls are gone: re-read only what you still need. If you were only reading, you may have been reading too much at once: continue in smaller steps (narrow reads, one sub-task, then a short note of what you learned).");
	}

	const prev = branch.findLast((e) => e.type === "custom_message" && e.customType === SUMMARY_TYPE);

	return {
		summary: out.join("\n"),
		// Editable roles only: pi rejects context edits on anything else. Already-dropped entries need no second edit.
		droppedIds: branch
			.slice(0, lastAssistant)
			.filter((e) => e.type === "message" && EDITABLE_ROLES.has(e.message?.role) && !dropped.has(e.id))
			.map((e) => e.id),
		prevSummaryEntryId: prev?.id ?? null,
	};
}
