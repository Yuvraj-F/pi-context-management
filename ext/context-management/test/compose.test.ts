// context-management composes the standalones and routes /cm. Run: node --test ext/context-management/test/
import assert from "node:assert/strict";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakePi, tmpProject } from "../../memory/test/helpers.ts";
import contextManagement from "../index.ts";

const setup = () => {
  const cwd = tmpProject();
  const h = fakePi();
  contextManagement(h.pi);
  const notes: string[] = [];
  const ctx = { cwd, ui: { notify: (t: string) => void notes.push(t), confirm: async () => false } }; // the user answers No
  const cm = (args: string) => h.commands.get("cm").handler(args, ctx);
  return { cwd, h, notes, ctx, cm };
};

test("registers memory (tools + /memory, /backlog), thinker, workspace and the /cm router", () => {
  const { h } = setup();
  assert.deepEqual([...h.tools.keys()].sort(), ["memory_add", "memory_edit", "memory_fact", "memory_search", "memory_task", "plan_add", "plan_remove", "plan_update", "stage_done"]);
  for (const c of ["memory", "backlog", "think", "workspace", "flow", "cm", "context-management"]) assert.ok(h.commands.has(c), c);
  for (const e of ["session_start", "before_agent_start", "turn_end", "tool_call"]) assert.ok(h.handlers.has(e), e);
  assert.equal(h.commands.get("cm"), h.commands.get("context-management"));
});

test("/cm init creates the memory store and switches the thinker on", async () => {
  const { cwd, notes, cm, h, ctx } = setup();
  await h.fire("session_start", {}, ctx);
  await cm("init");
  assert.equal(notes.length, 1); // one combined message
  assert.match(notes[0], /memory: initialized/);
  assert.match(notes[0], /thinker: enabled/);
  assert.match(notes[0], /workspace: nothing to initialise/);
  assert.ok(existsSync(join(cwd, ".pi/memory/facts.md")));
  assert.ok(existsSync(join(cwd, ".pi/think/enabled")));
});

test("/cm status combines all three parts", async () => {
  const { notes, cm } = setup();
  await cm("");
  assert.equal(notes.length, 1);
  assert.match(notes[0], /no store/); // memory
  assert.match(notes[0], /thinker: OFF/);
  assert.match(notes[0], /Sandbox: ON/);
  assert.match(notes[0], /flow: no effort in progress/);
});

test("/cm <part> <args> forwards to that part's command", async () => {
  const { cwd, notes, cm } = setup();
  await cm("think on");
  assert.match(notes.at(-1)!, /thinker: enabled/);
  assert.ok(existsSync(join(cwd, ".pi/think/enabled")));
  await cm("think off");
  assert.match(notes.at(-1)!, /thinker: disabled/);
  await cm("memory init");
  assert.match(notes.at(-1)!, /memory: initialized/);
  await cm("backlog");
  assert.match(notes.at(-1)!, /Backlog is empty/);
});

test("/cm unlock and /cm lock toggle both guards for the session; unknown subcommand shows usage", async () => {
  const { notes, cm, h, cwd, ctx } = setup();
  await h.commands.get("cm").handler("memory init", ctx);
  await h.fire("session_start", {}, ctx);
  const blockedBefore = await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx);
  assert.equal(blockedBefore?.block, true);
  await cm("unlock");
  assert.match(notes.at(-1)!, /lock-down LIFTED/);
  assert.match(notes.at(-1)!, /sandbox LIFTED/);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx), undefined);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: join(cwd, ".pi/memory/facts.md") } }, ctx), undefined);
  await cm("lock");
  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx))?.block, true);
  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: join(cwd, ".pi/memory/facts.md") } }, ctx))?.block, true);
  await cm("bogus");
  assert.match(notes.at(-1)!, /^Usage: \/cm/);
});

test("/cm unlock persists across sessions (file-based); /cm lock restores the sandbox", async () => {
  const { cm, h, ctx } = setup();
  await cm("unlock");
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx), undefined);
  await h.fire("session_start", {}, ctx); // resume keeps the lifted sandbox: the unlock marker file is the state
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx), undefined);
  await cm("lock");
  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx))?.block, true);
});

