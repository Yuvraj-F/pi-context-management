/**
 * plan.md / spec.md file I/O for one task directory. Every plan change is validated before it
 * is written (atomic temp+rename) and appended to `plan-audit.jsonl` in the task dir, so a rejected
 * call changes nothing. Keeps the plan consistent the same way the memory tools keep the store.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newPlan, parsePlan, renderPlan, validatePlan, type Plan, type Result } from "./plan.ts";

export const PLAN_FILE = "plan.md";
export const SPEC_FILE = "spec.md";
export const PLAN_AUDIT = "plan-audit.jsonl";

/** The task's title: the README's H1 (its single home), else the slug. */
export function taskTitle(dir: string, slug: string): string {
  try {
    const m = /^# +(.+?)\s*$/m.exec(readFileSync(join(dir, "README.md"), "utf8"));
    if (m) return m[1];
  } catch {
    // no README → slug
  }
  return slug;
}

export function readSpec(dir: string): string | null {
  const f = join(dir, SPEC_FILE);
  return existsSync(f) ? readFileSync(f, "utf8") : null;
}

/** Existing plan, or an empty one titled `fallbackTitle`. Parse errors are returned, not thrown. */
export function loadPlan(dir: string, fallbackTitle: string): { plan: Plan; errors: string[]; exists: boolean } {
  const f = join(dir, PLAN_FILE);
  if (!existsSync(f)) return { plan: newPlan(fallbackTitle), errors: [], exists: false };
  const r = parsePlan(readFileSync(f, "utf8"));
  return { plan: r.plan, errors: r.errors, exists: true };
}

function atomicWrite(abs: string, text: string): void {
  const tmp = `${abs}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, abs);
}

/**
 * Apply `op` to the plan, validate the result (graph, ids, spec references, one active item),
 * then write it. Returns ok=false with the reasons and writes nothing when anything is wrong.
 */
export function applyPlanOp(
  dir: string,
  fallbackTitle: string,
  tool: string,
  request: Record<string, unknown>,
  op: (plan: Plan) => Result,
): { ok: boolean; message: string; plan: Plan | null } {
  const cur = loadPlan(dir, fallbackTitle);
  if (cur.errors.length) return { ok: false, message: `plan.md is malformed, nothing changed: ${cur.errors.join("; ")}`, plan: null };
  const r = op(cur.plan);
  let ok = false;
  let message: string;
  let plan: Plan | null = null;
  if ("error" in r) message = r.error;
  else {
    const problems = validatePlan(r.plan, readSpec(dir));
    if (problems.length) message = `rejected, nothing changed:\n${problems.map((p) => `- ${p}`).join("\n")}`;
    else {
      atomicWrite(join(dir, PLAN_FILE), renderPlan(r.plan));
      ok = true;
      message = "ok";
      plan = r.plan;
    }
  }
  try {
    appendFileSync(join(dir, PLAN_AUDIT), JSON.stringify({ time: new Date().toISOString(), tool, request, ok, outcome: message }) + "\n");
  } catch {
    // never break an edit over the log
  }
  return { ok, message, plan };
}
