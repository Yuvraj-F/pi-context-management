/**
 * Run ledger: a bounded, rolling mini-record of what this session already did, kept in the model's
 * context as ONE `custom_message` entry (customType `thinker-ledger`). Each finished run appends a
 * record, the oldest records roll off at MAX_LEDGER_RUNS, and the previous entry leaves the context
 * via a `context_edit` — so the ledger never grows the session context unboundedly. The verbatim
 * tool results are NOT kept here; they go to tmp/snippets/<runId>/ (src/snippets.ts, `recall` tool).
 *
 * The entry's `details` carries the raw records (not sent to the LLM) so the next run can continue
 * the history without parsing the rendered markdown back. Pure functions (no pi imports), tested in
 * ../test/ledger.test.ts.
 */

import type { ContextEntry } from "./window.ts";

export const LEDGER_TYPE = "thinker-ledger";

/** How many runs the ledger keeps. Bounded: the point is that context must not grow unboundedly. */
export const MAX_LEDGER_RUNS = 6;
/** Tool-call lines per record. */
export const MAX_LEDGER_CALLS = 12;
/** Distinct file paths per record. */
export const MAX_LEDGER_FILES = 12;

const PROMPT_CHARS = 160;
const ANSWER_CHARS = 400;

export interface RunRecord {
	/** Slug id (date + first prompt words); also the directory name under tmp/snippets/. */
	runId: string;
	/** ISO date-time of the run. */
	time: string;
	prompt: string;
	answer: string;
	/** One line per tool call: `name <most telling argument>`. */
	calls: string[];
	/** Distinct paths the run's tools touched (read/edit/write). */
	files: string[];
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
		if (typeof p === "string" && !out.includes(p)) out.push(p);
	}
	return out.slice(0, MAX_LEDGER_FILES);
}

/** Builds a record with all bounds applied; callers pass the raw per-run data. */
export function buildRunRecord(input: { runId: string; time: string; prompt: string; answer: string | null; rawCalls: Array<{ name: string; args: Record<string, unknown> }> }): RunRecord {
	const calls = input.rawCalls.slice(0, MAX_LEDGER_CALLS).map((c) => {
		const key = argKey(c.args ?? {});
		return `${c.name}${key !== undefined ? ` ${clip(key, 100)}` : ""}`;
	});
	return {
		runId: input.runId,
		time: input.time,
		prompt: clip(input.prompt, PROMPT_CHARS),
		answer: clip(input.answer ?? "(no final answer — interrupted run)", ANSWER_CHARS),
		calls,
		files: filesOfCalls(input.rawCalls),
	};
}

/** Renders the ledger text that becomes the custom_message content (model-visible). */
export function renderLedger(records: RunRecord[]): string {
	const out: string[] = [
		`## Thinker run ledger (last ${records.length} runs, most recent first)`,
		"What earlier runs in this session did. Their full verbatim tool results are saved under tmp/snippets/<runId>/ — call the `recall` tool (or read those files) instead of re-doing work.",
	];
	for (const r of [...records].reverse()) {
		out.push("", `### ${r.time} — ${r.runId}`);
		out.push(`Goal: ${r.prompt}`);
		out.push(`Result: ${r.answer}`);
		if (r.calls.length) out.push(`Tools (${r.calls.length}${r.calls.length >= MAX_LEDGER_CALLS ? "+" : ""}): ${r.calls.join("; ")}`);
		if (r.files.length) out.push(`Files: ${r.files.join(", ")}`);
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
