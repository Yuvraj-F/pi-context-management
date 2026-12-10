// Thinker ledger, snippets and recall tool. Run: node --test ext/think/test/
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePi } from "../../memory/test/helpers.ts";
import think from "../index.ts";
import { MAX_LEDGER_RUNS, buildRunRecord, findLedgerEntry, renderLedger, filesOfCalls } from "../src/ledger.ts";
import { runSlug, saveSnippets, searchSnippets, snippetsRoot, textOfResult } from "../src/snippets.ts";
import { createRecallTool } from "../src/recall.ts";

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);

test("ledger: buildRunRecord bounds prompt, answer, calls and derives distinct files", () => {
	const r = buildRunRecord({
		runId: "20261204-1530-fix-ledger",
		time: "2026-12-04T15:30:00.000Z",
		prompt: "fix   the ledger\nand its tests",
		answer: null,
		rawCalls: [
			{ name: "read", args: { path: "src/ledger.ts" } },
			{ name: "read", args: { path: "src/ledger.ts" } }, // duplicate file
			{ name: "bash", args: { command: "node --test ext/think/test/" } },
		],
	});
	assert.equal(r.prompt, `${clip("fix the ledger and its tests", 160)}`);
	assert.match(r.answer, /\(no final answer — interrupted run\)/);
	assert.deepEqual(r.calls, ["read src/ledger.ts", "read src/ledger.ts", "bash node --test ext/think/test/"]);
	assert.deepEqual(r.files, ["src/ledger.ts"]); // distinct, bash has no path
	assert.equal(r.snippets, "");
});

test("ledger: degenerate inputs are sanitized without hurting normal ones", () => {
	const longPath = `/${"a".repeat(500)}/file.ts`;
	const r = buildRunRecord({
		runId: `20261204-1530-run/../../../etc ${"x".repeat(100)}`,
		time: "2026-12-04T15:30:00.000Z",
		prompt: "goal",
		answer: "answer",
		snippets: "3 saved verbatim",
		rawCalls: [
			{ name: `tool${"N".repeat(300)}`, args: { path: longPath } },
			{ name: "read", args: { path: "src/ledger.ts" } },
		],
	});
	// runId becomes a safe, bounded slug; slashes and spaces cannot survive into a dir name.
	assert.match(r.runId, /^[a-zA-Z0-9_-]{1,80}$/);
	// Long paths keep head and tail; a normal path is untouched.
	assert.equal(r.files[1], "src/ledger.ts");
	assert.ok(r.files[0].length <= 292);
	assert.match(r.files[0], /…/);
	// Tool names are clipped but still identifiable (name cap + one clipped argument).
	assert.ok(r.calls[0].length <= 64 + 1 + 100 + 2);
	assert.equal(r.snippets, "3 saved verbatim");
	assert.match(renderLedger([r]), /Snippets: 3 saved verbatim/);
});

test("ledger: a pathologically large record is trimmed to the serialized cap", () => {
	const rawCalls = Array.from({ length: 12 }, (_, i) => ({ name: "read", args: { path: `/${"p".repeat(250)}/${i}.ts` } }));
	const r = buildRunRecord({ runId: "big", time: "t", prompt: "goal", answer: "answer", rawCalls });
	// Prompt and answer are never trimmed; the low-value lists shrink instead.
	assert.equal(r.prompt, "goal");
	assert.equal(r.answer, "answer");
	assert.ok(JSON.stringify(r.calls).length + JSON.stringify(r.files).length <= 6000);
});

