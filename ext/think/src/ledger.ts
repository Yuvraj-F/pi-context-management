/**
 * Run ledger: a bounded, rolling mini-record of what this session already did, kept in the model's
 * context as ONE `custom_message` entry (customType `thinker-ledger`). Each finished run appends a
 * record, the oldest records roll off at MAX_LEDGER_RUNS, and the previous entry leaves the context
 * via a `context_edit` — so the ledger never grows the session context unboundedly. The verbatim
 * tool results are NOT kept here; they go to .pi/think/snippets/<runId>/ (src/snippets.ts, `recall` tool).
 *
 * The entry's `details` carries the raw records (not sent to the LLM) so the next run can continue
 * the history without parsing the rendered markdown back. Pure functions (no pi imports), tested in
 * ../test/ledger.test.ts.
 */

import type { ContextEntry } from "./window.ts";

export const LEDGER_TYPE = "thinker-ledger";

/** The prompt sentences describing the ledger — owned here so the model is only told about it while it is active. */
export const LEDGER_PROMPT_NOTE = "- The run ledger (a message in context) lists what earlier runs in this session did: goal, result, tools, files.";

/** How many runs the ledger keeps. Bounded: the point is that context must not grow unboundedly. */
export const MAX_LEDGER_RUNS = 6;
/** Tool-call lines per record. */
export const MAX_LEDGER_CALLS = 12;
/** Distinct file paths per record. */
export const MAX_LEDGER_FILES = 12;

const PROMPT_CHARS = 160;
const ANSWER_CHARS = 400;
/** Generous guards on the remaining fields: enough to never lose a useful real value, but a
 * degenerate one (megabyte-long path, binary garbage) cannot inflate the model-facing context. */
const CALL_CHARS = 100;
const TOOL_NAME_CHARS = 64;
const PATH_CHARS = 300;
const RUNID_CHARS = 80;
const TIME_CHARS = 40;
/** Hard cap on one record's serialized size; if exceeded, the low-value lists (files, then calls)
 * are trimmed — prompt and answer are never cut beyond their own clips. */
export const MAX_RECORD_CHARS = 6_000;

/** Clip that keeps a path's head and tail (both ends matter for long paths). */
const clipPath = (s: string) => {
	const t = s.trim();
	return t.length > PATH_CHARS ? `${t.slice(0, 120)}…${t.slice(t.length - 170)}` : t;
};

/** Validated runId: slug chars only, bounded — it becomes a directory name and ledger text. */
const safeRunId = (s: string) => {
	const t = s.replace(/[^a-zA-Z0-9_-]/g, "-");
	return t.length > RUNID_CHARS ? `${t.slice(0, RUNID_CHARS)}` : t;
};

export interface RunRecord {
	/** Slug id (date + first prompt words); also the directory name under .pi/think/snippets/. */
	runId: string;
	/** ISO date-time of the run. */
	time: string;
	prompt: string;
	answer: string;
	/** One line per tool call: `name <most telling argument>`. */
	calls: string[];
	/** Distinct paths the run's tools touched (read/edit/write). */
	files: string[];
	/** Snippet capture status for this run (rendered so the model knows what recall can find). */
	snippets: string;
}

const clip = (s: string, n: number) => {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** Tool argument that best names the call, mirroring describeCall() in summary.ts. */
function argKey(a: Record<string, unknown>): string | undefined {
	const v = a.path ?? a.file_path ?? a.command ?? a.pattern ?? a.query ?? Object.values(a).find((x) => typeof x === "string");
	return typeof v === "string" ? v : undefined;
}

/** Derives the distinct file paths (args named path/file_path) from raw tool calls. */
export function filesOfCalls(rawCalls: Array<{ name: string; args: Record<string, unknown> }>): string[] {
	const out: string[] = [];
	for (const c of rawCalls) {
		const p = c.args?.path ?? c.args?.file_path;
		if (typeof p === "string" && !out.includes(p)) out.push(clipPath(p));
	}
	return out.slice(0, MAX_LEDGER_FILES);
}

/** Builds a record with all bounds applied; callers pass the raw per-run data. */
export function buildRunRecord(input: { runId: string; time: string; prompt: string; answer: string | null; snippets?: string; rawCalls: Array<{ name: string; args: Record<string, unknown> }> }): RunRecord {
	const calls = input.rawCalls.slice(0, MAX_LEDGER_CALLS).map((c) => {
		const key = argKey(c.args ?? {});
		return `${clip(c.name, TOOL_NAME_CHARS)}${key !== undefined ? ` ${clip(key, CALL_CHARS)}` : ""}`;
	});
	const files = filesOfCalls(input.rawCalls);
	// Serialized-size guard: trim the low-value lists (files first, then calls) if a record somehow
	// overflows; prompt/answer are already short and are never touched here.
	let f = files;
	let c = calls;
	while (JSON.stringify(c).length + JSON.stringify(f).length > MAX_RECORD_CHARS && f.length) f = f.slice(0, -1);
	while (JSON.stringify(c).length + JSON.stringify(f).length > MAX_RECORD_CHARS && c.length > 1) c = c.slice(0, -1);
	return {
		runId: safeRunId(input.runId),
		time: clip(input.time, TIME_CHARS),
		prompt: clip(input.prompt, PROMPT_CHARS),
		answer: clip(input.answer ?? "(no final answer — interrupted run)", ANSWER_CHARS),
		calls: c,
		files: f,
		snippets: clip(input.snippets ?? "", 120),
	};
}

/** Renders the ledger text that becomes the custom_message content (model-visible). */
export function renderLedger(records: RunRecord[]): string {
	const out: string[] = [
		`## Thinker run ledger (last ${records.length} runs, most recent first)`,
		"What earlier runs in this session did. Each record notes whether its full verbatim tool results were captured under .pi/think/snippets/<runId>/ — call the `recall` tool (or read those files) instead of re-doing work.",
	];
	for (const r of [...records].reverse()) {
		out.push("", `### ${r.time} — ${r.runId}`);
		out.push(`Goal: ${r.prompt}`);
		out.push(`Result: ${r.answer}`);
		if (r.calls.length) out.push(`Tools (${r.calls.length}${r.calls.length >= MAX_LEDGER_CALLS ? "+" : ""}): ${r.calls.join("; ")}`);
		if (r.files.length) out.push(`Files: ${r.files.join(", ")}`);
		if (r.snippets) out.push(`Snippets: ${r.snippets}`);
	}
	return out.join("\n");
}

export interface LedgerEntryInfo {
	id: string;
	records: RunRecord[];
}

/**
 * Finds the most recent ledger custom_message entry in the projected context — even when the
 * sliding window already removed it from the MODEL's context, because its `details.records` still
 * carry the history the next ledger continues. (The window skips already-dropped entries, so a
 * second null edit on it is harmless and never repeated by window.ts.) Returns null when there is
 * none (first run of a session, or a compaction cut it out of the projected context).
 */
export function findLedgerEntry(contextEntries: ContextEntry[]): LedgerEntryInfo | null {
	for (let i = contextEntries.length - 1; i >= 0; i--) {
		const e = contextEntries[i]?.sourceEntry as { id?: string; type?: string; customType?: string; details?: { records?: RunRecord[] } } | undefined;
		if (!e?.id || e.type !== "custom_message" || e.customType !== LEDGER_TYPE) continue;
		const records = Array.isArray(e.details?.records) ? (e.details!.records as RunRecord[]) : [];
		return { id: e.id, records: records.filter((r) => r && typeof r.runId === "string") };
	}
	return null;
}
