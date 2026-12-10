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

test("summary: earlier pairs (window-sized), current prompt, tool-call list; results dropped; ids are the pre-cut editable entries", () => {
  const r = buildThinkerSummary(branch(), 2)!;
  assert.deepEqual(r.droppedIds, ["u1", "a1", "u2", "c1", "r1"]);
  assert.equal(r.prevSummaryEntryId, null);
  assert.match(r.summary, /- User: add a flag to the cli\n  Answer: Done: added --verbose/);
  assert.match(r.summary, /## Current request \(run unfinished\)\nnow refactor the parser/);
  assert.match(r.summary, /- read src\/parser\.ts\n- bash grep -rn parse src/);
  assert.ok(!r.summary.includes("SECRET-FILE-CONTENT"));
  assert.match(r.summary, /smaller steps/);
});

test("summary: only the last `keep` completed pairs; keep 0 keeps them all", () => {
  const b: Entry[] = [];
  for (let i = 0; i < 5; i++) b.push(user(`u${i}`, `request ${i}`), final(`a${i}`, `answer ${i}`));
  const r2 = buildThinkerSummary(b, 2)!;
  assert.ok(!r2.summary.includes("request 0\n"));
  assert.ok(!r2.summary.includes("request 2"));
  assert.match(r2.summary, /request 3/);
  assert.match(r2.summary, /request 4/);
  const r0 = buildThinkerSummary(b, 0)!;
  assert.match(r0.summary, /request 0/);
});

test("summary: the previous summary custom_message is replaced; already-dropped and non-editable entries are not re-edited", () => {
  const b: Entry[] = [
    user("u0", "old"),
    { type: "message", id: "s0", message: { role: "system", content: [] } },
    { type: "custom_message", id: "prev", customType: "thinker-compaction", content: "old summary" },
    user("u1", "new"),
    final("a1", "new answer"),
    { type: "context_edit", id: "e1", targetId: "u0" },
    user("u2", "current"),
    call("c", "read", { path: "x" }),
  ];
  const r = buildThinkerSummary(b, 2)!;
  assert.equal(r.prevSummaryEntryId, "prev");
  assert.deepEqual(r.droppedIds, ["u1", "a1", "u2"]); // u0 already dropped, s0 is a system-role entry, c is the kept tail
  assert.ok(!r.summary.includes("old summary"));
});

test("summary: finished run has no 'current request' section", () => {
  const r = buildThinkerSummary([user("u1", "hi"), final("a1", "hello")], 2)!;
  assert.match(r.summary, /Answer: hello/);
  assert.ok(!r.summary.includes("Current request"));
});

test("summary: no assistant message, or a huge tail → null (pi's default compaction runs)", () => {
  assert.equal(buildThinkerSummary([user("u1", "hi")], 2), null);
  const huge = [user("u1", "x"), call("c1", "read", { path: "a" }), result("r1", "y".repeat(MAX_TAIL_TOKENS * 4 + 100))];
  assert.equal(buildThinkerSummary(huge, 2), null);
});

const enable = () => {
  process.env.PI_THINKER = "1";
  process.env.PI_THINKER_LEDGER = "1"; // ledger+recall tests opt in (parked by default in production)
  return () => {
    delete process.env.PI_THINKER;
    delete process.env.PI_THINKER_LEDGER;
  };
};
const start = () => ({ systemPrompt: "sys", systemPromptOptions: { sections: {} as Record<string, string> } });
const ctxOf = (cwd: string) => ({ cwd, ui: { notify() {} } });
const turn = (message: any, id: string, results: string[] = [], entries: any[] = []) => ({ message, messageEntryId: id, toolResultEntryIds: results, entries });
const finalMsg = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };
const toolMsg = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall" }] };
const settle = (extra: any = {}) => ({ entries: [], outcome: "completed", continue: false, ...extra });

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
    assert.equal(await h.fire("turn_end", turn(finalMsg, "a1"), ctx), undefined); // the final answer alone collapses nothing
    const r = await h.fire("agent_before_settle", settle(), ctx);
    assert.deepEqual(r.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId), ["c1", "r1"]);
    assert.equal(r.entries.at(-1).customType, "thinker-ledger"); // the ledger rides along
  } finally {
    off();
  }
});

