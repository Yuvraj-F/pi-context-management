// Argument completion for /flow, /memory, /think, /workspace and the /cm router. Run: node --test ext/context-management/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePi, put, tmpProject } from "../../memory/test/helpers.ts";
import contextManagement from "../index.ts";

const setup = async () => {
  const cwd = tmpProject();
  const h = fakePi();
  contextManagement(h.pi);
  await h.fire("session_start", {}, { cwd, ui: { notify() {} } }); // flow learns the project dir here
  const values = async (cmd: string, prefix: string) => ((await h.commands.get(cmd).getArgumentCompletions(prefix)) ?? []).map((i: any) => i.value);
  return { cwd, h, values };
};

test("every command defines argument completion", async () => {
  const { h } = await setup();
  for (const c of ["flow", "memory", "think", "workspace", "cm", "context-management"]) assert.equal(typeof h.commands.get(c).getArgumentCompletions, "function", c);
});

test("/flow: subcommands (values are the full argument text; arg-taking words end in a space), nothing after a finished word", async () => {
  const { values } = await setup();
  assert.deepEqual(await values("flow", ""), ["plan ", "continue", "off"]);
  assert.deepEqual(await values("flow", "o"), ["off"]);
  assert.equal(await values("flow", "zzz").then((v) => v.length), 0);
  assert.equal((await values("flow", "plan build a thing")).length, 0);
  assert.equal((await values("flow", "continue x")).length, 0);
});

test("/memory, /think, /workspace complete their words; /memory migrate completes dry", async () => {
  const { values } = await setup();
  assert.deepEqual(await values("memory", ""), ["init", "on", "off", "lock", "unlock", "migrate "]);
  assert.deepEqual(await values("memory", "mi"), ["migrate "]);
  assert.deepEqual(await values("memory", "migrate "), ["migrate dry"]);
  assert.deepEqual(await values("memory", "migrate d"), ["migrate dry"]);
  assert.equal((await values("memory", "migrate x")).length, 0);
  assert.equal((await values("memory", "init x")).length, 0);
  assert.deepEqual(await values("think", ""), ["on", "off"]);
  assert.deepEqual(await values("think", "of"), ["off"]);
  assert.deepEqual(await values("workspace", ""), ["allow", "deny", "lock", "unlock", "allowlist"]);
  assert.deepEqual(await values("workspace", "un"), ["unlock"]);
  assert.deepEqual(await values("workspace", "al"), ["allow", "allowlist"]);
});

test("/cm: its own words first, then the part's completions with the part name kept", async () => {
  const { cwd, values } = await setup();
  assert.deepEqual(await values("cm", ""), ["status", "init", "lock", "unlock", "memory ", "think ", "workspace ", "flow ", "backlog"]);
  assert.deepEqual(await values("cm", "fl"), ["flow "]);
  assert.deepEqual(await values("cm", "flow "), ["flow plan ", "flow continue", "flow off"]);
  assert.deepEqual(await values("cm", "think o"), ["think on", "think off"]);
  assert.deepEqual(await values("cm", "memory migrate "), ["memory migrate dry"]);
  assert.equal((await values("cm", "backlog ")).length, 0); // takes no argument
  assert.equal((await values("cm", "bogus ")).length, 0);
  assert.equal((await values("context-management", "th")).length, 1);
});
