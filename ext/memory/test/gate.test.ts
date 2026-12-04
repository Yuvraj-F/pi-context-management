// Read-before-replace gate, end-of-run checkpoint, active-task block. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import memory from "../index.ts";
import { checkpointText, isMutating } from "../src/checkpoint.ts";
import { resetGate } from "../src/gate.ts";
import { ensureStore } from "../src/init.ts";
import { storeRootOf } from "../src/store.ts";
import { createTools } from "../src/tools.ts";
import { fakePi, tmpProject } from "./helpers.ts";

const setup = () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  const tools = Object.fromEntries(createTools().map((t) => [t.name, t]));
  const run = async (name: string, params: any): Promise<any> => tools[name].execute("id", params, undefined, undefined, { cwd });
  return { cwd, root, run, text: (rel: string) => readFileSync(join(root, rel), "utf8") };
};
const FACT = { key: "gpu", text: "RX 9070 XT", provenance: "user" };

test("memory_fact: a new key is added directly; replacing shows the stored line first and saves on re-send", async () => {
  const { run, text } = setup();
  assert.match((await run("memory_fact", FACT)).content[0].text, /^saved/);
  resetGate(); // a new run: what was written earlier is not "shown" any more
  const held = await run("memory_fact", { ...FACT, text: "RX 7900" });
  assert.equal(held.isError, true);
  assert.match(held.content[0].text, /^NOT saved: .*\*\*gpu\*\* — RX 9070 XT/s);
  assert.ok(!text("facts.md").includes("7900"));
  assert.match((await run("memory_fact", { ...FACT, text: "RX 7900" })).content[0].text, /^saved/);
  assert.match(text("facts.md"), /RX 7900/);
  // the agent knows what it just wrote: the next change to the same fact is not held again
  assert.match((await run("memory_fact", { ...FACT, text: "RX 8000" })).content[0].text, /^saved/);
});

test("memory_edit: the section is shown first; a change since it was shown holds the write again", async () => {
  const { run, root, text } = setup();
  await run("memory_add", { kind: "decision", title: "pick db", text: "use sqlite", provenance: "user" });
  const heading = text("decisions.md").match(/^## (.+)$/m)![1];
  const edit = { file: "decisions.md", heading, text: "use postgres" };
  const held = await run("memory_edit", edit);
  assert.equal(held.isError, true);
  assert.match(held.content[0].text, /use sqlite/);
  // someone changes the section after it was shown: the re-send is held again and shows the new text
  writeFileSync(join(root, "decisions.md"), text("decisions.md").replace("use sqlite", "use sqlite with WAL"));
  const again = await run("memory_edit", edit);
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /use sqlite with WAL/);
  assert.match((await run("memory_edit", edit)).content[0].text, /^saved/);
  assert.match(text("decisions.md"), /use postgres/);
});

test("memory_edit with a missing heading is not gated (the op explains what exists)", async () => {
  const { run } = setup();
  await run("memory_add", { kind: "finding", title: "t", text: "x", provenance: "user" });
  const r = await run("memory_edit", { file: "findings.md", heading: "nope", text: "y" });
  assert.match(r.content[0].text, /no section "nope"/);
});

test("memory_edit on overview.md is gated on the whole task file, like memory_task", async () => {
  const { run, text } = setup();
  await run("memory_task", { slug: "alpha", status: "active", goal: "g" });
  resetGate();
  const edit = { file: "overview.md", heading: "State", task: "alpha", text: "phase 1 done" };
  const held = await run("memory_edit", edit);
  assert.equal(held.isError, true);
  assert.match(held.content[0].text, /Goal: g/); // the whole overview is shown
  assert.ok(!text("tasks/alpha/overview.md").includes("phase 1 done"));
  assert.match((await run("memory_edit", edit)).content[0].text, /^saved/);
  assert.match(text("tasks/alpha/overview.md"), /phase 1 done/);
  // after the write the agent knows the file: the next overview edit is not held again
  assert.match((await run("memory_edit", { file: "overview.md", heading: "Next steps", task: "alpha", text: "1. plan" })).content[0].text, /^saved/);
});

