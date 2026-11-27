// Store model, index, lint, rollup, guard. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bashStoreWriteCheck, lockdownCheck } from "../src/guard.ts";
import { generateIndex, truncateForInjection } from "../src/indexgen.ts";
import { ensureStore, initStore } from "../src/init.ts";
import { lintStore } from "../src/lint.ts";
import { rollup } from "../src/rollup.ts";
import { isLegacyLayout, resolveInside, scanArchive, scanStore, storeRootOf } from "../src/store.ts";
import { GOOD_TASK, put, tmpProject } from "./helpers.ts";

const lint = (root: string, today = "2026-11-27") => {
  const e = scanStore(root);
  const a = scanArchive(root);
  return lintStore(e, generateIndex(e, a), today, new Set(), a, []);
};

test("initStore scaffolds the four catch-alls + INDEX.md, is idempotent", () => {
  const cwd = tmpProject();
  assert.match(initStore(cwd), /initialized/);
  const root = storeRootOf(cwd);
  for (const f of ["facts.md", "decisions.md", "pitfalls.md", "findings.md", "INDEX.md"]) assert.ok(existsSync(join(root, f)), f);
  assert.ok(existsSync(join(root, "tasks")));
  assert.match(initStore(cwd), /already initialized/);
  assert.deepEqual(ensureStore(root), []);
});

test("scan classifies project / task-overview / task-file, ignores artifacts, archive and non-md", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  put(root, {
    "tasks/a/overview.md": GOOD_TASK("active", "2026-11-20"),
    "tasks/a/decisions.md": "# a: decisions\n",
    "tasks/a/notes.txt": "artifact",
    "tasks/a/review.md": "# artifact md\n",
    "tasks/archive/old/overview.md": GOOD_TASK("done", "2026-01-01", "description: finished\n"),
    "audit.jsonl": "{}\n",
  });
  const kinds = scanStore(root).map((e) => `${e.kind}:${e.path}`);
  assert.ok(kinds.includes("task-overview:tasks/a/overview.md"));
  assert.ok(kinds.includes("task-file:tasks/a/decisions.md"));
  assert.ok(!kinds.some((k) => k.includes("notes.txt") || k.includes("review.md") || k.includes("archive") || k.includes("audit")));
  assert.deepEqual(scanArchive(root).map((a) => a.slug), ["old"]);
});

test("index: tasks active-first with files list; archive summary line", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  put(root, {
    "tasks/b/overview.md": GOOD_TASK("done", "2026-11-01", "description: finished it\n"),
    "tasks/a/overview.md": GOOD_TASK("active", "2026-11-20"),
    "tasks/a/decisions.md": "# a: decisions\n",
    "tasks/archive/old/overview.md": GOOD_TASK("done", "2026-01-01", "description: finished\n"),
  });
  const idx = generateIndex(scanStore(root), scanArchive(root));
  assert.ok(idx.indexOf("tasks/a/overview.md") < idx.indexOf("tasks/b/overview.md"));
  assert.match(idx, /active \(updated 2026-11-20\) — files: decisions/);
  assert.match(idx, /\[archive\]\(tasks\/archive\/\) — 1 done tasks \(2026-01-01–2026-01-01\)/);
});

test("lint: stale task, missing description, missing overview, bad slug", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  put(root, {
    "tasks/old/overview.md": GOOD_TASK("active", "2026-01-01"),
    "tasks/nodesc/overview.md": GOOD_TASK("done", "2026-11-01"),
    "tasks/orphan/facts.md": "# orphan: facts\n",
    "tasks/Bad_Slug/overview.md": GOOD_TASK("active", "2026-11-27"),
  });
  const codes = lint(root).map((f) => f.code);
  for (const c of ["task-stale", "task-description", "missing-overview", "invalid-slug"]) assert.ok(codes.includes(c), c);
});

test("rollup archives whole task dirs (artifacts included), oldest first", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  const files: Record<string, string> = {};
  for (let i = 1; i <= 17; i++) {
    const n = String(i).padStart(2, "0");
    files[`tasks/t${n}/overview.md`] = GOOD_TASK("done", `2026-10-${n}`, "description: done thing\n");
  }
  files["tasks/t01/review.txt"] = "artifact";
  put(root, files);
  const r = rollup(root, scanStore(root));
  assert.equal(r.moved.length, 9);
  assert.ok(existsSync(join(root, "tasks/archive/t01/review.txt")));
  assert.ok(existsSync(join(root, "tasks/t17/overview.md")));
  assert.equal(scanArchive(root).length, 9);
});

test("truncateForInjection drops trailing task lines, never project lines", () => {
  const body = ["## Project", "", "- [facts](facts.md)", "", "## Tasks", "", ...Array.from({ length: 800 }, (_, i) => `- [t${i}](tasks/t${i}/overview.md) — active (updated 2026-11-01) ${"x".repeat(40)}`), ""].join("\n");
  const out = truncateForInjection(body);
  assert.ok(Buffer.byteLength(out) <= 16 * 1024);
  assert.match(out, /- \[facts\]\(facts\.md\)/);
  assert.match(out, /more tasks not shown/);
});

test("resolveInside rejects absolute, .. and symlink escapes", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  assert.throws(() => resolveInside(root, "/etc/passwd"), /absolute/);
  assert.throws(() => resolveInside(root, "../x.md"), /\.\./);
  mkdirSync(join(cwd, "outside"));
  symlinkSync(join(cwd, "outside"), join(root, "link"));
  assert.throws(() => resolveInside(root, "link/x.md"), /escapes/);
  assert.equal(resolveInside(root, "tasks/new/overview.md").endsWith("tasks/new/overview.md"), true);
});

test("legacy layout detection", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  assert.equal(isLegacyLayout(root), false);
  put(root, { "findings/2026-01-01-x.md": "# x\n" });
  assert.equal(isLegacyLayout(root), true);
});

test("lock-down: direct write/edit anywhere in the store is blocked, reads and other paths are not", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  for (const p of ["facts.md", "INDEX.md", "audit.jsonl", "tasks/x/overview.md", ".pi/memory/new.md"]) {
    assert.match(lockdownCheck(root, cwd, "write", join(root, p)) ?? lockdownCheck(root, cwd, "write", p) ?? "", /memory_\*/, p);
  }
  assert.match(lockdownCheck(root, cwd, "edit", join(root, "facts.md")) ?? "", /memory_\*/);
  assert.equal(lockdownCheck(root, cwd, "read", join(root, "facts.md")), null);
  assert.equal(lockdownCheck(root, cwd, "write", join(cwd, "src/app.ts")), null);
  assert.equal(lockdownCheck(root, cwd, "write", join(cwd, ".pi/memory-id")), null);
});

test("bash guard: store mutations blocked; reads, git index ops and look-alike paths pass", () => {
  assert.match(bashStoreWriteCheck("echo x >> .pi/memory/facts.md") ?? "", /memory_\*/);
  assert.match(bashStoreWriteCheck("sed -i s/a/b/ .pi/memory/facts.md") ?? "", /memory_\*/);
  assert.match(bashStoreWriteCheck("rm -rf .pi/memory") ?? "", /memory_\*/);
  assert.equal(bashStoreWriteCheck("cat .pi/memory/facts.md"), null);
  assert.equal(bashStoreWriteCheck("grep -r x .pi/memory/ 2>&1"), null);
  assert.equal(bashStoreWriteCheck("git add .pi/memory"), null);
  assert.equal(bashStoreWriteCheck("rm -f .pi/memory-id"), null);
  assert.equal(bashStoreWriteCheck("ls ext/memory"), null);
});