test("with the thinker on, sections from every part reach the prompt (no handler may replace systemPrompt)", async () => {
  process.env.PI_THINKER = "1";
  process.env.PI_THINKER_LEDGER = "1"; // ledger+recall parked by default; this suite exercises them
  try {
    const { cwd, h, ctx } = setup();
    await h.commands.get("cm").handler("memory init", ctx);
    writeFileSync(join(cwd, "README.md"), "# proj\n\nCodeword PINEAPPLE.\n");
    await h.commands.get("cm").handler("flow plan build something small and useful", ctx);
    await h.fire("session_start", {}, ctx);
    const ev = { systemPrompt: "sys", systemPromptOptions: { sections: {} as Record<string, string | undefined> }, messageType: "user", prompt: "x" };
    const ret = await h.fire("before_agent_start", ev, ctx);
    assert.equal(ret, undefined, "a handler returned systemPrompt, which would discard later handlers' sections");
    for (const k of ["memory", "thinker", "workspace", "flow"]) assert.ok(ev.systemPromptOptions.sections[k], `missing section ${k}`);
    assert.match(ev.systemPromptOptions.sections.flow!, /PLAN stage/);
  } finally {
    delete process.env.PI_THINKER;
    delete process.env.PI_THINKER_LEDGER;
  }
});

test("end of run: memory checkpoint and README note ride on the run; the thinker collapses only at the last settle", async () => {
  process.env.PI_THINKER = "1";
  process.env.PI_THINKER_LEDGER = "1"; // the ledger is parked by default; this suite exercises it
  const { cwd, h, ctx, cm } = setup();
  await h.fire("session_start", {}, ctx);
  await cm("init");
  writeFileSync(join(cwd, "README.md"), "# p\n");
  mkdirSync(join(cwd, "tools"), { recursive: true });
  writeFileSync(join(cwd, "tools/a.py"), "");
  writeFileSync(join(cwd, "tools/README.md"), "# t\n");
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(cwd, "tools/README.md"), old, old);

  // boundary handlers run in registration order and see the proposal so far, as pi's emitBoundary does
  const boundary = async (name: string, event: any) => {
    let state = { entries: [] as any[], continue: false };
    for (const handler of h.handlers.get(name) ?? []) {
      const r = await handler({ ...event, ...state }, ctx);
      if (r?.entries) state.entries = r.entries;
      if (r?.continue !== undefined) state.continue = r.continue;
    }
    return state;
  };
  const toolTurn = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall" }] };
  const finalTurn = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };

  await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: "x" }, ctx);
  await h.fire("agent_start", {}, ctx);
  await h.fire("tool_execution_start", { toolCallId: "t1", toolName: "write", args: { path: "tools/a.py" } }, ctx);
  await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
  await h.fire("tool_execution_end", { toolCallId: "t1", toolName: "write", isError: false }, ctx);
  await boundary("turn_end", { message: toolTurn, messageEntryId: "c1", toolResultEntryIds: ["r1"] });
  await boundary("turn_end", { message: finalTurn, messageEntryId: "a1", toolResultEntryIds: [] });

  const first = await boundary("agent_before_settle", { outcome: "completed" });
  assert.equal(first.continue, true);
  assert.deepEqual(first.entries.map((e: any) => e.customType), ["memory-checkpoint", "workspace-readme"]);
  assert.ok(!first.entries.some((e: any) => e.type === "context_edit"), "the run's tool calls stay in context during the follow-up");

  // the continuation: the agent answers the follow-ups, then the run settles for real
  await h.fire("agent_start", {}, ctx);
  await h.fire("tool_execution_start", { toolCallId: "t2", toolName: "memory_task", args: {} }, ctx);
  await h.fire("tool_execution_end", { toolCallId: "t2", toolName: "memory_task", isError: false }, ctx);
  await boundary("turn_end", { message: toolTurn, messageEntryId: "c2", toolResultEntryIds: ["r2"] });
  await boundary("turn_end", { message: finalTurn, messageEntryId: "a2", toolResultEntryIds: [] });
  const last = await boundary("agent_before_settle", { outcome: "completed" });
  assert.equal(last.continue, false);
  assert.deepEqual(last.entries.filter((e: any) => e.type === "context_edit").map((e: any) => e.targetId), ["c1", "r1", "c2", "r2"]);
  assert.equal(last.entries.at(-1).customType, "thinker-ledger"); // the rolling ledger rides on the settle
  delete process.env.PI_THINKER;
  delete process.env.PI_THINKER_LEDGER;
});
