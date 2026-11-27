// Extension wiring + migration. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import memory from "../index.ts";
import { ensureStore } from "../src/init.ts";
import { demoteHeadings, migrateStore } from "../src/migrate.ts";
import { isLegacyLayout, storeRootOf } from "../src/store.ts";
import { TOOL_NAMES } from "../src/tools.ts";
import { GOOD_TASK, fakePi, put, tmpProject } from "./helpers.ts";

const sectionsOf = async (h: ReturnType<typeof fakePi>, cwd: string, prompt = "hi") => {
  const sections: Record<string, string | undefined> = { memory: "stale" };
  await h.fire("before_agent_start", { systemPromptOptions: { sections }, messageType: "user", prompt }, { cwd });
  return sections;
};
const hasTools = (h: ReturnType<typeof fakePi>) => TOOL_NAMES.every((n) => h.active().includes(n));
const noTools = (h: ReturnType<typeof fakePi>) => TOOL_NAMES.every((n) => !h.active().includes(n));

test("no store → inert: nothing injected, tools not active; commands registered", async () => {
  const cwd = tmpProject();
  const h = fakePi();
  memory(h.pi);
  assert.ok(h.commands.has("memory") && h.commands.has("backlog"));
  assert.equal(h.tools.size, 5);
  await h.fire("session_start", {}, { cwd, ui: { notify() {} } });
  assert.ok(noTools(h));
  assert.equal((await sectionsOf(h, cwd)).memory, undefined);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: join(cwd, ".pi/memory/x.md") } }, { cwd }), undefined);
});

test("store present → auto-active: rules + index injected, tools active, direct edits blocked", async () => {
  const cwd = tmpProject();
  ensureStore(storeRootOf(cwd));
  const h = fakePi();
  memory(h.pi);
  await h.fire("session_start", {}, { cwd, ui: { notify() {} } });
  assert.ok(hasTools(h));
  const s = await sectionsOf(h, cwd, "remember that X");
  assert.match(s.memory ?? "", /Project memory/);
  assert.match(s.memory ?? "", /memory_add/);
  assert.match(s.memory ?? "", /\[facts\]\(facts\.md\)/);
  assert.ok(s.memory_write_hint);
  const blocked = await h.fire("tool_call", { toolName: "edit", input: { path: join(storeRootOf(cwd), "facts.md") } }, { cwd });
  assert.equal(blocked?.block, true);
  assert.equal((await h.fire("tool_call", { toolName: "bash", input: { command: "echo x > .pi/memory/facts.md" } }, { cwd }))?.block, true);
  assert.equal(await h.fire("tool_call", { toolName: "bash", input: { command: "cat .pi/memory/facts.md" } }, { cwd }), undefined);
});

test("MEMORY_UNLOCK=1 lifts the lock-down", async () => {
  const cwd = tmpProject();
  ensureStore(storeRootOf(cwd));
  const h = fakePi();
  memory(h.pi);
  await h.fire("session_start", {}, { cwd, ui: { notify() {} } });
  process.env.MEMORY_UNLOCK = "1";
  try {
    assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: join(storeRootOf(cwd), "facts.md") } }, { cwd }), undefined);
  } finally {
    delete process.env.MEMORY_UNLOCK;
  }
});

test("/memory off → fully inert (no prompt section, no tools, no guard); /memory on restores", async () => {
  const cwd = tmpProject();
  ensureStore(storeRootOf(cwd));
  const h = fakePi();
  memory(h.pi);
  const notes: string[] = [];
  const ctx = { cwd, ui: { notify: (t: string) => notes.push(t) } };
  await h.fire("session_start", {}, ctx);
  await h.commands.get("memory").handler("off", ctx);
  assert.match(notes.at(-1)!, /OFF/);
  assert.ok(noTools(h));
  assert.equal((await sectionsOf(h, cwd)).memory, undefined);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: join(storeRootOf(cwd), "facts.md") } }, ctx), undefined);
  await h.commands.get("memory").handler("", ctx);
  assert.match(notes.at(-1)!, /OFF/);
  await h.commands.get("memory").handler("on", ctx);
  assert.ok(hasTools(h));
  assert.match((await sectionsOf(h, cwd)).memory ?? "", /Project memory/);
});