test("memory_task: creating is direct; updating an existing task shows its stored text first", async () => {
  const { run, text } = setup();
  assert.match((await run("memory_task", { slug: "alpha", status: "active", goal: "g" })).content[0].text, /^saved/);
  resetGate();
  const upd = { slug: "alpha", state: "phase 1 done", next_steps: "phase 2" };
  const held = await run("memory_task", upd);
  assert.equal(held.isError, true);
  assert.match(held.content[0].text, /Goal: g/);
  assert.ok(!text("tasks/alpha/overview.md").includes("phase 1 done"));
  assert.match((await run("memory_task", upd)).content[0].text, /^saved/);
  assert.match(text("tasks/alpha/overview.md"), /phase 1 done/);
  // a second update right after: no new hold
  assert.match((await run("memory_task", { slug: "alpha", state: "phase 2 started" })).content[0].text, /^saved/);
});

test("a new run starts with nothing shown: the same replace is held again", async () => {
  const { run } = setup();
  await run("memory_fact", FACT);
  resetGate();
  await run("memory_fact", { ...FACT, text: "A" }); // held
  assert.match((await run("memory_fact", { ...FACT, text: "A" })).content[0].text, /^saved/);
  resetGate();
  assert.equal((await run("memory_fact", { ...FACT, text: "B" })).isError, true);
});

test("memory_add is never gated", async () => {
  const { run } = setup();
  for (const i of [1, 2]) assert.match((await run("memory_add", { kind: "finding", title: `t${i}`, text: "x", provenance: "user" })).content[0].text, /^saved/);
});

test("isMutating: writes, commits and redirects count; reads, memory tools and /dev/null redirects do not", () => {
  assert.equal(isMutating("write", { path: "a.ts" }), true);
  assert.equal(isMutating("edit", {}), true);
  assert.equal(isMutating("comfy_set", {}), true);
  assert.equal(isMutating("bash", { command: "git commit -m x" }), true);
  assert.equal(isMutating("bash", { command: "echo hi > out.txt" }), true);
  assert.equal(isMutating("bash", { command: "python3 - <<'EOF'\nprint(1)\nEOF" }), true);
  assert.equal(isMutating("bash", { command: "git status && git log --oneline" }), false);
  assert.equal(isMutating("bash", { command: "grep -rn foo src 2>/dev/null | head" }), false);
  assert.equal(isMutating("bash", { command: "node --test x 2>&1 | tail" }), false);
  assert.equal(isMutating("read", { path: "a" }), false);
  assert.equal(isMutating("comfy_list", {}), false);
  assert.equal(isMutating("memory_task", {}), false);
});

const run = async (h: ReturnType<typeof fakePi>, cwd: string, calls: Array<{ name: string; args: any; isError?: boolean }>) => {
  await h.fire("agent_start", {}, { cwd });
  calls.forEach(async () => {});
  let i = 0;
  for (const c of calls) {
    const toolCallId = `t${i++}`;
    await h.fire("tool_execution_start", { toolCallId, toolName: c.name, args: c.args }, { cwd });
    await h.fire("tool_execution_end", { toolCallId, toolName: c.name, isError: !!c.isError }, { cwd });
  }
  return h.fire("agent_before_settle", { entries: [{ type: "custom", customType: "x" }], outcome: "completed" }, { cwd });
};
const active = () => {
  const cwd = tmpProject();
  ensureStore(storeRootOf(cwd));
  const h = fakePi();
  memory(h.pi);
  return { cwd, h };
};

test("checkpoint: a run that changed things without writing memory is asked once, with the recorded changes", async () => {
  const { cwd, h } = active();
  const r = await run(h, cwd, [{ name: "read", args: { path: "a.ts" } }, { name: "write", args: { path: "a.ts" } }, { name: "bash", args: { command: "git commit -m fix" } }]);
  assert.equal(r.continue, true);
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[1].type, "custom_message");
  assert.equal(r.entries[1].customType, "memory-checkpoint");
  assert.match(r.entries[1].content, /- write a\.ts\n- bash git commit -m fix/);
  assert.ok(!r.entries[1].content.includes("- read"));
  // the continuation ends with no new changes: it is not asked again
  assert.equal(await h.fire("agent_before_settle", { entries: [], outcome: "completed" }, { cwd }), undefined);
});

