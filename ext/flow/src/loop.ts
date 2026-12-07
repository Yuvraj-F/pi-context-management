/**
 * The implement loop, one work item at a time. Code picks the item, checks the tree, commits, and asks the user
 * to judge each finished item against its agreed verification; the agent only implements.
 *
 *   startNextItem ─▶ pick (resume an active item, else the first todo whose deps are done) ─▶ clean-tree check ─▶ item active ─▶ agent
 *   resolveProposal ─▶ a plan_* change proposed mid-loop: the user approves it or rejects it with free text
 *   verifyItem    ─▶ the user judges the result against the item's verify text (ok / what should change)
 *                       pass ─▶ item done ─▶ commit ─▶ startNextItem        fail ─▶ back to the agent (MAX_ROUNDS, then ask the user)
 *
 * Functions return the new flow state and what to do (continue the run with a message, or stop: paused / complete); the
 * caller saves the state. User interaction goes through `LoopUi`, so everything here is testable without pi.
 */
import { join } from "node:path";
import { MAX_ROUNDS, askReply, recordPlanVerdict } from "./engine.ts";
import { commitAll, dirtyFiles } from "./git.ts";
import { ready } from "./graph.ts";
import { updateItem, type Item, type Plan, type Result } from "./plan.ts";
import { applyPlanOp, loadPlan, taskTitle } from "./planfile.ts";
import { PLAN_OPS } from "./tools.ts";
import type { ActiveFlow } from "./state.ts";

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

const APPROVE_RE = /^(y|yes|ok|okay|pass|done|approve|approved|lgtm|go)\b/i;
const opFn = (tool: string, args: Record<string, unknown>) => (plan: Plan): Result => PLAN_OPS[tool](args)(plan);
const summarize = (p: Plan) => p.items.map((i) => `- ${i.id} [${i.status}] ${i.title} · verify: ${i.verify ?? "-"}`).join("\n");

/** A proposed plan change awaiting the user: show reason + the resulting plan, then apply it or send the response back as feedback. */
export async function resolveProposal(cwd: string, a: ActiveFlow, ui: LoopUi): Promise<Step> {
  const op = a.pendingOp!;
  const dir = join(cwd, a.dir);
  const title = taskTitle(dir, a.slug);
  const { plan } = loadPlan(dir, title);
  const dry = opFn(op.tool, op.args)(plan);
  const preview = "plan" in dry ? summarize(dry.plan) : `the proposal is invalid: ${dry.error}`;
  ui.notify(`Plan change proposed for ${a.dir} — reason: ${op.reason}\n\nPlan after the change:\n${preview}`, "info");
  const resp = (await ui.input("Approve this plan change? Type ok, or your amendment / rejection", "ok"))?.trim();
  const approved = resp !== undefined && resp !== "" && APPROVE_RE.test(resp);
  const flow = recordPlanVerdict(a, approved, approved ? undefined : (resp ?? ""));
  if (approved) {
    const r = applyPlanOp(dir, title, op.tool, op.args, opFn(op.tool, op.args));
    if (!r.ok) return { flow, message: `You approved the plan change, but it could not be applied: ${r.message}. Adjust and re-propose with plan_* (reason included).`, end: null };
    return { flow, message: `The user approved the plan change. The plan is now:\n${summarize(r.plan!)}\nContinue the current work item (it may have changed above).`, end: null };
  }
  const fb = resp ? `The user did NOT approve the plan change. Their response: "${resp}". Address it; re-propose with plan_* + reason only if the change is still needed.` : "The user dismissed the plan-change proposal without answering; treat it as rejected. Keep working on the current item.";
  return { flow, message: fb, end: null };
}

/** Choose the next item and get it ready (clean-tree check, status active). */
export async function startNextItem(cwd: string, a: ActiveFlow, ui: LoopUi, prefix = ""): Promise<Step> {
  const dir = join(cwd, a.dir);
  let { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const pick = pickNext(plan);
  if (pick.kind === "all_done") return { flow: { ...a, phase: "complete", item: null, round: 0, failure: null, retries: 0 }, message: null, end: "complete", note: `${prefix}all ${plan.items.length} work items are done.` };
  if (pick.kind === "stuck") return pause(a, `${prefix}${pick.reason}. Fix the plan by hand (plan.md) then \`/flow continue\`.`);
  let item = pick.item;
  const resuming = item.status === "active";

  if (!resuming && a.git) {
    const dirty = dirtyFiles(cwd);
    if (dirty.length) return pause(a, `${prefix}uncommitted changes in the working tree (${clip(dirty.slice(0, 5).join(", "), 200)}${dirty.length > 5 ? ", …" : ""}). Commit or stash them, then \`/flow continue\`.`);
  }
  if (!resuming) {
    const err = setStatus(cwd, a, item.id, "active");
    if (err) return pause(a, `${prefix}could not start ${item.id}: ${err}`);
  }
  return {
    flow: { ...a, phase: "working", stage: "implement", item: item.id, round: resuming ? a.round : 0, failure: resuming ? a.failure : null, feedback: resuming ? a.feedback : [], retries: 0 },
    message: `${prefix}${resuming ? "Continue" : "Start"} work item ${item.id}: ${item.title}. Implement only this item; how it will be verified is agreed in your system prompt (change it via plan_* + reason if you learn it must change; the user decides).`,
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

  ui.notify(
    `${item.id}: ${item.title}${a.summary ? `\n\nAgent's summary:\n${a.summary}` : ""}\n\nAgreed verification: ${item.verify ?? "(none was set — use your own judgement)"}${a.git ? `\n\nThe diff is on the effort branch (${a.git.base}...${a.git.branch}); review it there.` : ""}`,
    "info",
  );
  const verdict = (await ui.input(`Is ${item.id} done? Type ok, or what should change`, "ok"))?.trim();
  let how: string;
  if (verdict === undefined || verdict === "" || APPROVE_RE.test(verdict)) {
    how = "approved by user";
  } else {
    const round = a.round + 1;
    const rejection = `The user reviewed ${item.id} and it is NOT done: "${verdict}"`;
    if (round < MAX_ROUNDS) return { flow: { ...back, round, failure: rejection }, message: `${rejection}\nAddress this, then call stage_done(done=true) again.`, end: null };
    return waitFor({ ...a, round, failure: rejection }, `${item.id} was rejected ${round} times by the user. Type guidance for the agent as a normal message (it gets a fresh set of rounds). Slash commands still work meanwhile; \`/flow off\` stops the flow.`);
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
