/**
 * Tool definitions: stage_done (ends or advances a stage; validated by code) and plan_add / plan_update /
 * plan_remove (the only way plan.md changes). JSON-schema parameters, plain-text results. The tools only work
 * while a flow is in progress; index.ts hides them from the model otherwise.
 */
import { join } from "node:path";
import { stageDone } from "./engine.ts";
import { addItem, removeItem, summarizePlan, updateItem } from "./plan.ts";
import { applyPlanOp, taskTitle } from "./planfile.ts";
import { planStageProblems } from "./stages.ts";
import { readState, writeState } from "./state.ts";

export const TOOL_NAMES = ["stage_done", "plan_add", "plan_update", "plan_remove"] as const;

const str = (description: string) => ({ type: "string", description });
const deps = { type: "array", items: { type: "string" }, description: 'Ids this item depends on, e.g. ["WI-1"]. Each must be an EARLIER item.' };

type Ctx = { cwd: string };
const text = (t: string, extra: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...extra });
const noFlow = () => text("No flow is in progress.", { isError: true });

function planTool(name: string, label: string, description: string, parameters: Record<string, unknown>, op: (p: any) => (plan: any) => any) {
  return {
    name,
    label,
    description,
    parameters,
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: Ctx) {
      const a = readState(ctx.cwd).active;
      if (!a || a.phase === "approved" || a.phase === "complete") return noFlow();
      if (a.stage !== "plan") return text("The plan is fixed during implementation: plan_* tools only work in the plan stage. Code updates item status itself.", { isError: true });
      const dir = join(ctx.cwd, a.dir);
      const r = applyPlanOp(dir, taskTitle(dir, a.slug), name, params ?? {}, op(params ?? {}));
      if (!r.ok) return text(`NOT saved: ${r.message}`, { isError: true });
      return text(`saved.\n${summarizePlan(r.plan!)}`);
    },
  };
}

export function createTools() {
  return [
    {
      name: "stage_done",
      label: "Stage Done",
      description:
        "Report the state of the current flow stage. done=true: the stage outputs are complete (code validates them; the user then approves). needs_user_input=true with a question: you need information only the user has. Neither: progress note, keep working.",
      parameters: {
        type: "object",
        properties: {
          done: { type: "boolean", description: "The stage outputs are complete." },
          needs_user_input: { type: "boolean", description: "You must ask the user something before continuing." },
          question: str("The question for the user (required when needs_user_input=true). One clear question."),
          summary: str("What the stage produced, 1–5 lines (required when done=true)."),
        },
        required: ["done", "needs_user_input"],
      },
      executionMode: "sequential",
      async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: Ctx) {
        const state = readState(ctx.cwd);
        const a = state.active;
        if (!a || a.phase === "approved" || a.phase === "complete") return noFlow();
        const out = stageDone(a, params ?? {}, params?.done === true && a.stage === "plan" ? planStageProblems(ctx.cwd, a) : []);
        if (out.flow !== a) writeState(ctx.cwd, { ...state, active: out.flow });
        return text(out.text, { isError: out.isError, ...(out.terminate ? { terminate: true } : {}) });
      },
    },
    planTool(
      "plan_add",
      "Plan Add",
      "Add a work item to the plan (appended; list order is build order). Sized to finish in one run. Rejected (nothing changed) when it would break the plan.",
      { type: "object", properties: { title: str("Short title (≤100 chars)."), deps, spec: str('Spec reference, e.g. "spec.md#requirements".'), verify: str('How code verifies the item: a shell command that fails until the work is done (chain with &&), or "review" when only the user can judge it.'), body: str("What to do and the acceptance criteria.") }, required: ["title"] },
      (p) => (plan) => addItem(plan, p),
    ),
    planTool(
      "plan_update",
      "Plan Update",
      "Change a work item: title, deps, spec, verify, body, or status (todo|active|done|blocked). Status moves are checked: at most one item active, done is final.",
      { type: "object", properties: { id: str("Item id, e.g. WI-2."), title: str("New title."), deps, spec: str('New spec reference, or "-" to clear.'), verify: str('New verify command (or "review"), or "-" to clear.'), body: str("New body."), status: { type: "string", enum: ["todo", "active", "done", "blocked"] } }, required: ["id"] },
      (p) => (plan) => updateItem(plan, p.id, p),
    ),
    planTool(
      "plan_remove",
      "Plan Remove",
      "Remove a work item that nothing depends on and that is not done.",
      { type: "object", properties: { id: str("Item id, e.g. WI-3.") }, required: ["id"] },
      (p) => (plan) => removeItem(plan, p.id),
    ),
  ];
}
