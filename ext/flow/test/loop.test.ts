// The implement loop: item picking, baseline, verify (command and review), rounds, git branch + commits. Real git, real commands.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakePi, put, tmpProject } from "../../memory/test/helpers.ts";
import flow from "../index.ts";
import { beginImplement, start, stageDone } from "../src/engine.ts";
import { branchFor, currentBranch, dirtyFiles, isRepoRoot } from "../src/git.ts";
import { recordReply } from "../src/engine.ts";
import { pickNext, startNextItem, verifyItem, type LoopUi } from "../src/loop.ts";
import { newPlan, parsePlan, renderPlan, type Item } from "../src/plan.ts";
import { readState } from "../src/state.ts";
import { runVerify } from "../src/verify.ts";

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
const item = (id: string, over: Partial<Item> = {}): Item => ({ id, title: `item ${id}`, status: "todo", deps: [], spec: null, verify: "test -f out.txt", body: "", ...over });
function plan(...items: Item[]) {
  const p = newPlan("T");
  p.items = items;
  return p;
}
function effort(cwd: string, items: Item[], git = true) {
  const dir = "work/e";
  put(cwd, { [`${dir}/README.md`]: "# E\n", [`${dir}/spec.md`]: "# Spec\n", [`${dir}/plan.md`]: renderPlan(plan(...items)) });
  if (git) {
    sh(cwd, "checkout", "-q", "-b", branchFor("e"));
    sh(cwd, "add", "-A");
    sh(cwd, "commit", "-q", "-m", "plan");
  }
  return beginImplement(start("e", dir, git ? { base: "main", branch: branchFor("e") } : null));
}
const ui = (over: Partial<LoopUi> = {}) => {
  const notes: string[] = [];
  const asked: string[] = [];
  const u: LoopUi = { confirm: async (t) => (asked.push(t), true), input: async () => undefined, notify: (t) => void notes.push(t), ...over };
  return { u, notes, asked };
};
const planOf = (cwd: string) => parsePlan(readFileSync(join(cwd, "work/e/plan.md"), "utf8")).plan;

test("pickNext: resumes the active item, else first todo with deps done; stuck and all-done are reported", () => {
  assert.equal((pickNext(plan(item("WI-1"), item("WI-2"))) as any).item.id, "WI-1");
  assert.equal((pickNext(plan(item("WI-1", { status: "active" }), item("WI-2"))) as any).item.id, "WI-1");
  assert.equal((pickNext(plan(item("WI-1", { status: "done" }), item("WI-2", { deps: ["WI-1"] }))) as any).item.id, "WI-2");
  assert.equal(pickNext(plan(item("WI-1", { status: "done" }))).kind, "all_done");
  assert.equal(pickNext(plan(item("WI-1", { status: "blocked" }), item("WI-2", { deps: ["WI-1"] }))).kind, "stuck");
});

test("runVerify: exit code decides; output is captured; timeouts are failures", () => {
  const cwd = tmpProject();
  assert.equal(runVerify(cwd, "exit 0").passed, true);
  const f = runVerify(cwd, "echo boom >&2; exit 3");
  assert.deepEqual([f.passed, f.code], [false, 3]);
  assert.match(f.output, /boom/);
  const t = runVerify(cwd, "sleep 5", 200);
  assert.equal(t.passed, false);
  assert.equal(t.timedOut, true);
});

test("git helpers: repo root only (a project nested in a repo is left alone); dirty check ignores .pi/", () => {
  const cwd = repo();
  assert.equal(isRepoRoot(cwd), true);
  assert.equal(currentBranch(cwd), "main");
  put(cwd, { "sub/x.txt": "x" });
  assert.equal(isRepoRoot(join(cwd, "sub")), false);
  assert.deepEqual(dirtyFiles(cwd).length, 1);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "x");
  put(cwd, { ".pi/flow/state.json": "{}" });
  assert.deepEqual(dirtyFiles(cwd), []);
});

