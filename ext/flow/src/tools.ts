/**
 * Tool definitions: stage_done (ends or advances a stage; validated by code) and plan_add / plan_update /
 * plan_remove (the only way plan.md changes). JSON-schema parameters, plain-text results. The tools only work
 * while a flow is in progress; index.ts hides them from the model otherwise.
 */
import { join } from "node:path";
import { stageDone } from "./engine.ts";
import { addItem, removeItem, summarizePlan, updateItem, type Plan, type Result } from "./plan.ts";
import { applyPlanOp, taskTitle } from "./planfile.ts";
import { planStageProblems } from "./stages.ts";
import { readState, writeState } from "./state.ts";

export const TOOL_NAMES = ["stage_done", "plan_add", "plan_update", "plan_remove"] as const;

/** The plan operations by tool name — shared by the tools (plan stage: applies at once) and the implement loop (implement stage: proposal for the user). */
export const PLAN_OPS: Record<string, (args: any) => (plan: Plan) => Result> = {
  plan_add: (p) => (plan) => addItem(plan, p),
  plan_update: (p) => (plan) => updateItem(plan, p.id, p),
  plan_remove: (p) => (plan) => removeItem(plan, p.id),
};

const str = (description: string) => ({ type: "string", description });
const deps = { type: "array", items: { type: "string" }, description: 'Ids this item depends on, e.g. ["WI-1"]. Each must be an EARLIER item.' };

type Ctx = { cwd: string };
const text = (t: string, extra: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...extra });
const noFlow = () => text("No flow is in progress.", { isError: true });

function planTool(name: string, label: string, description: string, parameters: Record<string, unknown>) {
  return {
    name,
    label,
    description,
    parameters,
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: Ctx) {
      const args = params ?? {};
      const state = readState(ctx.cwd);
      const a = state.active;
      if (!a || a.phase === "approved" || a.phase === "complete") return noFlow();
      const dir = join(ctx.cwd, a.dir);
      if (a.stage === "plan") {
        const r = applyPlanOp(dir, taskTitle(dir, a.slug), name, args, PLAN_OPS[name](args));
        if (!r.ok) return text(`NOT saved: ${r.message}`, { isError: true });
        return text(`saved.\n${summarizePlan(r.plan!)}`);
      }
      // Implement stage: the plan stays flexible, but the user approves every change. Record the proposal and end the
      // run; at settle the user sees the change and answers (approve / amend / reject) and the run continues with it.
      const reason = (args.reason ?? "").trim();
      if (!reason) return text("During implementation every plan change needs a `reason` explaining why the plan must change (the user decides with it). Nothing was changed.", { isError: true });
      if (a.pendingOp) return text("A plan change is already awaiting the user's decision. Wait for the outcome before proposing another.", { isError: true });
      writeState(ctx.cwd, { ...state, active: { ...a, pendingOp: { tool: name, args, reason: reason.slice(0, 1000) } } });
      return text("Plan change recorded as a proposal. The run ends now; the user will approve, amend or reject it and you continue with their decision.", { terminate: true });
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
      { type: "object", properties: { title: str("Short title (≤100 chars)."), deps, spec: str('Spec reference, e.g. "spec.md#requirements".'), verify: str('How it will be known this item is done: free text the user approves — a check command, what the user will test, or "none because ...".'), body: str("What to do and the acceptance criteria."), reason: str("During implementation (required there): why the plan must change.") }, required: ["title"] },
    ),
    planTool(
      "plan_update",
      "Plan Update",
      "Change a work item: title, deps, spec, verify, body, or status (todo|active|done|blocked). Status moves are checked: at most one item active, done is final.",
      { type: "object", properties: { id: str("Item id, e.g. WI-2."), title: str("New title."), deps, spec: str('New spec reference, or "-" to clear.'), verify: str('New verify: free text (a command, what the user will test, "none because ..."), or "-" to clear.'), body: str("New body."), status: { type: "string", enum: ["todo", "active", "done", "blocked"] }, reason: str("During implementation (required there): why the plan must change.") }, required: ["id"] },
    ),
    planTool(
      "plan_remove",
      "Plan Remove",
      "Remove a work item that nothing depends on and that is not done.",
      { type: "object", properties: { id: str("Item id, e.g. WI-3."), reason: str("During implementation (required there): why the plan must change.") }, required: ["id"] },
    ),
  ];
}
