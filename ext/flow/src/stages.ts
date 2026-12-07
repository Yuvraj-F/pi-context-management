/**
 * Stage definitions and the context a stage's runs receive. The context is rebuilt from files on every
 * run (stable text → cache-friendly) so no chat history is needed: the agent sees the stage instructions,
 * the task README, the spec, the plan, and the user's answers. Pure apart from reading those files.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, summarizePlan, validatePlan, type Plan } from "./plan.ts";
import { PLAN_FILE, SPEC_FILE, loadPlan, readSpec, taskTitle } from "./planfile.ts";
import type { ActiveFlow } from "./state.ts";

export const PLAN_STAGE_PROMPT = `You are in the PLAN stage of a managed workflow. The goal is in the task README below.
1. Write ${SPEC_FILE} in the task directory: what and why, numbered requirements, constraints, out of scope. Write it before adding work items.
2. Break the work into small work items with plan_add. Each item must be small enough to finish in one run (research, implement, verify). List dependencies with deps; a dependency must be an earlier item. Reference the spec section an item implements (spec: ${SPEC_FILE}#heading-anchor).
3. Every work item needs a verify field: how it will be known the item is done. Free text the user approves — usually a check command the code or the user runs (a test, a grep, a build), but it can also describe what the user will test themselves, or say "none because ..." with the reason. One line, ≤300 chars; put details in the item body. The user sees and approves every verify at plan approval, and again on every later change.
4. The plan is not frozen: if during the stage you learn an item or its verification must change, change it with plan_add / plan_update / plan_remove. In the implement stage every change needs a 'reason' and the user approves (or amends/rejects) it before it applies; in the plan stage it applies at once (the user approves the whole plan at the end).
5. ${PLAN_FILE} is changed only with plan_add / plan_update / plan_remove; a rejected call changes nothing and says why.
6. If you need information only the user has, do not guess: call stage_done(needs_user_input=true, question="..."). The user is asked and you continue with the answer.
7. When the spec and plan are complete, call stage_done(done=true, summary="..."). The user then approves or sends it back with feedback.
Record durable decisions, facts and pitfalls with the memory tools (task-level), not in the plan.`;

export const IMPLEMENT_STAGE_PROMPT = `You are in the IMPLEMENT stage of a managed workflow, working on ONE work item (below). Code chose it; do only this item.
1. Read what you need (the spec section, existing code), then implement the item. Write any test or script its check needs as part of the item.
2. How the item will be verified is agreed in the item's verify field below. Do what it asks for as part of the item (write the test, make the command pass) — the user judges the result against it when you call stage_done(done=true).
3. If the user rejects the item you get their words and continue on the same item. After 3 rejected rounds the user is asked for guidance.
4. If you need information only the user has, do not guess: call stage_done(needs_user_input=true, question="...").
5. The plan stays flexible: if you learn the item's verification or scope must change, propose it with plan_update (with 'reason') — the user approves or amends it and you continue. Do not edit ${PLAN_FILE} directly or run git commit: code updates the plan and commits when the user approves the item.
6. When the item is complete, call stage_done(done=true, summary="what you changed, 1-3 lines"). The user judges the result against the agreed verification.
Record durable decisions, facts and pitfalls with the memory tools (task-level).`;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (cut; read the file for the rest)` : s);

/** The system-prompt section for the active flow. */
export function flowSection(cwd: string, a: ActiveFlow): string {
  const dir = join(cwd, a.dir);
  const readme = existsSync(join(dir, "README.md")) ? readFileSync(join(dir, "README.md"), "utf8").trim() : "(no README yet)";
  const spec = readSpec(dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  if (a.stage === "implement") return implementSection(a, readme, spec, plan);
  const out = [
    `## Flow: ${a.stage} stage — task ${a.dir}/`,
    PLAN_STAGE_PROMPT,
    "",
    `### Task README (${a.dir}/README.md)`,
    clip(readme, 3000),
    "",
    `### Spec (${a.dir}/${SPEC_FILE})`,
    spec === null ? "(not written yet)" : clip(spec.trim(), 4000),
    "",
    `### Plan (${a.dir}/${PLAN_FILE})`,
    summarizePlan(plan),
  ];
  if (a.answers.length) out.push("", "### The user's answers so far", ...a.answers.map((x) => `- Q: ${x.q}\n  A: ${x.a}`));
  if (a.feedback.length) out.push("", "### Feedback from the user on your earlier result (address it)", ...a.feedback.map((f) => `- ${f}`));
  return out.join("\n");
}

function implementSection(a: ActiveFlow, readme: string, spec: string | null, plan: Plan): string {
  const item = plan.items.find((i) => i.id === a.item);
  const out = [`## Flow: implement stage — task ${a.dir}/`, IMPLEMENT_STAGE_PROMPT, ""];
  if (item) {
    out.push(
      `### Current work item: ${item.id} ${item.title}`,
      item.spec ? `Spec reference: ${item.spec}` : "",
      "",
      item.body || "(no description)",
      "",
      `### How it will be verified (agreed with the user)`,
      item.verify === null ? "(not set — the user will judge the result on its merits)" : item.verify,
    );
  } else out.push("### Current work item", "(none selected yet)");
  if (a.failure) out.push("", `### Last check result (failed; fix it)`, clip(a.failure, 3000));
  if (a.answers.length) out.push("", "### The user's answers so far", ...a.answers.map((x) => `- Q: ${x.q}\n  A: ${x.a}`));
  if (a.feedback.length) out.push("", "### Feedback from the user on this item (address it)", ...a.feedback.map((f) => `- ${f}`));
  out.push("", `### Plan (${a.dir}/${PLAN_FILE})`, summarizePlan(plan), "", `### Task README (${a.dir}/README.md)`, clip(readme, 2000), "", `### Spec (${a.dir}/${SPEC_FILE})`, spec === null ? "(none)" : clip(spec.trim(), 3000));
  return out.join("\n");
}

/** Problems that stop the plan stage from being finished; empty when it can end. */
export function planStageProblems(cwd: string, a: ActiveFlow): string[] {
  const dir = join(cwd, a.dir);
  const problems: string[] = [];
  const spec = readSpec(dir);
  if (spec === null || spec.trim().length < 40) problems.push(`${SPEC_FILE} is missing or nearly empty: write the spec first`);
  const file = join(dir, PLAN_FILE);
  if (!existsSync(file)) problems.push(`${PLAN_FILE} does not exist: add work items with plan_add`);
  else {
    const r = parsePlan(readFileSync(file, "utf8"));
    problems.push(...r.errors);
    if (!r.plan.items.length) problems.push("the plan has no work items");
    problems.push(...validatePlan(r.plan, spec));
  }
  return problems;
}

/** What the user sees at the approval prompt: the agent's summary plus every item with its check, so checks are approved, not assumed. */
export function approvalText(cwd: string, a: ActiveFlow, summary: string): string {
  const dir = join(cwd, a.dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const lines = plan.items.map((i) => `${i.id} ${i.title}\n    verify: ${i.verify === null ? "NOT SET (you judge the result)" : i.verify}`);
  return lines.length ? `${summary}\n\nWork items and how each is verified:\n${lines.join("\n")}` : summary;
}