test("a continuation requested by an earlier handler keeps the run in context; the next settle collapses all of it", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx);
    await h.fire("turn_end", turn(finalMsg, "a1"), ctx);
    const checkpoint = { type: "custom_message", customType: "memory-checkpoint" };
    assert.equal(await h.fire("agent_before_settle", settle({ entries: [checkpoint], continue: true }), ctx), undefined);
    await h.fire("agent_start", {}, ctx); // the continuation: no before_agent_start
    await h.fire("turn_end", turn(toolMsg, "c2", ["r2"]), ctx);
    await h.fire("turn_end", turn(finalMsg, "a2"), ctx);
    const r = await h.fire("agent_before_settle", settle({ entries: [checkpoint] }), ctx);
    assert.deepEqual(r.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId), ["c1", "r1", "c2", "r2"]);
    assert.equal(r.entries[0], checkpoint);
  } finally {
    off();
  }
});

test("a run that did not complete is not collapsed at settle; its entries go stale", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx);
    assert.equal(await h.fire("agent_before_settle", settle({ outcome: "error" }), ctx), undefined);
    await h.fire("before_agent_start", start(), ctx);
    const r = await h.fire("turn_end", turn(finalMsg, "a2"), ctx); // next run's first turn: leftovers dropped even when it is a final answer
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
    await h.fire("turn_end", turn(finalMsg, "a2"), ctx);
    const fin = await h.fire("agent_before_settle", settle(), ctx);
    assert.deepEqual(fin.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId), ["c2", "r2"]);
    const again = start();
    await h.fire("before_agent_start", again, ctx);
    assert.ok(!again.systemPromptOptions.sections.thinker.includes("interrupted")); // note only once
  } finally {
    off();
  }
});

test("compaction (threshold) with the thinker on: cancelled and applied at the next turn_end as context_edits + summary + UI entry; manual/overflow/off untouched", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx);
    const ev = (reason: string) => ({ reason, branchEntries: branch(), preparation: { tokensBefore: 56000 } });
    const r = await h.fire("session_before_compact", ev("threshold"), ctx);
    assert.deepEqual(r, { cancel: true });
    const applied = await h.fire("turn_end", turn(toolMsg, "c2", ["r2"]), ctx);
    const edits = applied.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId);
    assert.deepEqual(edits, ["u1", "a1", "u2", "c1", "r1"]); // c1/r1 pruned from pendingIds, not re-edited
    const msg = applied.entries.find((e: any) => e.customType === "thinker-compaction");
    assert.equal(msg.display, false);
    assert.equal(msg.details.tokensBefore, 56000);
    const ui = applied.entries.find((e: any) => e.customType === "think-compaction");
    assert.equal(ui.type, "custom");
    assert.match(ui.data.summary, /Current request/);
    // next turn: plan consumed, no extra entries
    assert.equal(await h.fire("turn_end", turn(finalMsg, "a1"), ctx), undefined);
    assert.equal(await h.fire("session_before_compact", ev("manual"), ctx), undefined);
    assert.equal(await h.fire("session_before_compact", ev("overflow"), ctx), undefined);
    off();
    assert.equal(await h.fire("session_before_compact", ev("threshold"), ctx), undefined); // thinker off
  } finally {
    off();
  }
});

test("compaction: a second compaction replaces the previous summary custom_message; pending ids that left the context are not collapsed later", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c1", ["r1"]), ctx);
    await h.fire("turn_end", turn(toolMsg, "c2", ["r2"]), ctx);
    const b1: Entry[] = [user("u2", "q"), call("c1", "read", { path: "a" }), result("r1", "x"), call("c2", "read", { path: "b" }), result("r2", "y")];
    await h.fire("session_before_compact", { reason: "threshold", branchEntries: b1, preparation: { tokensBefore: 90000 } }, ctx); // drops u2, c1, r1
    const applied = await h.fire("turn_end", turn(finalMsg, "a1"), ctx);
    const edits = applied.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId);
    assert.deepEqual(edits, ["u2", "c1", "r1"]); // c1/r1 also pruned from pendingIds
    await h.fire("agent_before_settle", settle(), ctx);
    const b2: Entry[] = [{ type: "custom_message", id: "prev", customType: "thinker-compaction", content: "first summary" }, user("u3", "q2"), final("a3", "a")];
    await h.fire("session_before_compact", { reason: "threshold", branchEntries: b2, preparation: { tokensBefore: 95000 } }, ctx);
    const second = await h.fire("turn_end", turn(toolMsg, "c9", ["r9"]), ctx);
    const secondEdits = second.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId);
    assert.deepEqual(secondEdits, ["u3", "prev"]); // u3 is the last exchange before the cut; a3 (last assistant) stays as the kept tail
  } finally {
    off();
  }
});

