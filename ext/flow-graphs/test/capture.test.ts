import { test } from "node:test";
import assert from "node:assert/strict";
import { entriesSince, lastAssistantText, sessionRef, type EntryLike } from "../src/core/capture.ts";

const msg = (id: string, role: string, content: unknown): EntryLike => ({ id, type: "message", message: { role, content } });
const text = (t: string) => [{ type: "text", text: t }];
const call = [{ type: "toolCall", id: "c1", name: "node_done", arguments: {} }];

test("entriesSince: exclusive start id, null = all, unknown id = none (never guess)", () => {
  const es = [msg("a", "user", "x"), msg("b", "assistant", text("y")), msg("c", "toolResult", "z")];
  assert.deepEqual(entriesSince(es, "a").map((e) => e.id), ["b", "c"]);
  assert.deepEqual(entriesSince(es, null).map((e) => e.id), ["a", "b", "c"]);
  assert.deepEqual(entriesSince(es, "zzz"), []);
  assert.deepEqual(entriesSince(es, "c"), []);
});

test("lastAssistantText skips tool-call-only messages and non-assistant entries", () => {
  const es = [
    msg("1", "assistant", text("first answer")),
    msg("2", "assistant", [...text("final answer"), ...call]), // text + tool call: text counts
    msg("3", "toolResult", "ok"),
    msg("4", "assistant", call), // tool-call-only: skipped
    { id: "5", type: "custom_message" } as EntryLike,
  ];
  assert.equal(lastAssistantText(es), "final answer");
});

test("lastAssistantText: string content, blank text, nothing → null", () => {
  assert.equal(lastAssistantText([msg("1", "assistant", "plain string")]), "plain string");
  assert.equal(lastAssistantText([msg("1", "assistant", text("   "))]), null);
  assert.equal(lastAssistantText([msg("1", "user", text("not assistant"))]), null);
  assert.equal(lastAssistantText([]), null);
});

test("sessionRef: file, exclusive start, last id, count, stable content hash that changes with content", () => {
  const es = [msg("a", "user", "start"), msg("b", "assistant", text("one")), msg("c", "assistant", text("two"))];
  const r = sessionRef("/s.jsonl", es, "a");
  assert.equal(r.file, "/s.jsonl");
  assert.equal(r.fromId, "a");
  assert.equal(r.toId, "c");
  assert.equal(r.entries, 2);
  assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.equal(sessionRef("/s.jsonl", es, "a").hash, r.hash); // deterministic
  const edited = [es[0], es[1], msg("c", "assistant", text("TWO"))];
  assert.notEqual(sessionRef("/s.jsonl", edited, "a").hash, r.hash); // tamper-evident
  assert.equal(sessionRef("/s.jsonl", es, "c").toId, "c"); // empty span keeps the anchor
  assert.equal(sessionRef("/s.jsonl", es, "c").entries, 0);
});

test("lastTurnText: only text after the last user-side entry counts", async () => {
  const { lastTurnText } = await import("../src/core/capture.ts");
  const a = (id: string, text: string) => ({ id, type: "message", message: { role: "assistant", content: text } });
  assert.equal(lastTurnText([{ id: "u", type: "message", message: { role: "user", content: "go" } }, a("a", "work done")]), "work done");
  // a checkpoint exchange before an injected reply: nothing after the reply → null (caller falls back to the summary)
  assert.equal(lastTurnText([a("a", "Nothing to store"), { id: "m", type: "custom_message" }]), null);
  assert.equal(lastTurnText([a("a", "old"), { id: "m", type: "custom_message" }, a("b", "new")]), "new");
  assert.equal(lastTurnText([a("a", "no user entries at all")]), "no user entries at all");
});
