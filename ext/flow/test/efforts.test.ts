// Several efforts: list, adopt a Slice-1 effort, park and resume, git preflight. Real git, real files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { put, tmpProject } from "../../memory/test/helpers.ts";
import { listEfforts, listText, openEffort } from "../src/efforts.ts";
import { beginImplement, start } from "../src/engine.ts";
import { type LoopUi } from "../src/loop.ts";
import { newPlan, parsePlan, renderPlan, type Item } from "../src/plan.ts";
import { readState, setActive } from "../src/state.ts";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo(): string {
  const cwd = tmpProject();
  sh(cwd, "init", "-q", "-b", "main");
  sh(cwd, "config", "user.email", "t@example.com");
  sh(cwd, "config", "user.name", "T");
  sh(cwd, "config", "commit.gpgsign", "false");
  put(cwd, { "README.md": "# p\n" });
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "init");
  return cwd;
}
const item = (id: string, over: Partial<Item> = {}): Item => ({ id, title: `item ${id}`, status: "todo", deps: [], spec: null, verify: null, body: "", ...over });
/** A Slice-1 effort: README, spec, plan with no verify lines, no flow state. */
function slice1(cwd: string, slug: string, items: Item[]) {
  const p = newPlan("T");
  p.items = items;
  put(cwd, { [`work/${slug}/README.md`]: `# ${slug}\n`, [`work/${slug}/spec.md`]: "# Spec\n", [`work/${slug}/plan.md`]: renderPlan(p) });
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", `plan ${slug}`);
}
const ui = (inputs: Array<string | undefined> = [], confirm = true) => {
  const notes: string[] = [];
  const titles: string[] = [];
  const u: LoopUi = { confirm: async () => confirm, input: async (t) => (titles.push(t), inputs.shift()), notify: (t) => void notes.push(t) };
  return { u, notes, titles };
};
const planOf = (cwd: string, slug: string) => parsePlan(readFileSync(join(cwd, `work/${slug}/plan.md`), "utf8")).plan;

test("list: efforts from work/, with items done/total and their status", () => {
  const cwd = repo();
  slice1(cwd, "a", [item("WI-1", { status: "done" }), item("WI-2")]);
  slice1(cwd, "b", []);
  setActive(cwd, beginImplement(start("a", "work/a")));
  const l = listEfforts(cwd);
  assert.deepEqual(l.map((e) => [e.slug, e.status, e.done, e.items]), [["a", "active", 1, 2], ["b", "idle", 0, 0]]);
  assert.match(listText(cwd), /\* a — 1\/2 items · active/);
});

test("open: adopts a Slice-1 effort — asks for each missing verify (free text; blank = leave unset), branch + commit", async () => {
  const cwd = repo();
  slice1(cwd, "old", [item("WI-1", { status: "done" }), item("WI-2"), item("WI-3")]);
  const { u, titles } = ui(["node --test t.test.ts", ""]); // WI-2 gets free text, WI-3 left unset
  const r = await openEffort(cwd, "old", u);
  assert.equal(r.ok, true, r.message);
  assert.equal(titles.length, 2); // WI-2 and WI-3 are asked once each; the done item is not
  const p = planOf(cwd, "old");
  assert.deepEqual(p.items.map((i) => i.verify), [null, "node --test t.test.ts", null]);
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/old");
  assert.match(sh(cwd, "log", "-1", "--format=%s"), /old adopted/);
  const a = readState(cwd).active!;
  assert.deepEqual([a.slug, a.stage, a.git?.base, a.git?.branch], ["old", "implement", "main", "effort/old"]);
});

test("open: declining 'approved' adopts into the plan stage; giving up on a check changes nothing", async () => {
  const cwd = repo();
  slice1(cwd, "x", [item("WI-1")]);
  const plan = await openEffort(cwd, "x", ui([], false).u);
  assert.equal(plan.ok && plan.flow.stage, "plan");
  const cwd2 = repo();
  slice1(cwd2, "y", [item("WI-1")]);
  const r = await openEffort(cwd2, "y", ui([undefined]).u); // dialog dismissed
  assert.equal(r.ok, false);
  assert.equal(readState(cwd2).active, null);
  assert.equal(sh(cwd2, "branch", "--show-current"), "main");
  assert.equal(planOf(cwd2, "y").items[0].verify, null);
});

test("open: the running effort is parked with its position; opening it again resumes there, on its branch", async () => {
  const cwd = repo();
  slice1(cwd, "one", [item("WI-1", { verify: "test -f a.txt" })]);
  slice1(cwd, "two", [item("WI-1", { verify: "test -f b.txt" })]);
  assert.equal((await openEffort(cwd, "one", ui().u)).ok, true);
  setActive(cwd, { ...readState(cwd).active!, item: "WI-1", round: 2, phase: "working" });
  const r = await openEffort(cwd, "two", ui().u);
  assert.equal(r.ok, true);
  assert.match(r.message, /one is parked/);
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/two");
  const st = readState(cwd);
  assert.equal(st.active!.slug, "two");
  assert.deepEqual([st.parked.one.item, st.parked.one.round, st.parked.one.phase], ["WI-1", 2, "paused"]);
  // state writes through setActive keep the parked effort
  setActive(cwd, { ...st.active!, round: 1 });
  assert.ok(readState(cwd).parked.one);
  const back = await openEffort(cwd, "one", ui().u);
  assert.equal(back.ok, true);
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/one");
  const st2 = readState(cwd);
  assert.deepEqual([st2.active!.slug, st2.active!.item, st2.active!.round], ["one", "WI-1", 2]);
  assert.deepEqual(Object.keys(st2.parked), ["two"]);
  assert.match(listText(cwd), /two — 0\/1 items · parked/);
});

test("open: refuses on a dirty tree, an unknown slug and a malformed plan; changes nothing", async () => {
  const cwd = repo();
  slice1(cwd, "e", [item("WI-1")]);
  assert.match((await openEffort(cwd, "nope", ui().u)).message, /no effort "nope"/);
  put(cwd, { "dirty.txt": "x" });
  const d = await openEffort(cwd, "e", ui().u);
  assert.equal(d.ok, false);
  assert.match(d.message, /uncommitted/);
  assert.equal(readState(cwd).active, null);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "x");
  put(cwd, { "work/bad/README.md": "# bad\n", "work/bad/plan.md": "## WI-1 broken\n- deps: nonsense\n" });
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "bad");
  const m = await openEffort(cwd, "bad", ui().u);
  assert.equal(m.ok, false);
  assert.match(m.message, /malformed/);
  assert.equal(readState(cwd).active, null);
});

test("open: without git (project is not a repo root) it still adopts and parks", async () => {
  const cwd = tmpProject();
  const p = newPlan("T");
  p.items = [item("WI-1", { verify: "test -f a" })];
  put(cwd, { "work/n/README.md": "# n\n", "work/n/plan.md": renderPlan(p) });
  const r = await openEffort(cwd, "n", ui().u);
  assert.equal(r.ok, true, r.message);
  assert.equal(readState(cwd).active!.git, null);
});