test("loop: item starts active; failing check sends the output back; passing check commits and moves to the next item", async () => {
  const cwd = repo();
  const a0 = effort(cwd, [item("WI-1"), item("WI-2", { deps: ["WI-1"], verify: "test -f two.txt" })]);
  const { u } = ui();
  let s = await startNextItem(cwd, a0, u);
  assert.equal(s.end, null);
  assert.equal(s.flow.item, "WI-1");
  assert.match(s.message!, /Start work item WI-1/);
  assert.equal(planOf(cwd).items[0].status, "active");

  // agent claims done without doing the work → code runs the check, it fails, output goes back, round counted
  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, u);
  assert.equal(s.flow.round, 1);
  assert.equal(s.flow.phase, "working");
  assert.match(s.message!, /FAILED \(round 1\/3\)/);
  assert.match(s.flow.failure!, /exited with code 1/);
  assert.equal(planOf(cwd).items[0].status, "active");

  // the work happens → pass → committed with the item in the message, WI-2 started
  put(cwd, { "out.txt": "ok" });
  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, u);
  assert.equal(s.end, null);
  assert.equal(s.flow.item, "WI-2");
  assert.equal(s.flow.round, 0);
  assert.match(s.message!, /WI-1 verify ok and committed\. Start work item WI-2/);
  assert.match(sh(cwd, "log", "--format=%s", "-1"), /^WI-1: item WI-1 \(verify ok\)$/);
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/e");
  assert.equal(planOf(cwd).items[0].status, "done");
  assert.ok(dirtyFiles(cwd).every((f) => /work\/e\/plan/.test(f))); // only WI-2 being marked active (goes into WI-2's commit)

  // last item done → complete
  put(cwd, { "two.txt": "2" });
  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, u);
  assert.equal(s.end, "complete");
  assert.equal(s.flow.phase, "complete");
  assert.match(s.note!, /all 2 work items are done/);
  assert.equal(sh(cwd, "log", "--format=%s").split("\n").filter((l) => l.startsWith("WI-")).length, 2);
  assert.equal(sh(cwd, "log", "--format=%s", "main").split("\n")[0], "init"); // main untouched
});

test("loop: three failed rounds wait for the user's typed guidance, which resets the rounds", async () => {
  const cwd = repo();
  let s = await startNextItem(cwd, effort(cwd, [item("WI-1")]), ui().u);
  let a = s.flow;
  for (let i = 1; i <= 2; i++) {
    s = await verifyItem(cwd, { ...a, phase: "verifying" }, ui().u);
    a = s.flow;
    assert.equal(a.round, i);
  }
  s = await verifyItem(cwd, { ...a, phase: "verifying" }, ui({ input: async () => assert.fail("guidance must not use a blocking input") }).u);
  assert.equal(s.end, "waiting");
  assert.match(s.note!, /WI-1 failed its check 3 times[\s\S]*normal message/);
  assert.equal(s.flow.phase, "awaiting_reply");
  assert.equal(s.flow.round, 3);
  assert.equal(planOf(cwd).items[0].status, "active");
  // the user's reply: fresh rounds, feedback recorded, back to work
  const back = recordReply(s.flow, "try writing out.txt first");
  assert.equal(back.phase, "working");
  assert.equal(back.round, 0);
  assert.deepEqual(back.feedback, ["try writing out.txt first"]);
  assert.match(back.failure ?? "", /FAILED/);
  // the same item resumes (state saved mid-wait, then /flow continue after the reply)
  const resumed = await startNextItem(cwd, back, ui().u);
  assert.match(resumed.message!, /Continue work item WI-1/);
  assert.equal(resumed.flow.round, 0);
});

test("loop: baseline — a check that already passes asks the user; accepting keeps it, rejecting swaps in a new one", async () => {
  const cwd = repo();
  put(cwd, { "out.txt": "already" });
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "out exists");
  const a0 = effort(cwd, [item("WI-1")]);
  const keep = ui();
  let s = await startNextItem(cwd, a0, keep.u);
  assert.match(keep.asked[0], /WI-1 item WI-1: its check already passes/);
  assert.equal(planOf(cwd).items[0].verify, "test -f out.txt");
  assert.equal(s.end, null);

  const cwd2 = repo();
  put(cwd2, { "out.txt": "already" });
  sh(cwd2, "add", "-A");
  sh(cwd2, "commit", "-q", "-m", "out exists");
  const a2 = effort(cwd2, [item("WI-1")]);
  s = await startNextItem(cwd2, a2, ui({ confirm: async () => false, input: async () => "test -f new.txt" }).u);
  assert.equal(s.end, null);
  assert.equal(parsePlan(readFileSync(join(cwd2, "work/e/plan.md"), "utf8")).plan.items[0].verify, "test -f new.txt");

  // rejected and no replacement → paused, nothing started
  const cwd3 = repo();
  put(cwd3, { "out.txt": "already" });
  sh(cwd3, "add", "-A");
  sh(cwd3, "commit", "-q", "-m", "out exists");
  s = await startNextItem(cwd3, effort(cwd3, [item("WI-1")]), ui({ confirm: async () => false }).u);
  assert.equal(s.end, "paused");
  assert.equal(parsePlan(readFileSync(join(cwd3, "work/e/plan.md"), "utf8")).plan.items[0].status, "todo");
});

