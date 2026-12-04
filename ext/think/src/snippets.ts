/**
 * Snippets: when the thinker collapses a run, every tool result it removes from the model's context
 * is saved VERBATIM under `<project>/.pi/think/snippets/<runId>/`. The model gets it back on demand with
 * the read-only `recall` tool. So bounded context does not mean lost information.
 *
 * File format (both header lines are plain text, so they grep together with the content):
 *   1  `run <runId>`        2  `<tool name> <args-key>`        then the result content.
 * Node fs only (no pi imports); the paths are passed in, so tests can use a tmp dir.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface SnippetItem {
	/** Tool name. */
	name: string;
	/** Most telling argument (path/command/…), for the header and grep. */
	args: string;
	/** The result's text content, verbatim. */
	content: string;
}

/** Per-snippet safety cap; a pathological result must not fill the disk. */
export const MAX_SNIPPET_CHARS = 200_000;
/** Hard cap on files scanned by searchSnippets, so recall stays fast on old sessions. */
const MAX_FILES = 300;
const MAX_MATCHES = 15;

/** `<yyyymmdd-hhmm>-<first prompt words>-<4 hex>`: sortable, human-readable, unique per run. */
export function runSlug(date: Date, prompt: string): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
	const words = prompt
		.toLowerCase()
		.replace(/[^a-z0-9\s-]/g, "")
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 4)
		.join("-");
	// Random suffix: two runs in the same minute with the same words must not share a directory
	// (writeFileSync would overwrite the first run's snippets).
	const uniq = Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0");
	return `${stamp}${words ? `-${words}` : ""}-${uniq}`;
}

export function snippetsRoot(cwd: string): string {
	return join(cwd, ".pi", "think", "snippets");
}

/** Outcome of saving one run's snippets. */
export interface SaveResult {
	/** Files written. */
	saved: number;
	/** True when at least one result was longer than MAX_SNIPPET_CHARS and got cut. */
	truncated: boolean;
}

/** Saves the items; reports how many files were written and whether any content was truncated. */
export function saveSnippets(runDir: string, runId: string, items: SnippetItem[]): SaveResult {
	if (!items.length) return { saved: 0, truncated: false };
	mkdirSync(runDir, { recursive: true });
	let n = 0;
	let truncated = false;
	for (const item of items) {
		const content = item.content.length > MAX_SNIPPET_CHARS ? ((truncated = true), `${item.content.slice(0, MAX_SNIPPET_CHARS)}\n… (truncated at ${MAX_SNIPPET_CHARS} chars)`) : item.content;
		const file = join(runDir, `${String(n).padStart(3, "0")}-${item.name.replace(/[^a-z0-9_.-]/gi, "_")}.txt`);
		writeFileSync(file, `run ${runId}\n${item.name} ${item.args}\n\n${content}\n`);
		n++;
	}
	return { saved: n, truncated };
}

/** Text content of a ToolResultMessage's content blocks (images are skipped). */
export function textOfResult(content: unknown): string {
	if (!Array.isArray(content)) return typeof content === "string" ? content : "";
	return content
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}

function listFiles(root: string): string[] {
	if (!existsSync(root)) return [];
	try {
		// The root itself must be a real directory, not a symlink: a symlinked snippets root
		// would let recall walk a tree outside the project. Rejecting it is the safe choice.
		const rs = lstatSync(root);
		if (!rs.isDirectory() || rs.isSymbolicLink()) return [];
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const run of readdirSync(root).sort().reverse()) {
		const dir = join(root, run);
		try {
			// lstat (not stat): a symlinked run dir could point outside the snippets root, and
			// recall must never read files outside it. Same for the snippet files themselves.
			const ds = lstatSync(dir);
			if (!ds.isDirectory() || ds.isSymbolicLink()) continue;
			for (const f of readdirSync(dir).sort()) {
				const p = join(dir, f);
				const fs2 = lstatSync(p);
				if (fs2.isFile() && !fs2.isSymbolicLink()) out.push(p);
				if (out.length >= MAX_FILES) return out;
			}
		} catch {
			// unreadable run dir — skip it
		}
	}
	return out;
}

/**
 * Case-insensitive substring search over the saved snippets. Without a query it lists the runs.
 * Returns the text the `recall` tool shows the model.
 */
export function searchSnippets(root: string, query: string, run?: string): string {
	const all = listFiles(root);
	const files = run ? all.filter((f) => f.startsWith(join(root, run))) : all;
	if (!files.length) {
		return existsSync(root) ? "recall: no snippets found there. Runs are saved under .pi/think/snippets/<runId>/ when the thinker collapses a run." : "recall: no snippets captured yet — the thinker has not collapsed a run in this project.";
	}
	if (!query.trim()) {
		const runs = [...new Set(files.map((f) => f.split(/[/\\]/).at(-2)!))];
		return `recall: ${runs.length} run(s) with snippets: ${runs.join(", ")}. Call recall again with a query (and optionally a run id) to find content.`;
	}
	const q = query.toLowerCase();
	const lines: string[] = [];
	for (const f of files) {
		let body: string;
		try {
			body = readFileSync(f, "utf8");
		} catch {
			continue;
		}
		const fileLines = body.split("\n");
		for (let i = 0; i < fileLines.length && lines.length < MAX_MATCHES; i++) {
			if (fileLines[i].toLowerCase().includes(q)) {
				const ctx = fileLines[i + 1]?.trim() ? ` ⏎ ${fileLines[i + 1].trim().slice(0, 120)}` : "";
				lines.push(`.pi/think/snippets/${f.slice(root.length + 1).replace(/\\/g, "/")}:${i + 1}: ${fileLines[i].trim().slice(0, 200)}${ctx}`);
			}
		}
		if (lines.length >= MAX_MATCHES) break;
	}
	return lines.length ? `recall: ${lines.length} match(es) for "${query}":\n${lines.join("\n")}\nRead the matching file(s) for the full result.` : `recall: NOTHING FOUND for "${query}". The content may never have been in a tool result, or the run predates snippet capture.`;
}
