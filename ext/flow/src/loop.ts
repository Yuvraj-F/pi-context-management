/**
 * The implement loop, one work item at a time. Code picks the item, checks the tree, runs the item's check
 * (baseline before, verification after), commits, and decides pass/fail from the exit code; the agent only implements.
 *
 *   startNextItem ─▶ pick (resume an active item, else the first todo whose deps are done) ─▶ clean-tree check ─▶ baseline run ─▶ item active ─▶ agent
 *   verifyItem    ─▶ command: run it · review: user judges the diff
 *                       pass ─▶ item done ─▶ commit ─▶ startNextItem        fail ─▶ back to the agent with the output (MAX_ROUNDS, then ask the user)
 *
 * Functions return the new flow state and what to do (continue the run with a message, or stop: paused / complete); the
 * caller saves the state. User interaction goes through `LoopUi`, so everything here is testable without pi.
 */
import { join } from "node:path";
import { MAX_ROUNDS, askReply } from "./engine.ts";
import { commitAll, dirtyFiles, pendingDiff } from "./git.ts";
import { ready } from "./graph.ts";
import { isReview, updateItem, verifyProblems, type Item, type Plan } from "./plan.ts";
import { applyPlanOp, loadPlan, taskTitle } from "./planfile.ts";
import type { ActiveFlow } from "./state.ts";
import { runVerify } from "./verify.ts";

export interface LoopUi {
  confirm(title: string, body: string): Promise<boolean>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  notify(text: string, level?: "info" | "warning" | "error"): void;
}

export interface Step {
  flow: ActiveFlow;
  /** continue the agent's run with this message (an item is ready, or its check failed) */
  message: string | null;
  /** stop instead: paused (needs /flow continue), complete (every item done) or waiting (for the user's typed reply; `note` is the prompt) */
  end: "paused" | "complete" | "waiting" | null;
  /** shown to the user when the loop stops or moves on */
  note?: string;
}

export type Pick = { kind: "item"; item: Item } | { kind: "all_done" } | { kind: "stuck"; reason: string };

/** Next item: an active one (resume) first, else the first todo whose dependencies are done. Pure. */
export function pickNext(plan: Plan): Pick {
  const active = plan.items.find((i) => i.status === "active");
  if (active) return { kind: "item", item: active };
  const open = plan.items.filter((i) => i.status !== "done");
  if (!open.length) return { kind: "all_done" };
  const done = new Set(plan.items.filter((i) => i.status === "done").map((i) => i.id));
  const ids = new Set(ready(plan.items, done));
  const next = plan.items.find((i) => i.status === "todo" && ids.has(i.id));
  if (next) return { kind: "item", item: next };
  return { kind: "stuck", reason: `no item can start: ${open.map((i) => `${i.id} is ${i.status}`).join(", ")} (blocked items or unfinished dependencies)` };
}

const pause = (a: ActiveFlow, note: string): Step => ({ flow: { ...a, phase: "paused", retries: 0 }, message: null, end: "paused", note });
const waitFor = (a: ActiveFlow, prompt: string): Step => ({ flow: askReply(a, prompt), message: null, end: "waiting", note: prompt });
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function setStatus(cwd: string, a: ActiveFlow, id: string, status: string): string | null {
  const dir = join(cwd, a.dir);
  const r = applyPlanOp(dir, taskTitle(dir, a.slug), "engine", { id, status }, (p) => updateItem(p, id, { status }));
  return r.ok ? null : r.message;
}

function setVerify(cwd: string, a: ActiveFlow, id: string, verify: string): string | null {
  const dir = join(cwd, a.dir);
  const r = applyPlanOp(dir, taskTitle(dir, a.slug), "engine", { id, verify }, (p) => updateItem(p, id, { verify }));
  return r.ok ? null : r.message;
}