test("loop: an uncommitted tree stops a new item; review items go to the user's judgement with the diff", async () => {
  const cwd = repo();
  const a0 = effort(cwd, [item("WI-1", { verify: "review" })]);
  put(cwd, { "stray.txt": "x" });
  let s = await startNextItem(cwd, a0, ui().u);
  assert.equal(s.end, "paused");
  assert.match(s.note!, /uncommitted changes.*stray\.txt/);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "stray");

  s = await startNextItem(cwd, a0, ui().u);
  assert.equal(s.end, null);
  put(cwd, { "notes.md": "the work" });
  let shown = "";
  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, ui({ confirm: async (_t, body) => ((shown = body), false), input: async () => assert.fail("review feedback must not use a blocking input") }).u);
  assert.match(shown, /notes\.md/);
  assert.match(shown, /the work/);
  assert.equal(s.end, "waiting");
  assert.match(s.note!, /WI-1 was not approved\. What should change\?/);
  s = { ...s, flow: recordReply(s.flow, "add a title") };
  assert.deepEqual(s.flow.feedback, ["add a title"]);
  assert.equal(s.flow.round, 0); // user rejections do not count toward the automatic limit
  assert.equal(planOf(cwd).items[0].status, "active");

  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, ui().u);
  assert.equal(s.end, "complete");
  assert.match(sh(cwd, "log", "--format=%s", "-1"), /WI-1: item WI-1 \(reviewed\)/);
});

test("loop without git: items verify and complete, nothing is committed", async () => {
  const cwd = tmpProject();
  let s = await startNextItem(cwd, effort(cwd, [item("WI-1")], false), ui().u);
  put(cwd, { "out.txt": "x" });
  s = await verifyItem(cwd, { ...s.flow, phase: "verifying" }, ui().u);
  assert.equal(s.end, "complete");
  assert.match(s.note!, /WI-1 verify ok\. all 1 work items/);
});

test("engine: stage_done in the implement stage goes to verifying, with no plan checks", () => {
  const a = beginImplement(start("e", "work/e"));
  const r = stageDone(a, { done: true, summary: "did it" }, []);
  assert.equal(r.flow.phase, "verifying");
  assert.equal(r.terminate, true);
});

test("wiring: /flow plan creates effort/<slug> in a repo root, refuses a dirty tree; settle runs verify, commits, completes", async () => {
  const cwd = repo();
  const h = fakePi();
  flow(h.pi);
  const notes: string[] = [];
  const ctx: any = { cwd, ui: { notify: (t: string) => void notes.push(t), input: async () => undefined, confirm: async () => true } };
  await h.fire("session_start", {}, ctx);
  put(cwd, { "dirty.txt": "x" });
  await h.commands.get("flow").handler("plan Build the thing properly", ctx);
  assert.match(notes.at(-1)!, /uncommitted changes/);
  assert.equal(readState(cwd).active, null);
  sh(cwd, "add", "-A");
  sh(cwd, "commit", "-q", "-m", "dirty");

  await h.commands.get("flow").handler("plan Build the thing properly", ctx);
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/build-the-thing-properly");
  assert.match(notes.at(-1)!, /branch effort\/build-the-thing-properly \(from main\)/);
  const dir = join(cwd, "work/build-the-thing-properly");
  put(dir, { "spec.md": "# Spec\n\n## Requirements\n\n1. a file out.txt exists once the work is done\n" });
  const t = (name: string, params: any) => h.tools.get(name).execute("1", params, undefined, undefined, { cwd });
  await t("plan_add", { title: "make the file", spec: "spec.md#requirements", verify: "test -f out.txt" });
  const done = await t("stage_done", { done: true, needs_user_input: false, summary: "plan ready" });
  assert.ok(!done.isError, done.content[0].text);

  const approved = await h.fire("agent_before_settle", { entries: [] }, ctx);
  assert.equal(approved.continue, true);
  assert.match(sh(cwd, "log", "--format=%s", "-1"), /^plan: build-the-thing-properly approved$/);
  assert.equal(readState(cwd).active?.item, "WI-1");

  await t("stage_done", { done: true, needs_user_input: false, summary: "claims done" }); // but no file yet
  const failed = await h.fire("agent_before_settle", { entries: [] }, ctx);
  assert.equal(failed.continue, true);
  assert.match(failed.entries.at(-1).content, /FAILED \(round 1\/3\)/);
  assert.equal(readState(cwd).active?.round, 1);

  put(cwd, { "out.txt": "x" });
  await t("stage_done", { done: true, needs_user_input: false, summary: "now really done" });
  const finished = await h.fire("agent_before_settle", { entries: [] }, ctx);
  assert.equal(finished, undefined);
  assert.equal(readState(cwd).active?.phase, "complete");
  assert.match(notes.at(-1)!, /all 1 work items are done/);
  assert.match(sh(cwd, "log", "--format=%s", "-1"), /^WI-1: make the file \(verify ok\)$/);
  assert.ok(!h.active().includes("stage_done"));
  assert.ok(existsSync(join(cwd, "out.txt")));
});