// ---- sliding window ----
import { olderExchangeIds } from "../src/window.ts";

const pe = (e: any, visible = true) => ({ sourceEntry: e, messages: visible ? [e.message ?? {}] : [] });
const ex = (n: number) => [pe(user(`u${n}`, "q")), pe(call(`c${n}`, "read", {})), pe(result(`r${n}`, "x")), pe(final(`a${n}`, "ans"))];

test("window: exchanges older than the last `keep` are returned whole; fewer than keep → nothing", () => {
  const ctx = [...ex(1), ...ex(2), ...ex(3)];
  assert.deepEqual(olderExchangeIds(ctx, 2), ["u1", "c1", "r1", "a1"]);
  assert.deepEqual(olderExchangeIds(ctx, 3), []);
  assert.deepEqual(olderExchangeIds(ctx, 1), ["u1", "c1", "r1", "a1", "u2", "c2", "r2", "a2"]);
  assert.deepEqual(olderExchangeIds(ctx, 0), []);
});

test("window: entries already out of context are skipped; a compaction's kept tail goes with the first dropped exchange; custom messages stay with their exchange", () => {
  const ctx = [pe(call("tail", "read", {})), pe(result("tailr", "x")), pe(user("u1", "q")), pe(final("a1", "a"), false), pe({ type: "custom_message", id: "cm1", message: { role: "user" } }), ...ex(2), ...ex(3)];
  assert.deepEqual(olderExchangeIds(ctx, 2), ["tail", "tailr", "u1", "cm1"]);
});

test("window: system-role entries (pi's per-run prompt sections) are never returned, since pi rejects edits on them", () => {
  const sys = (id: string) => pe({ type: "message", id, message: { role: "system", content: [] } });
  const ctx = [sys("s0"), ...ex(1), sys("s1"), ...ex(2), sys("s2"), ...ex(3)];
  assert.deepEqual(olderExchangeIds(ctx, 2), ["u1", "c1", "r1", "a1"]);
  assert.deepEqual(olderExchangeIds(ctx, 1), ["u1", "c1", "r1", "a1", "u2", "c2", "r2", "a2"]);
});

test("thinker: at settle the exchanges older than the window leave the context with the run's tool turns (PI_THINKER_KEEP)", async () => {
  const off = enable();
  try {
    const h = fakePi();
    think(h.pi);
    const ctx = ctxOf(tmpProject());
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(toolMsg, "c3", ["r3"]), ctx);
    const context = { contextEntries: [...ex(1), ...ex(2), pe(user("u3", "q")), pe(call("c3", "read", {})), pe(result("r3", "x")), pe(final("a3", "a"))] };
    await h.fire("turn_end", turn(finalMsg, "a3"), ctx);
    const r = await h.fire("agent_before_settle", settle({ context }), ctx);
    assert.deepEqual(r.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId).sort(), ["a1", "c1", "c3", "r1", "r3", "u1"]);
    process.env.PI_THINKER_KEEP = "0";
    await h.fire("before_agent_start", start(), ctx);
    await h.fire("turn_end", turn(finalMsg, "a4"), ctx);
    const none = await h.fire("agent_before_settle", settle({ context }), ctx);
    assert.deepEqual(none.entries.filter((e: any) => e.type === "context_edit"), []); // nothing to collapse…
    assert.equal(none.entries.at(-1).customType, "thinker-ledger"); // …but the ledger still rolls
  } finally {
    delete process.env.PI_THINKER_KEEP;
    off();
  }
});

test("summary: exchanges the window already dropped do not come back through the compaction summary", () => {
  const b: Entry[] = [user("u1", "OLD-PROMPT"), final("a1", "OLD-ANSWER"), user("u2", "new"), final("a2", "new answer"), { type: "context_edit", id: "e1", targetId: "u1" }, { type: "context_edit", id: "e2", targetId: "a1" }, user("u3", "current"), call("c", "read", { path: "x" })];
  const r = buildThinkerSummary(b, 2)!;
  assert.ok(!r.summary.includes("OLD-PROMPT") && !r.summary.includes("OLD-ANSWER"));
  assert.match(r.summary, /new answer/);
  assert.ok(!r.droppedIds.includes("u1") && !r.droppedIds.includes("a1"));
});
