// Thinker: collapse, interrupted-run cleanup, compaction without a model call. Run: node --test ext/think/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePi, tmpProject } from "../../memory/test/helpers.ts";
import think from "../index.ts";
import { buildThinkerSummary, MAX_TAIL_TOKENS, type Entry } from "../src/summary.ts";

const user = (id: string, text: string): Entry => ({ type: "message", id, message: { role: "user", content: text } });
const final = (id: string, text: string): Entry => ({ type: "message", id, message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text }] } });
const call = (id: string, name: string, args: any): Entry => ({ type: "message", id, message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", name, arguments: args }] } });
const result = (id: string, text: string): Entry => ({ type: "message", id, message: { role: "toolResult", content: [{ type: "text", text }] } });

const branch = (): Entry[] => [
  user("u1", "add a flag to the cli"),
  final("a1", "Done: added --verbose in src/cli.ts."),
  user("u2", "now refactor the parser, read everything first"),
  call("c1", "read", { path: "src/parser.ts" }),
  result("r1", "SECRET-FILE-CONTENT ".repeat(50)),
  call("c2", "bash", { command: "grep -rn parse src" }),
  result("r2", "more output"),
];

test("summary: earlier pairs, current prompt, tool-call list; results dropped; cut at last assistant message", () => {
  const r = buildThinkerSummary(branch())!;
  assert.equal(r.firstKeptEntryId, "c2"); // last assistant message → its result stays with it
  assert.deepEqual(r.droppedIds, ["u1", "a1", "u2", "c1", "r1"]);
  assert.match(r.summary, /- User: add a flag to the cli\n  Answer: Done: added --verbose/);
  assert.match(r.summary, /## Current request \(run unfinished\)\nnow refactor the parser/);
  assert.match(r.summary, /- read src\/parser\.ts\n- bash grep -rn parse src/);
  assert.ok(!r.summary.includes("SECRET-FILE-CONTENT"));
  assert.match(r.summary, /smaller steps/);
});

test("summary: finished run has no 'current request' section", () => {
  const r = buildThinkerSummary([user("u1", "hi"), final("a1", "hello")])!;
  assert.match(r.summary, /Answer: hello/);
  assert.ok(!r.summary.includes("Current request"));
  assert.equal(r.firstKeptEntryId, "a1");
});

test("summary: no assistant message, or a huge tail → null (pi's default compaction runs)", () => {
  assert.equal(buildThinkerSummary([user("u1", "hi")]), null);
  const huge = [user("u1", "x"), call("c1", "read", { path: "a" }), result("r1", "y".repeat(MAX_TAIL_TOKENS * 4 + 100))];
  assert.equal(buildThinkerSummary(huge), null);
});

test("summary: long histories keep only the most recent pairs", () => {
  const b: Entry[] = [];
  for (let i = 0; i < 40; i++) b.push(user(`u${i}`, `request ${i}`), final(`a${i}`, `answer ${i}`));
  const r = buildThinkerSummary(b)!;
  assert.ok(!r.summary.includes("request 0\n"));
  assert.match(r.summary, /request 39/);
  assert.ok(r.summary.length < 12000);
});

const enable = () => {
  process.env.PI_THINKER = "1";
  return () => void delete process.env.PI_THINKER;
};
const start = () => ({ systemPrompt: "sys", systemPromptOptions: { sections: {} as Record<string, string> } });
const ctxOf = (cwd: string) => ({ cwd, ui: { notify() {} } });
const turn = (message: any, id: string, results: string[] = [], entries: any[] = []) => ({ message, messageEntryId: id, toolResultEntryIds: results, entries });
const finalMsg = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };
const toolMsg = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall" }] };

test("thinker rules go in a prompt section and never replace the system prompt; off removes the section", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    const ev = start();
    assert.equal(await h.fire("before_agent_start", ev, ctx), undefined);
    assert.match(ev.systemPromptOptions.sections.thinker, /Thinker mode \(ON\)/);
    off();
    await h.fire("before_agent_start", ev, ctx);
    assert.equal(ev.systemPromptOptions.sections.thinker, undefined);
  } finally {
    off();
  }
});

test("normal run: tool turns collapse at the final answer", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    assert.equal(await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx), undefined);
    const r = await h.fire("turn_end", turn(finalMsg, "a1"), ctx);
    assert.deepEqual(r.entries.map((e: any) => e.targetId), ["c1", "r1"]);
  } finally {
    off();
  }
});

test("interrupted run: leftovers are dropped at the next run's first turn_end, with a note to the model", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx); // …then the user aborts: no final answer
    const next = start();
    assert.equal(await h.fire("before_agent_start", next, ctx), undefined); // never returns systemPrompt
    assert.match(next.systemPromptOptions.sections.thinker, /previous run was interrupted/);
    const r = await h.fire("turn_end", turn(toolMsg, "c2", ["r2"]), ctx); // new run, first turn (not final)
    assert.deepEqual(r.entries.map((e: any) => e.targetId), ["c1", "r1"]); // old run gone, new run's entries kept for now
    const fin = await h.fire("turn_end", turn(finalMsg, "a2"), ctx);
    assert.deepEqual(fin.entries.map((e: any) => e.targetId), ["c2", "r2"]);
    const again = start();
    await h.fire("before_agent_start", again, ctx);
    assert.ok(!again.systemPromptOptions.sections.thinker.includes("interrupted")); // note only once
  } finally {
    off();
  }
});

test("compaction (threshold) with the thinker on: custom summary, no model call; manual/overflow/off untouched", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    const ev = (reason: string) => ({ reason, branchEntries: branch(), preparation: { tokensBefore: 56000, firstKeptEntryId: "x" } });
    const r = await h.fire("session_before_compact", ev("threshold"), ctx);
    assert.equal(r.compaction.firstKeptEntryId, "c2");
    assert.equal(r.compaction.tokensBefore, 56000);
    assert.match(r.compaction.summary, /Current request/);
    assert.equal(await h.fire("session_before_compact", ev("manual"), ctx), undefined);
    assert.equal(await h.fire("session_before_compact", ev("overflow"), ctx), undefined);
    off();
    assert.equal(await h.fire("session_before_compact", ev("threshold"), ctx), undefined); // thinker off
  } finally {
    off();
  }
});

test("after a thinker compaction, pending ids that left the context are not collapsed later", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx);
    await h.fire("turn_end", turn(toolMsg, "c2", ["r2"]), ctx);
    const b: Entry[] = [user("u2", "q"), call("c1", "read", { path: "a" }), result("r1", "x"), call("c2", "read", { path: "b" }), result("r2", "y")];
    await h.fire("session_before_compact", { reason: "threshold", branchEntries: b, preparation: { tokensBefore: 1 } }, ctx); // drops u2, c1, r1
    await h.fire("session_compact", { fromExtension: true }, ctx);
    const fin = await h.fire("turn_end", turn(finalMsg, "a1"), ctx);
    assert.deepEqual(fin.entries.map((e: any) => e.targetId), ["c2", "r2"]);
  } finally {
    off();
  }
});