/** Choose the next item and get it ready (checks, baseline, status active). */
export async function startNextItem(cwd: string, a: ActiveFlow, ui: LoopUi, prefix = ""): Promise<Step> {
  const dir = join(cwd, a.dir);
  let { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const pick = pickNext(plan);
  if (pick.kind === "all_done") return { flow: { ...a, phase: "complete", item: null, round: 0, failure: null, retries: 0 }, message: null, end: "complete", note: `${prefix}all ${plan.items.length} work items are done.` };
  if (pick.kind === "stuck") return pause(a, `${prefix}${pick.reason}. Fix the plan by hand (plan.md) then \`/flow continue\`.`);
  let item = pick.item;
  const resuming = item.status === "active";

  if (!resuming) {
    if (a.git) {
      const dirty = dirtyFiles(cwd);
      if (dirty.length) return pause(a, `${prefix}uncommitted changes in the working tree (${clip(dirty.slice(0, 5).join(", "), 200)}${dirty.length > 5 ? ", …" : ""}). Commit or stash them, then \`/flow continue\`.`);
    }
    // Baseline: before any work, a command check should FAIL (otherwise it cannot tell whether the work happened). If it already
    // passes, the user decides whether that is legitimate (e.g. a refactor guarded by existing tests) or the check must change.
    for (let tries = 0; item.verify && !isReview(item.verify) && tries < 3; tries++) {
      const base = runVerify(cwd, item.verify);
      if (!base.passed) break;
      const ok = await ui.confirm(`${item.id} ${item.title}: its check already passes before any work`, `verify: ${item.verify}\n\nA check that passes with no work done cannot show the work happened. Is that legitimate here (e.g. existing tests that must keep passing)?\nYes = keep this check. No = give a different one.`);
      if (ok) break;
      const next = (await ui.input(`New verify command for ${item.id} (blank = pause)`, item.verify))?.trim();
      if (!next) return pause(a, `${prefix}${item.id}: the check already passes and was not accepted. Change verify in plan.md by hand, then \`/flow continue\`.`);
      const bad = verifyProblems(next);
      if (bad.length) {
        ui.notify(`flow: ${bad.join("; ")}`, "warning");
        continue;
      }
      const err = setVerify(cwd, a, item.id, next);
      if (err) return pause(a, `${prefix}could not update the check: ${err}`);
      item = { ...item, verify: next };
    }
    const err = setStatus(cwd, a, item.id, "active");
    if (err) return pause(a, `${prefix}could not start ${item.id}: ${err}`);
  }
  return {
    flow: { ...a, phase: "working", stage: "implement", item: item.id, round: resuming ? a.round : 0, failure: resuming ? a.failure : null, feedback: resuming ? a.feedback : [], retries: 0 },
    message: `${prefix}${resuming ? "Continue" : "Start"} work item ${item.id}: ${item.title}. Implement only this item; its check is in your system prompt.`,
    end: null,
  };
}

/** The agent said the item is done: verify it (command or user review), then commit and move on, or send it back. */
export async function verifyItem(cwd: string, a: ActiveFlow, ui: LoopUi): Promise<Step> {
  const dir = join(cwd, a.dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const item = plan.items.find((i) => i.id === a.item);
  if (!item) return pause(a, `flow: the current work item (${a.item}) is no longer in the plan.`);
  const back = { ...a, phase: "working" as const, retries: 0 };

  let how: string;
  if (isReview(item.verify)) {
    const ok = await ui.confirm(`Review ${item.id}: ${item.title}`, a.git ? pendingDiff(cwd) : `verify: review\n\n(git is not active for this effort, so there is no diff to show. Review the files yourself.)`);
    if (!ok) return waitFor(a, `${item.id} was not approved. What should change? Type your feedback as a normal message: the agent gets it and revises. (Slash commands still work meanwhile; \`/flow off\` stops the flow.)`);
    how = "reviewed";
  } else if (!item.verify) {
    return pause(a, `${item.id} has no verify; set one in plan.md by hand, then \`/flow continue\`.`);
  } else {
    const run = runVerify(cwd, item.verify);
    if (!run.passed) {
      const round = a.round + 1;
      const report = `The check for ${item.id} FAILED (round ${round}/${MAX_ROUNDS}): \`${item.verify}\` exited ${run.timedOut ? "after a timeout" : `with code ${run.code}`}.\n${run.output}`;
      if (round < MAX_ROUNDS) return { flow: { ...back, round, failure: report }, message: `${report}\nFix the work, then call stage_done again. Do not say the check passes unless you have seen it pass.`, end: null };
      const last = clip(run.output.split("\n").filter(Boolean).at(-1) ?? "", 160);
      return waitFor({ ...a, round, failure: report }, `${item.id} failed its check ${round} times. Last output: ${last}\nType guidance for the agent as a normal message (it gets a fresh set of rounds). Slash commands still work meanwhile; \`/flow off\` stops the flow.`);
    }
    how = "verify ok";
  }

  const err = setStatus(cwd, a, item.id, "done");
  if (err) return pause(a, `could not mark ${item.id} done: ${err}`);
  let committed = "";
  if (a.git) {
    const c = commitAll(cwd, `${item.id}: ${item.title} (${how})`);
    if (!c.ok) return pause({ ...a, item: item.id }, `${item.id} passed but the commit failed: ${clip(c.out, 300)}. Fix git, commit by hand, then \`/flow continue\`.`);
    committed = " and committed";
  }
  return startNextItem(cwd, { ...a, phase: "working", item: null, round: 0, failure: null, feedback: [], retries: 0 }, ui, `${item.id} ${how}${committed}. `);
}
