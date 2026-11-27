/**
 * Stage definitions and the context a stage's runs receive. The context is rebuilt from files on every
 * run (stable text → cache-friendly) so no chat history is needed: the agent sees the stage instructions,
 * the task README, the spec, the plan, and the user's answers. Pure apart from reading those files.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePlan, summarizePlan, validatePlan } from "./plan.ts";
import { PLAN_FILE, SPEC_FILE, loadPlan, readSpec, taskTitle } from "./planfile.ts";
import type { ActiveFlow } from "./state.ts";

export const PLAN_STAGE_PROMPT = `You are in the PLAN stage of a managed workflow. The goal is in the task README below.
1. Write ${SPEC_FILE} in the task directory: what and why, numbered requirements, constraints, out of scope. Write it before adding work items.
2. Break the work into small work items with plan_add. Each item must be small enough to finish in one run (research, implement, verify). List dependencies with deps; a dependency must be an earlier item. Reference the spec section an item implements (spec: ${SPEC_FILE}#heading-anchor).
3. ${PLAN_FILE} is changed only with plan_add / plan_update / plan_remove; a rejected call changes nothing and says why.
4. If you need information only the user has, do not guess: call stage_done(needs_user_input=true, question="..."). The user is asked and you continue with the answer.
5. When the spec and plan are complete, call stage_done(done=true, summary="..."). The user then approves or sends it back with feedback.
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
  }
  return problems;
}
