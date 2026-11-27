// Behavior tests for the memory extension modules and hook wiring. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import memory from "../index.ts";
import { guardCheck, bashStoreWriteCheck } from "../src/guard.ts";
import { initStore } from "../src/init.ts";
import { lintStore } from "../src/lint.ts";
import { rollup } from "../src/rollup.ts";
import { generateIndex } from "../src/indexgen.ts";
import { scanArchive, scanStore, storeRootOf } from "../src/store.ts";
import { GOOD_TASK, fakePi, put, tmpProject } from "./helpers.ts";

test("initStore scaffolds the store, is idempotent, and writes INDEX.md", () => {
  const cwd = tmpProject();
  const msg = initStore(cwd);
  assert.match(msg, /initialized/);
  const root = storeRootOf(cwd);
  for (const f of ["facts.md", "decisions.md", "pitfalls.md", "INDEX.md"]) assert.ok(existsSync(join(root, f)), f);
  assert.match(initStore(cwd), /already initialized/);
});

test("scan + index: tasks sorted active before done, findings listed", () => {
  const cwd = tmpProject();
  initStore(cwd);
  put(storeRootOf(cwd), {
    "tasks/b.md": GOOD_TASK("done", "2026-11-01", "description: finished it\n"),
    "tasks/a.md": GOOD_TASK("active", "2026-11-20"),
    "findings/2026-11-01-x.md": "---\ndescription: a specific finding line here\n---\n# Finding x\n",
  });
  const root = storeRootOf(cwd);
  const idx = generateIndex(scanStore(root), scanArchive(root));
  assert.ok(idx.indexOf("tasks/a.md") < idx.indexOf("tasks/b.md"));
  assert.match(idx, /findings\/2026-11-01-x\.md\) — a specific finding line here/);
});

test("lint: stale active task and missing done description are reported", () => {
  const cwd = tmpProject();
  initStore(cwd);
  put(storeRootOf(cwd), {
    "tasks/old.md": GOOD_TASK("active", "2026-01-01"),
    "tasks/nodesc.md": GOOD_TASK("done", "2026-11-01"),
  });
  const root = storeRootOf(cwd);
  const e = scanStore(root);
  const codes = lintStore(e, generateIndex(e), "2026-11-27", new Set(), [], []).map((f) => f.code);
  assert.ok(codes.includes("task-stale"));
  assert.ok(codes.includes("task-description"));
});

test("rollup archives oldest done tasks beyond the threshold, keeps the newest", () => {
  const cwd = tmpProject();
  initStore(cwd);
  const files: Record<string, string> = {};
  for (let i = 1; i <= 17; i++) {
    const n = String(i).padStart(2, "0");
    files[`tasks/t${n}.md`] = GOOD_TASK("done", `2026-10-${n}`, "description: done thing\n");
  }
  put(storeRootOf(cwd), files);
  const root = storeRootOf(cwd);
  const r = rollup(root, scanStore(root));
  assert.match(r.message ?? "", /archived 9 done tasks/);
  assert.ok(existsSync(join(root, "tasks/archive/t01.md")));
  assert.ok(existsSync(join(root, "tasks/t17.md")));
  assert.ok(existsSync(join(root, "tasks/archive/INDEX.md")));
});

test("guard: INDEX.md, write-over-existing, off-layout, edit-without-read are blocked", () => {
  const cwd = tmpProject();
  initStore(cwd);
  const root = storeRootOf(cwd);
  const g = (tool: string, p: string, known = new Map<string, string>()) => guardCheck(root, tool, join(root, p), cwd, known, true);
  assert.match(g("edit", "INDEX.md") ?? "", /generated/);
  assert.match(g("write", "facts.md") ?? "", /not allowed/);
  assert.match(g("write", "bogus/x.md") ?? "", /layout/);
  assert.match(g("edit", "facts.md") ?? "", /Read .* before editing/);
  assert.equal(g("write", "tasks/new-task.md"), null);
  assert.match(bashStoreWriteCheck("echo x >> .pi/memory/facts.md", cwd) ?? "", /bash/);
  assert.equal(bashStoreWriteCheck("cat .pi/memory/facts.md", cwd), null);
});

test("extension wiring: injects contract+index, guards via tool_call, lints at turn_end", async () => {
  const cwd = tmpProject();
  const ctx = { cwd };
  const h = fakePi();
  memory(h.pi);
  assert.ok(h.commands.has("memory-old") && h.commands.has("backlog"));

  // no store → nothing injected
  const sections: Record<string, string | undefined> = { memory: "stale" };
  await h.fire("before_agent_start", { systemPromptOptions: { sections }, messageType: "user", prompt: "hi" }, ctx);
  assert.equal(sections.memory, undefined);

  // with store → contract + index, and the write trigger hint
  initStore(cwd);
  await h.fire("session_start", {}, ctx);
  const s2: Record<string, string | undefined> = {};
  await h.fire("before_agent_start", { systemPromptOptions: { sections: s2 }, messageType: "user", prompt: "remember that X" }, ctx);
  assert.match(s2.memory ?? "", /Project memory/);
  assert.match(s2.memory ?? "", /facts\.md/);
  assert.ok(s2.memory_write_hint);

  // guard blocks writing INDEX.md
  const blocked = await h.fire("tool_call", { toolName: "write", input: { path: join(storeRootOf(cwd), "INDEX.md") } }, ctx);
  assert.equal(blocked?.block, true);

  // a malformed task gets linted at turn_end
  put(storeRootOf(cwd), { "tasks/bad.md": "---\nstatus active\n---\n# bad\n" });
  await h.fire("turn_end", {}, ctx);
  assert.ok(h.sent.some((m) => m.customType === "memory-lint" && /malformed/.test(m.content)));
  assert.ok(readFileSync(join(storeRootOf(cwd), "INDEX.md"), "utf8").includes("# Memory Index"));
});
