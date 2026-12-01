/**
 * Sliding window over the model's context. The thinker already reduces each run to its final answer; this drops whole
 * older exchanges too (user prompt, final answer, anything of theirs still in context), so a long session keeps
 * about the context a fresh session would start with. What must outlive the window lives in project memory, which
 * the memory extension puts in the system prompt on every run. Pure function (no pi imports), tested in ../test/.
 */

export interface ContextEntry {
	sourceEntry: { id?: string; type?: string; message?: any } | undefined;
	/** Model-visible messages of this entry after context edits; empty when it is dropped or state-only. */
	messages?: unknown[];
}

const EDITABLE_ROLES = new Set(["user", "assistant", "toolResult"]);

/**
 * Ids (message and custom_message entries still visible in context) of every exchange older than the last `keep`.
 * An exchange starts at a user prompt and runs to the next one. Entries before the first prompt (the kept tail of a
 * compaction) go with the first dropped exchange. Returns [] when nothing is old enough.
 */
export function olderExchangeIds(contextEntries: ContextEntry[], keep: number): string[] {
	if (!(keep >= 1)) return [];
	const lead: string[] = [];
	const exchanges: string[][] = [];
	for (const pe of contextEntries) {
		const e = pe?.sourceEntry;
		if (!e?.id || !pe.messages?.length) continue;
		// pi only accepts context edits on these; a system-role entry (the run's prompt sections) is rejected as "does not contribute editable model content" and voids the whole edit
		if (e.type === "message" && !EDITABLE_ROLES.has(e.message?.role)) continue;
		if (e.type === "message" && e.message?.role === "user") exchanges.push([e.id]);
		else if (e.type === "message" || e.type === "custom_message") (exchanges.length ? exchanges[exchanges.length - 1] : lead).push(e.id);
	}
	if (exchanges.length <= keep) return [];
	return [...lead, ...exchanges.slice(0, exchanges.length - keep).flat()];
}