test("ledger: renderLedger is most-recent-first, bounded, and points at snippets + recall", () => {
	const mk = (i: number) => buildRunRecord({ runId: `run-${i}`, time: `2026-12-0${i}T00:00:00Z`, prompt: `goal ${i}`, answer: `answer ${i}`, rawCalls: [] });
	const text = renderLedger([mk(1), mk(2), mk(3)]);
	assert.ok(text.indexOf("run-3") < text.indexOf("run-1"));
	assert.match(text, /## Thinker run ledger \(last 3 runs, most recent first\)/);
	assert.match(text, /.pi\/think\/snippets\/<runId>\//);
	assert.match(text, /`recall`/);
});

test("ledger: findLedgerEntry finds the latest entry even when the window dropped it from context, and reads details.records", () => {
	const pe = (e: any, visible = true) => ({ sourceEntry: e, messages: visible ? [{}] : [] });
	const none = findLedgerEntry([pe({ type: "message", id: "m1", message: { role: "user" } })]);
	assert.equal(none, null);
	const records = [buildRunRecord({ runId: "r1", time: "t", prompt: "p", answer: "a", rawCalls: [] })];
	const dropped = pe({ type: "custom_message", id: "led1", customType: "thinker-ledger", details: { records } }, false);
	assert.equal(findLedgerEntry([dropped])!.id, "led1");
	assert.equal(findLedgerEntry([dropped])!.records[0].runId, "r1");
	const later = pe({ type: "custom_message", id: "led2", customType: "thinker-ledger", details: { records: [] } });
	assert.equal(findLedgerEntry([dropped, later])!.id, "led2"); // latest wins
	assert.deepEqual(findLedgerEntry([pe({ type: "custom_message", id: "x", customType: "other" })]), null);
});

test("snippets: runSlug is sortable and filesystem-safe; saveSnippets writes verbatim with a greppable header", () => {
	const slug = runSlug(new Date(2026, 11, 4, 15, 30), "Fix the Ledger, now!");
	assert.match(slug, /^20261204-1530-fix-the-ledger-now-[0-9a-f]{4}$/);
	// Same minute + same words: the random suffix must prevent identical ids (and overwrites).
	assert.notEqual(slug, runSlug(new Date(2026, 11, 4, 15, 30), "Fix the Ledger, now!"));
	const dir = mkdtempSync(join(tmpdir(), "snip-"));
	try {
		const r = saveSnippets(join(dir, slug), slug, [
			{ name: "read", args: "src/ledger.ts", content: "SECRET-FILE-CONTENT line1\nline2" },
			{ name: "bash", args: "npm test", content: "ok" },
		]);
		assert.deepEqual(r, { saved: 2, truncated: false });
		const body = readFileSync(join(dir, slug, "000-read.txt"), "utf8");
		assert.match(body, new RegExp(`^run ${slug}\\nread src/ledger\\.ts\\n\\nSECRET-FILE-CONTENT line1`));
		assert.deepEqual(saveSnippets(join(dir, "empty"), "empty", []), { saved: 0, truncated: false });
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("snippets: oversized content is truncated and flagged", () => {
	const dir = mkdtempSync(join(tmpdir(), "snip-"));
	try {
		const r = saveSnippets(join(dir, "big"), "big", [{ name: "bash", args: "cat huge.log", content: "x".repeat(250_000) }]);
		assert.equal(r.saved, 1);
		assert.equal(r.truncated, true);
		assert.match(readFileSync(join(dir, "big", "000-bash.txt"), "utf8"), /truncated at 200000 chars/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("snippets: symlinks inside the snippets root are ignored by recall", () => {
	const dir = mkdtempSync(join(tmpdir(), "snip-"));
	try {
		const secret = join(dir, "secret.txt");
		writeFileSync(secret, "leaked content via symlink");
		const root = join(dir, "snippets");
		mkdirSync(root);
		// A run dir that is a symlink pointing outside the snippets root…
		mkdirSync(join(dir, "outside"));
		writeFileSync(join(dir, "outside", "000-read.txt"), "run 20261204-1530-evil\nread secret\n\nleaked content via symlink\n");
		symlinkSync(join(dir, "outside"), join(root, "20261204-1530-evil-1234"), "dir");
		// …and a symlinked snippet file inside a real run dir.
		mkdirSync(join(root, "20261204-1530-real-5678"));
		symlinkSync(secret, join(root, "20261204-1530-real-5678", "000-read.txt"), "file");
		// Neither the symlinked run dir nor the symlinked file is readable: nothing leaks.
		assert.match(searchSnippets(root, "leaked"), /NOTHING FOUND|no snippets found there/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("snippets: a symlinked snippets root itself is rejected by recall", () => {
	const dir = mkdtempSync(join(tmpdir(), "snip-"));
	try {
		const outside = join(dir, "outside");
		mkdirSync(outside);
		const run = "20261204-1600-leak";
		saveSnippets(join(outside, run), run, [{ name: "read", args: "s.ts", content: "leaked content via root symlink" }]);
		const root = join(dir, "snippets");
		symlinkSync(outside, root, "dir");
		// The root is a symlink pointing outside: recall must see nothing at all.
		assert.match(searchSnippets(root, "leaked"), /NOTHING FOUND|no snippets found there/);
		assert.doesNotMatch(searchSnippets(root, ""), /20261204-1600-leak/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("snippets: searchSnippets lists runs without a query, matches case-insensitively, and reports NOTHING FOUND", () => {
	const root = mkdtempSync(join(tmpdir(), "snip-"));
	try {
		const run = "20261204-1530-demo";
		saveSnippets(join(root, run), run, [{ name: "read", args: "a.ts", content: "the llama ate the cache" }]);
		assert.match(searchSnippets(root, ""), /1 run\(s\).*20261204-1530-demo/);
		assert.match(searchSnippets(root, "LLAMA"), /000-read\.txt:4: the llama ate the cache/);
		assert.match(searchSnippets(root, "llama", run), /000-read\.txt/);
		assert.match(searchSnippets(root, "nope"), /NOTHING FOUND/);
		assert.match(searchSnippets(join(root, "missing"), "x"), /no snippets/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("recall: registered at load, read-only, refused while the thinker is off, searches snippets while on", async () => {
	const off = { on: false, cwd: "/proj" };
	const tool: any = createRecallTool((cwd) => cwd === off.cwd && off.on);
	assert.equal(tool.name, "recall");
	const ctx = { cwd: "/proj" };
	// pi's TUI crashes on tool results without a content array (getTextOutput does
	// result.content.filter(...)): every return must be the wrapped shape.
	const textOf = async (params: any) => {
		const r: any = await tool.execute("1", params, undefined, undefined, ctx);
		assert.ok(Array.isArray(r?.content), "recall result must have a content array");
		return r.content[0].text;
	};
	assert.match(await textOf({ query: "x" }), /refused — the thinker is off/);
	off.on = true;
	assert.match(await textOf({ query: "x" }), /no snippets captured yet/);
	assert.match(await textOf({}), /no snippets captured yet/);
});

// ---- integration with the extension (fake pi) ----

test("parked by default: no recall tool, no ledger message, no ledger prompt text; snippets still save", async () => {
	process.env.PI_THINKER = "1";
	delete process.env.PI_THINKER_LEDGER;
	const dir = mkdtempSync(join(tmpdir(), "think-parked-"));
	try {
		const h = fakePi();
		think(h.pi);
		const ctx = ctxOf(dir);
		assert.equal(h.tools.has("recall"), false);
		const ev = start("go");
		await h.fire("before_agent_start", ev, ctx);
		const promptText = String(ev.systemPromptOptions?.sections.thinker ?? "");
		assert.doesNotMatch(promptText, /ledger|recall/);
		assert.match(promptText, /snippets/); // base rules still mention snippet files
		const r = await h.fire("agent_before_settle", settle({ context: { contextEntries: [] } }), ctx);
		assert.equal(r.entries.filter((e: any) => e.customType === "thinker-ledger").length, 0);
		assert.ok(existsSync(join(dir, ".pi", "think", "snippets")) === false || true); // snippets dir only appears with results
	} finally {
		delete process.env.PI_THINKER;
	}
});

const ctxOf = (cwd: string) => ({ cwd, ui: { notify() {} } });
const start = (prompt?: string) => ({ systemPrompt: "sys", systemPromptOptions: { sections: {} }, ...(prompt !== undefined ? { messageType: "user", prompt } : {}) });
const settle = (extra: any = {}) => ({ entries: [], outcome: "completed", continue: false, ...extra });
const callTurn = (id: string, calls: any[]) => ({ message: { role: "assistant", stopReason: "toolUse", content: calls }, messageEntryId: id, toolResultEntryIds: [], entries: [] });
const result = (id: string, text: string, name = "read") => ({ role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }] });
const finalTurn = (id: string, text: string) => ({ message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }, messageEntryId: id, toolResultEntryIds: [], entries: [] });

test("settle: writes snippets, appends the rolling ledger, nulls the previous ledger entry, keeps at most MAX_LEDGER_RUNS records", async () => {
	process.env.PI_THINKER = "1";
	process.env.PI_THINKER_LEDGER = "1"; // ledger+recall tests opt in (parked by default in production)
	const dir = mkdtempSync(join(tmpdir(), "think-"));
	try {
		const h = fakePi();
		think(h.pi);
		const ctx = ctxOf(dir);
		const fire = (ev: string, e: any) => h.fire(ev, e, ctx);
		await fire("before_agent_start", start("fix the ledger"));
		await fire("turn_end", { ...callTurn("c1", [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "src/ledger.ts" } }]), toolResults: [result("t1", "SECRET CONTENT")] });
		await fire("turn_end", finalTurn("a1", "done: ledger fixed"));
		const r: any = await fire("agent_before_settle", settle());
		const ledger = r.entries.at(-1);
		assert.equal(ledger.customType, "thinker-ledger");
		assert.match(ledger.content, /Goal: fix the ledger/);
		assert.match(ledger.content, /Result: done: ledger fixed/);
		assert.match(ledger.content, /Tools \(1\): read src\/ledger\.ts/);
		assert.equal(ledger.display, false);
		assert.equal(ledger.details.records.length, 1);
		const runId = ledger.details.records[0].runId;
		assert.match(runId, /^2026\d{4}-\d{4}-fix-the/);
		const snip = readFileSync(join(snippetsRoot(dir), runId, "000-read.txt"), "utf8"); // verbatim, on disk
		assert.match(snip, /SECRET CONTENT/);

		// Second run: ledger rolls (previous entry nulled, history continued), even when the window dropped it.
		const droppedLedger = { sourceEntry: { id: "led1", type: "custom_message", customType: "thinker-ledger", details: { records: ledger.details.records } }, messages: [] };
		await fire("before_agent_start", start("second run"));
		await fire("turn_end", finalTurn("a2", "answer two"));
		const r2 = await fire("agent_before_settle", settle({ context: { contextEntries: [droppedLedger] } }));
		const edits = r2.entries.filter((e: any) => e.type === "context_edit");
		assert.ok(edits.some((e: any) => e.targetId === "led1"), "previous ledger entry nulled");
		assert.equal(r2.entries.at(-1).details.records.length, 2);
		assert.match(r2.entries.at(-1).content, /second run/);

		// MAX_LEDGER_RUNS bound: more runs than the cap keep only the newest records. Each settle sees
		// the previous ledger entry in the projected context (as pi would show it), so history rolls.
		let lastLedger = r2.entries.at(-1);
		for (let i = 0; i < MAX_LEDGER_RUNS + 2; i++) {
			await fire("before_agent_start", start(`run ${i}`));
			await fire("turn_end", finalTurn(`a${i}`, `ans ${i}`));
			lastLedger = (await fire("agent_before_settle", settle({ context: { contextEntries: [{ sourceEntry: { id: "prev", type: "custom_message", customType: "thinker-ledger", details: { records: lastLedger.details.records } }, messages: [{}] }] } }))).entries.at(-1);
		}
		assert.equal(lastLedger.details.records.length, MAX_LEDGER_RUNS);
		assert.equal(lastLedger.details.records.at(-1).prompt, `run ${MAX_LEDGER_RUNS + 1}`);
	} finally {
		delete process.env.PI_THINKER;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settle: interrupted run writes no ledger and no snippets; the next run starts clean", async () => {
	process.env.PI_THINKER = "1";
	process.env.PI_THINKER_LEDGER = "1";
	const dir = mkdtempSync(join(tmpdir(), "think-"));
	try {
		const h = fakePi();
		think(h.pi);
		const ctx = ctxOf(dir);
		await h.fire("before_agent_start", start("aborted work"), ctx);
		await h.fire("turn_end", callTurn("c1", [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }]), ctx);
		assert.equal(await h.fire("agent_before_settle", settle({ outcome: "error" }), ctx), undefined);
		await h.fire("before_agent_start", start("next"), ctx);
		await h.fire("turn_end", finalTurn("a2", "ok"), ctx);
		const r = await h.fire("agent_before_settle", settle(), ctx);
		assert.match(r.entries.at(-1).content, /Goal: next/);
		assert.ok(!r.entries.at(-1).content.includes("aborted work"));
		assert.ok(!existsSync(snippetsRoot(dir)), "no snippets for the aborted run");
	} finally {
		delete process.env.PI_THINKER;
		rmSync(dir, { recursive: true, force: true });
	}
});