test("checkpoint: asked once per prompt, even when the continuation itself changes things without writing memory", async () => {
  const { cwd, h } = active();
  await h.fire("before_agent_start", { systemPromptOptions: { sections: {} } }, { cwd });
  assert.equal((await run(h, cwd, [{ name: "write", args: { path: "a.ts" } }])).continue, true);
  assert.equal(await run(h, cwd, [{ name: "bash", args: { command: "git commit -m x" } }]), undefined); // the continuation's own edits
  await h.fire("before_agent_start", { systemPromptOptions: { sections: {} } }, { cwd }); // next prompt
  assert.equal((await run(h, cwd, [{ name: "write", args: { path: "b.ts" } }])).continue, true);
});

test("checkpoint: not asked when memory was written, when only reads happened, when a call failed, on abort, or when disabled", async () => {
  const { cwd, h } = active();
  assert.equal(await run(h, cwd, [{ name: "write", args: { path: "a" } }, { name: "memory_task", args: {} }]), undefined);
  assert.equal(await run(h, cwd, [{ name: "read", args: { path: "a" } }, { name: "bash", args: { command: "ls" } }]), undefined);
  assert.equal(await run(h, cwd, [{ name: "write", args: { path: "a" }, isError: true }]), undefined);
  // a memory write that the gate rejected (isError) does not count as consolidation
  assert.ok(await run(h, cwd, [{ name: "write", args: { path: "a" } }, { name: "memory_task", args: {}, isError: true }]));
  await h.fire("agent_start", {}, { cwd });
  await h.fire("tool_execution_start", { toolCallId: "z", toolName: "write", args: { path: "a" } }, { cwd });
  await h.fire("tool_execution_end", { toolCallId: "z", toolName: "write", isError: false }, { cwd });
  assert.equal(await h.fire("agent_before_settle", { entries: [], outcome: "aborted" }, { cwd }), undefined);
  process.env.MEMORY_CHECKPOINT = "0";
  try {
    assert.equal(await run(h, cwd, [{ name: "write", args: { path: "a" } }]), undefined);
  } finally {
    delete process.env.MEMORY_CHECKPOINT;
  }
});

test("checkpoint text lists at most the last 15 changes and tells the agent what to do", () => {
  const calls = Array.from({ length: 20 }, (_, i) => ({ name: "write", key: `f${i}.ts` }));
  const t = checkpointText(calls);
  assert.match(t, /last 15 of 20/);
  assert.ok(t.includes("f19.ts") && !t.includes("f4.ts"));
  assert.match(t, /memory_task/);
  assert.match(t, /nothing to store/);
});

test("active task state (State + Next steps of the newest active tasks) goes into the memory section", async () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  const tools = Object.fromEntries(createTools().map((t) => [t.name, t]));
  await tools.memory_task.execute("1", { slug: "alpha", status: "active", goal: "ship alpha" }, undefined, undefined, { cwd });
  await tools.memory_task.execute("2", { slug: "alpha", state: "parser done, tests red", next_steps: "fix the two failing tests" }, undefined, undefined, { cwd });
  await tools.memory_task.execute("3", { slug: "alpha", state: "parser done, tests red", next_steps: "fix the two failing tests" }, undefined, undefined, { cwd });
  await tools.memory_task.execute("4", { slug: "old", status: "backlog", goal: "later", description: "later thing" }, undefined, undefined, { cwd });
  const h = fakePi();
  memory(h.pi);
  const sections: Record<string, string | undefined> = {};
  await h.fire("before_agent_start", { systemPromptOptions: { sections }, messageType: "user", prompt: "hi" }, { cwd });
  assert.match(sections.memory ?? "", /## Active task state/);
  assert.match(sections.memory ?? "", /### alpha \(updated \d{4}-\d{2}-\d{2}\)\n(Goal: ship alpha\n)?State:\nparser done, tests red\nNext steps:\nfix the two failing tests/);
  assert.ok(!(sections.memory ?? "").includes("### old"));
});