test("/memory init creates the store and activates tools mid-session", async () => {
  const cwd = tmpProject();
  const h = fakePi();
  memory(h.pi);
  const notes: string[] = [];
  const ctx = { cwd, ui: { notify: (t: string) => notes.push(t) } };
  await h.fire("session_start", {}, ctx);
  assert.ok(noTools(h));
  await h.commands.get("memory").handler("init", ctx);
  assert.match(notes.at(-1)!, /initialized/);
  assert.ok(hasTools(h));
});

test("turn_end lints a malformed task and the agent is told once per signature cap", async () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  const h = fakePi();
  memory(h.pi);
  const ctx = { cwd, ui: { notify() {} } };
  await h.fire("session_start", {}, ctx);
  await h.fire("turn_end", {}, ctx); // baseline
  put(root, { "tasks/bad/overview.md": "---\nstatus active\n---\n# bad\n" });
  await h.fire("turn_end", {}, ctx);
  assert.ok(h.sent.some((m) => m.customType === "memory-lint" && /malformed/.test(m.content)));
});

const LEGACY = {
  "facts.md": "# facts\n",
  "decisions.md": "# decisions\n",
  "findings/2026-11-04-design.md": "---\ndescription: spec of the store layout\n---\n# memory system design\n\nIntro.\n\n## Layout\ntext\n",
  "findings/archive/2026-11-06-backlog.md": "---\ndescription: parked work items with state\n---\n# backlog\n\nbody\n",
  "tasks/alpha.md": GOOD_TASK("active", "2026-11-27"),
  "tasks/beta.md": GOOD_TASK("done", "2026-11-01", "description: finished\n"),
  "tasks/beta/review.md": "# artifact\n",
  "tasks/archive/old.md": GOOD_TASK("done", "2026-01-01", "description: ancient\n"),
  "tasks/archive/INDEX.md": "# old archive index\n",
};

test("migrate: old layout → new layout, with backup, dry run first", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  put(root, LEGACY);
  assert.equal(isLegacyLayout(root), true);

  const dry = migrateStore(cwd, true);
  assert.match(dry.report, /would move findings\/2026-11-04-design\.md → findings\.md/);
  assert.equal(isLegacyLayout(root), true); // untouched

  const r = migrateStore(cwd, false);
  assert.equal(r.ok, true, r.report);
  assert.equal(isLegacyLayout(root), false);
  assert.match(r.report, /backup: .*memory\.bak-/);
  const f = readFileSync(join(root, "findings.md"), "utf8");
  assert.match(f, /## 2026-11-04 \(memory system design\)\n\n> spec of the store layout\n\nIntro\.\n\n### Layout\ntext/);
  assert.match(f, /## 2026-11-06 \(backlog\)/);
  assert.ok(!existsSync(join(root, "findings")));
  assert.ok(existsSync(join(root, "tasks/alpha/overview.md")));
  assert.ok(existsSync(join(root, "tasks/beta/overview.md")) && existsSync(join(root, "tasks/beta/review.md")));
  assert.ok(existsSync(join(root, "tasks/archive/old/overview.md")));
  assert.ok(!existsSync(join(root, "tasks/archive/INDEX.md")));
  assert.match(readFileSync(join(root, "INDEX.md"), "utf8"), /tasks\/alpha\/overview\.md/);
  assert.match(migrateStore(cwd, false).report, /already uses the current layout/);
});

test("legacy store is paused (inert) until migrated", async () => {
  const cwd = tmpProject();
  put(storeRootOf(cwd), LEGACY);
  const h = fakePi();
  memory(h.pi);
  const notes: string[] = [];
  const ctx = { cwd, ui: { notify: (t: string) => notes.push(t) } };
  await h.fire("session_start", {}, ctx);
  assert.match(notes[0], /old layout/);
  assert.ok(noTools(h));
  assert.equal((await sectionsOf(h, cwd)).memory, undefined);
  await h.commands.get("memory").handler("migrate", ctx);
  assert.ok(hasTools(h));
});

test("demoteHeadings leaves fenced code alone and caps at H6", () => {
  assert.equal(demoteHeadings("## a\n```\n## not\n```\n###### z"), "### a\n```\n## not\n```\n###### z");
});
