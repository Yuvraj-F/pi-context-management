// Tool operations, atomic commit, search, audit. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ensureStore } from "../src/init.ts";
import { generateIndex } from "../src/indexgen.ts";
import { addEntry, editSection, setFact, setTask } from "../src/ops.ts";
import { searchMemory } from "../src/search.ts";
import { scanArchive, scanStore, storeRootOf } from "../src/store.ts";
import { createTools } from "../src/tools.ts";
import { put, tmpProject } from "./helpers.ts";

const T = "2026-11-27";
const generateIndexOf = (root: string) => generateIndex(scanStore(root), scanArchive(root));
const fresh = () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  ensureStore(root);
  return { cwd, root, text: (rel: string) => readFileSync(join(root, rel), "utf8") };
};

test("memory_add appends a dated, tagged section and regenerates the index", () => {
  const { root, text } = fresh();
  const r = addEntry(root, { kind: "decision", title: "use markdown", text: "Keep markdown as source of truth.", why: "human readable", provenance: "user" }, T);
  assert.equal(r.ok, true, r.message);
  assert.match(text("decisions.md"), /## 2026-11-27 \(use markdown\)\n\n\[user\] 2026-11-27: Keep markdown as source of truth\. Why: human readable\n$/);
  assert.match(text("INDEX.md"), /use markdown/);
  // same title same day → appended inside the same section, not a duplicate heading
  addEntry(root, { kind: "decision", title: "use markdown", text: "Second note.", provenance: "inferred" }, T);
  assert.equal((text("decisions.md").match(/## 2026-11-27 \(use markdown\)/g) ?? []).length, 1);
  assert.match(text("decisions.md"), /\[inferred\] 2026-11-27: Second note\./);
});

test("memory_add rejects bad input and leaves the store untouched", () => {
  const { root, text } = fresh();
  const before = text("decisions.md");
  for (const p of [
    { kind: "decision", title: "", text: "x", provenance: "user" },
    { kind: "decision", title: "t", text: "## sneaky heading", provenance: "user" },
    { kind: "decision", title: "t", text: "x", provenance: "me" },
    { kind: "nope", title: "t", text: "x", provenance: "user" },
    { kind: "decision", title: "t", text: "x", provenance: "user", task: "ghost" },
  ] as any[]) assert.equal(addEntry(root, p, T).ok, false, JSON.stringify(p));
  assert.equal(text("decisions.md"), before);
});

test("memory_fact replaces by key (case-insensitive) and adds new keys", () => {
  const { root, text } = fresh();
  setFact(root, { key: "Server flags", text: "np 1", provenance: "user" }, T);
  setFact(root, { key: "other", text: "x", provenance: "inferred" }, T);
  const r = setFact(root, { key: "server flags", text: "np 1 + mtp", provenance: "user" }, "2026-11-28");
  assert.equal(r.ok, true, r.message);
  const t = text("facts.md");
  assert.equal((t.match(/server flags/gi) ?? []).length, 1);
  assert.match(t, /\*\*server flags\*\* — np 1 \+ mtp/);
  assert.match(t, /\*\*other\*\*/);
  assert.equal(setFact(root, { key: "k", text: "two\nlines", provenance: "user" }, T).ok, false);
});

test("memory_task creates, updates, bumps updated, enforces description for done", () => {
  const { root, text } = fresh();
  assert.equal(setTask(root, { slug: "ctx-mgmt", status: "active" }, T).ok, false); // needs goal
  const c = setTask(root, { slug: "ctx-mgmt", status: "active", goal: "combine memory and think" }, T);
  assert.equal(c.ok, true, c.message);
  assert.match(text("tasks/ctx-mgmt/overview.md"), /^---\nstatus: active\nupdated: 2026-11-27\n---\n# ctx-mgmt\n\nGoal: combine memory and think/);
  const u = setTask(root, { slug: "ctx-mgmt", state: "modules done", next_steps: "- tests" }, "2026-11-28");
  assert.equal(u.ok, true, u.message);
  const t = text("tasks/ctx-mgmt/overview.md");
  assert.match(t, /updated: 2026-11-28/);
  assert.match(t, /## State\n\nmodules done\n/);
  assert.match(t, /## Next steps\n\n- tests\n/);
  const bad = setTask(root, { slug: "ctx-mgmt", status: "done" }, "2026-11-28");
  assert.equal(bad.ok, false); // done needs a description → rolled back
  assert.match(bad.message, /description/);
  assert.match(text("tasks/ctx-mgmt/overview.md"), /status: active/);
  assert.equal(setTask(root, { slug: "ctx-mgmt", status: "done", description: "shipped" }, "2026-11-28").ok, true);
  assert.match(text("INDEX.md"), /done \(updated 2026-11-28\) — shipped/);
});

test("task-level memory_add needs an existing task and creates the task file", () => {
  const { root, text } = fresh();
  setTask(root, { slug: "t1", status: "active", goal: "g" }, T);
  const r = addEntry(root, { kind: "pitfall", title: "cache miss", text: "symptom → cause → fix", provenance: "inferred", task: "t1" }, T);
  assert.equal(r.ok, true, r.message);
  assert.match(text("tasks/t1/pitfalls.md"), /^# t1: pitfalls\n\n## 2026-11-27 \(cache miss\)/);
  assert.match(text("INDEX.md"), /files: pitfalls/);
});

test("rejected writes roll back completely (no partial files, no leftover task dir)", () => {
  const { root } = fresh();
  const r = setTask(root, { slug: "broken", status: "done", goal: "g" }, T); // done without description
  assert.equal(r.ok, false);
  assert.equal(existsSync(join(root, "tasks/broken")), false);
});

test("a write is not blocked by lint problems that already existed", () => {
  const { root } = fresh();
  put(root, { "tasks/old/overview.md": "---\nstatus: active\nupdated: 2026-01-01\n---\n# old\n" }); // stale (advisory) + pre-existing
  const r = addEntry(root, { kind: "finding", title: "unrelated", text: "ok", provenance: "inferred" }, T);
  assert.equal(r.ok, true, r.message);
});

test("size-related lint (too many H2 titles) never blocks a new entry", () => {
  const { root } = fresh();
  for (let i = 0; i < 40; i++) {
    const r = addEntry(root, { kind: "decision", title: `decision number ${i} with a longish title`, text: "x", provenance: "inferred" }, T);
    assert.equal(r.ok, true, `#${i}: ${r.message}`);
  }
});

test("memory_edit replaces one section body; ambiguous or missing headings are rejected", () => {
  const { root, text } = fresh();
  addEntry(root, { kind: "decision", title: "alpha", text: "old text", provenance: "user" }, T);
  addEntry(root, { kind: "decision", title: "beta", text: "keep me", provenance: "user" }, T);
  const r = editSection(root, { file: "decisions.md", heading: "alpha", text: "superseded 2026-11-28: new text" }, T);
  assert.equal(r.ok, true, r.message);
  assert.match(text("decisions.md"), /\(alpha\)\n\nsuperseded 2026-11-28: new text\n/);
  assert.match(text("decisions.md"), /keep me/);
  assert.equal(editSection(root, { file: "decisions.md", heading: "gamma", text: "x" }, T).ok, false);
  assert.equal(editSection(root, { file: "INDEX.md", heading: "x", text: "x" }, T).ok, false);
  assert.equal(editSection(root, { file: "tasks/x/overview.md", heading: "x", text: "x" }, T).ok, false);
});

test("memory_edit on overview.md (with task) edits a task's Goal/State/Next steps like memory_task", () => {
  const { root, text } = fresh();
  setTask(root, { slug: "demo", status: "active", goal: "old goal", state: "(new)" }, T);
  const r = editSection(root, { file: "overview.md", heading: "State", task: "demo", text: "State updated." }, "2026-11-28");
  assert.equal(r.ok, true, r.message);
  const t = text("tasks/demo/overview.md");
  assert.match(t, /## State\n\nState updated\.\n/);
  assert.match(t, /updated: 2026-11-28/);
  assert.match(t, /Goal: old goal/);
  assert.match(text("INDEX.md"), /demo/);
  // Goal must stay one line; a valid one replaces the Goal line
  assert.equal(editSection(root, { file: "overview.md", heading: "Goal", task: "demo", text: "l1\nl2" }, T).ok, false);
  const g = editSection(root, { file: "overview.md", heading: "Next steps", task: "demo", text: "1. plan" }, "2026-11-29");
  assert.equal(g.ok, true, g.message);
  assert.match(text("tasks/demo/overview.md"), /## Next steps\n\n1\. plan\n/);
  // status is frontmatter, not a section: rejected with a pointer to memory_task
  assert.match(editSection(root, { file: "overview.md", heading: "Status", task: "demo", text: "x" }, T).message, /memory_task/);
  // unknown task / missing task param
  assert.match(editSection(root, { file: "overview.md", heading: "State", task: "nope", text: "x" }, T).message, /does not exist/);
  assert.equal(editSection(root, { file: "overview.md", heading: "State", text: "x" }, T).ok, false);
});

test("memory_search: ranks sections, returns verbatim path:lines, NOTHING FOUND otherwise", () => {
  const { root } = fresh();
  addEntry(root, { kind: "decision", title: "llama slot context cache", text: "np 1 means one slot; switching models evicts the cache.", provenance: "user" }, T);
  addEntry(root, { kind: "decision", title: "unrelated topic", text: "colors and fonts", provenance: "user" }, T);
  const out = searchMemory(root, "llama cache eviction");
  assert.match(out, /^\[1\] decisions\.md:\d+-\d+\n## 2026-11-27 \(llama slot context cache\)/);
  assert.ok(!out.includes("colors and fonts"));
  assert.match(searchMemory(root, "zzzqqq"), /NOTHING FOUND/);
  assert.match(searchMemory(root, "x"), /at least one word/);
});

test("tools: execute writes + audits; rejections are isError and audited", async () => {
  const { cwd, root } = fresh();
  const tools = Object.fromEntries(createTools().map((t) => [t.name, t]));
  assert.deepEqual(Object.keys(tools).sort(), ["memory_add", "memory_edit", "memory_fact", "memory_search", "memory_task"]);
  const ok: any = await tools.memory_add.execute("1", { kind: "finding", title: "t", text: "found it", provenance: "inferred" }, undefined, undefined, { cwd });
  assert.match(ok.content[0].text, /^saved \(findings\.md\)/);
  const bad: any = await tools.memory_add.execute("2", { kind: "finding", title: "", text: "x", provenance: "inferred" }, undefined, undefined, { cwd });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /^NOT saved:/);
  const lines = readFileSync(join(root, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].ok, true);
  assert.deepEqual(lines[0].changed, ["findings.md"]);
  assert.equal(lines[1].ok, false);
  // audit.jsonl itself never shows up as a store entry
  assert.ok(!readFileSync(join(root, "INDEX.md"), "utf8").includes("audit"));
  writeFileSync(join(root, "facts.md"), "# facts\n"); // direct human edit is fine
});

test("the goal can be updated, and the index shows it for active tasks (derived from the Goal line)", () => {
  const { root, text } = fresh();
  setTask(root, { slug: "alpha", status: "active", goal: "first goal wording" }, T);
  assert.match(text("INDEX.md"), /\[alpha\]\(tasks\/alpha\/overview\.md\) — active \(updated 2026-11-27\) — first goal wording/);
  const r = setTask(root, { slug: "alpha", goal: "a better, current goal" }, "2026-11-28");
  assert.equal(r.ok, true, r.message);
  assert.match(text("tasks/alpha/overview.md"), /^# alpha\n\nGoal: a better, current goal\n/m);
  assert.equal((text("tasks/alpha/overview.md").match(/^Goal:/gm) ?? []).length, 1);
  assert.match(text("INDEX.md"), /alpha\]\(tasks\/alpha\/overview\.md\) — active \(updated 2026-11-28\) — a better, current goal/);
  assert.equal(setTask(root, { slug: "alpha", goal: "two\nlines" }, T).ok, false);
  // done tasks show their outcome description, not the goal
  setTask(root, { slug: "alpha", status: "done", description: "shipped it" }, "2026-11-28");
  assert.match(text("INDEX.md"), /done \(updated 2026-11-28\) — shipped it/);
  assert.ok(!text("INDEX.md").includes("a better, current goal"));
  // a task without a Goal line (old stores) simply shows no extra text
  put(root, { "tasks/legacy/overview.md": "---\nstatus: active\nupdated: 2026-11-27\n---\n# legacy\n\nno goal line here\n" });
  assert.match(generateIndexOf(root), /legacy\]\(tasks\/legacy\/overview\.md\) — active \(updated 2026-11-27\)\n/);
});
