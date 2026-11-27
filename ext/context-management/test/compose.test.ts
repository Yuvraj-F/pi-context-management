// context-management composes the standalones and routes /cm. Run: node --test ext/context-management/test/
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakePi, tmpProject } from "../../memory/test/helpers.ts";
import contextManagement from "../index.ts";

const setup = () => {
  const cwd = tmpProject();
  const h = fakePi();
  contextManagement(h.pi);
  const notes: string[] = [];
  const ctx = { cwd, ui: { notify: (t: string) => void notes.push(t) } };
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

test("a new session re-locks after /cm unlock", async () => {
  const { cm, h, ctx } = setup();
  await cm("unlock");
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx), undefined);
  await h.fire("session_start", {}, ctx);
  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx))?.block, true);
});

test("with the thinker on, sections from every part reach the prompt (no handler may replace systemPrompt)", async () => {
  process.env.PI_THINKER = "1";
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
  }
});
