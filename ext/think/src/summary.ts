/**
 * Thinker-aware compaction summary. Pure functions (no pi imports), tested in ../test/.
 *
 * With the thinker on, a finished run leaves only its final answer in context. Compaction
 * normally calls the model to summarize the transcript, which re-adds the raw work of an
 * unfinished run (a big read-heavy run is exactly what triggers compaction) and costs a
 * slow model call. Instead the summary is built here, by code, from what the thinker already
 * treats as the record: user prompts and final answers, plus the current unfinished prompt
 * and a plain list of the tool calls it made. Tool results are dropped.
 */

export interface Entry {
	type: string;
	id: string;
	message?: any;
	/** context_edit entries: the entry they remove from the model's context. */
	targetId?: string;
}

export interface ThinkerSummary {
	summary: string;
	/** Entry the kept tail starts at: the last assistant message (a valid cut point). */
	firstKeptEntryId: string;
	/** Ids of message entries that fall before the cut (they leave the model's context). */
	droppedIds: string[];
}

export const MAX_PAIRS = 12;
const PROMPT_CHARS = 300;
const ANSWER_CHARS = 700;
const CURRENT_PROMPT_CHARS = 2000;
const MAX_CALLS = 30;
/** If the tail that must stay is bigger than this (est. tokens), do not intercept: pi's default compaction is better. */
export const MAX_TAIL_TOKENS = 12000;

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

/** Returns null when the default compaction should run instead. */
export function buildThinkerSummary(branch: Entry[]): ThinkerSummary | null {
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

	const done = pairs.filter((p) => p.answer !== null).slice(-MAX_PAIRS);
	const current = unfinishedFrom >= 0 ? pairs[pairs.length - 1] : null;

	const calls: string[] = [];
	if (unfinishedFrom >= 0) {
		for (const e of msgs.slice(unfinishedFrom + 1)) {
			if (e.message.role !== "assistant" || !Array.isArray(e.message.content)) continue;
			for (const b of e.message.content) if (b?.type === "toolCall") calls.push(describeCall(b));
		}
	}

	const out: string[] = ["Context was compacted by the thinker. Tool results of the unfinished run were dropped; earlier requests and their final answers are listed below."];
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

	return {
		summary: out.join("\n"),
		firstKeptEntryId: branch[lastAssistant].id,
		droppedIds: branch.slice(0, lastAssistant).filter((e) => e.type === "message").map((e) => e.id),
	};
}