test("/flow done: refused until complete; then memory task done, state cleared, merge only when the user says yes", async () => {
  const run = async (merge: boolean, withMemory: boolean) => {
    const cwd = repo();
    if (withMemory) {
      const { ensureStore } = await import("../../memory/src/init.ts");
      const { storeRootOf } = await import("../../memory/src/store.ts");
      ensureStore(storeRootOf(cwd));
    }
    const h = fakePi();
    flow(h.pi);
    const notes: string[] = [];
    const ctx: any = { cwd, ui: { notify: (t: string) => void notes.push(t), input: async () => undefined, confirm: async () => merge } };
    await h.fire("session_start", {}, ctx);
    await h.commands.get("flow").handler("plan Ship the widget feature", ctx);
    const dir = join(cwd, "work/ship-the-widget-feature");
    put(dir, { "spec.md": "# Spec\n\n## Requirements\n\n1. out.txt exists once the work is done\n" });
    const t = (name: string, params: any) => h.tools.get(name).execute("1", params, undefined, undefined, { cwd });
    await t("plan_add", { title: "make the file", spec: "spec.md#requirements", verify: "test -f out.txt" });
    await t("stage_done", { done: true, needs_user_input: false, summary: "plan" });
    await h.fire("agent_before_settle", { entries: [] }, { ...ctx, ui: { ...ctx.ui, confirm: async () => true } }); // approve
    await h.commands.get("flow").handler("done", ctx);
    assert.match(notes.at(-1)!, /not finished/); // item not done yet
    put(cwd, { "out.txt": "x" });
    await t("stage_done", { done: true, needs_user_input: false, summary: "done" });
    await h.fire("agent_before_settle", { entries: [] }, { ...ctx, ui: { ...ctx.ui, confirm: async () => true } });
    assert.equal(readState(cwd).active?.phase, "complete");
    await h.commands.get("flow").handler("done", ctx);
    assert.equal(readState(cwd).active, null);
    return { cwd, notes };
  };

  const no = await run(false, true);
  assert.equal(sh(no.cwd, "branch", "--show-current"), "effort/ship-the-widget-feature");
  assert.match(no.notes.at(-1)!, /not merged: branch effort\/ship-the-widget-feature kept/);
  assert.match(no.notes.at(-1)!, /memory task "ship-the-widget-feature" marked done/);
  const overview = readFileSync(join(no.cwd, ".pi/memory/tasks/ship-the-widget-feature/overview.md"), "utf8");
  assert.match(overview, /status: done/);
  assert.match(overview, /Flow effort completed: 1 work item verified/);
  assert.equal(existsSync(join(no.cwd, "work/ship-the-widget-feature/plan.md")), true); // record kept

  const yes = await run(true, false);
  assert.equal(sh(yes.cwd, "branch", "--show-current"), "main");
  assert.match(yes.notes.at(-1)!, /merged effort\/ship-the-widget-feature into main/);
  assert.match(sh(yes.cwd, "log", "--format=%s", "-1"), /^Merge effort\/ship-the-widget-feature/);
  assert.equal(existsSync(join(yes.cwd, "out.txt")), true);
});
