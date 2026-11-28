/**
 * Stage definitions and the context a stage's runs receive. The context is rebuilt from files on every
 * run (stable text → cache-friendly) so no chat history is needed: the agent sees the stage instructions,
 * the task README, the spec, the plan, and the user's answers. Pure apart from reading those files.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isReview, parsePlan, summarizePlan, validatePlan } from "./plan.ts";
import { PLAN_FILE, SPEC_FILE, loadPlan, readSpec, taskTitle } from "./planfile.ts";
import type { ActiveFlow } from "./state.ts";

export const PLAN_STAGE_PROMPT = `You are in the PLAN stage of a managed workflow. The goal is in the task README below.
1. Write ${SPEC_FILE} in the task directory: what and why, numbered requirements, constraints, out of scope. Write it before adding work items.
2. Break the work into small work items with plan_add. Each item must be small enough to finish in one run (research, implement, verify). List dependencies with deps; a dependency must be an earlier item. Reference the spec section an item implements (spec: ${SPEC_FILE}#heading-anchor).
3. Every work item needs a verify field: how code (not you) decides the item is done. Use a shell command that exits non-zero while the work is missing and zero when it is done (a test file written as part of the item and run with the project's test runner, a grep for an expected output, a build command). Chain commands with &&. Commands that always pass (ls, echo, true, exit 0, || true) are rejected. Use verify="review" ONLY when no command can check the work (docs, design choices): then the user judges the diff. The user approves every check when approving the plan.
4. ${PLAN_FILE} is changed only with plan_add / plan_update / plan_remove; a rejected call changes nothing and says why.
5. If you need information only the user has, do not guess: call stage_done(needs_user_input=true, question="..."). The user is asked and you continue with the answer.
6. When the spec and plan are complete, call stage_done(done=true, summary="..."). The user then approves or sends it back with feedback.
Record durable decisions, facts and pitfalls with the memory tools (task-level), not in the plan.`;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… (cut; read the file for the rest)` : s);

/** The system-prompt section for the active flow. */
export function flowSection(cwd: string, a: ActiveFlow): string {
  const dir = join(cwd, a.dir);
  const readme = existsSync(join(dir, "README.md")) ? readFileSync(join(dir, "README.md"), "utf8").trim() : "(no README yet)";
  const spec = readSpec(dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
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
    for (const it of r.plan.items) if (it.status !== "done" && it.verify === null) problems.push(`${it.id} has no verify: set a check command (or "review") with plan_update`);
  }
  return problems;
}

/** What the user sees at the approval prompt: the agent's summary plus every item with its check, so checks are approved, not assumed. */
export function approvalText(cwd: string, a: ActiveFlow, summary: string): string {
  const dir = join(cwd, a.dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const lines = plan.items.map((i) => `${i.id} ${i.title}\n    verify: ${i.verify === null ? "NOT SET" : isReview(i.verify) ? "REVIEW (you judge the diff)" : i.verify}`);
  return lines.length ? `${summary}\n\nWork items and how each is verified:\n${lines.join("\n")}` : summary;
}
