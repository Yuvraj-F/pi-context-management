/** The graph-edit tools: propose (stage a copy + validate the record) and submit (validate the staged
 * copy, ask the user, apply). They share one module-level `stagedEdit` — a re-propose re-stages. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { graphDir } from "../../core/loader.ts";
import { stageCopy, validateStaged, applyStaged, stagedChanges, graphDiff, stagingHashes, stagingDir } from "../../core/editFlow.ts";
import { runEditValidators } from "../../core/validators.ts";
import { readRunState, text } from "../runtime.ts";
import type { EditRecord, Prediction } from "../../core/types.ts";

export function registerGraphEditTools(pi: ExtensionAPI) {
  let stagedEdit: EditRecord | null = null;

  pi.registerTool({
    name: "graph_edit_propose",
    label: "Graph Edit Propose",
    description:
      "Propose an edit to the workflow graph. Call graph_reference FIRST: it explains what nodes can and cannot do and which other improvement methods exist (AGENTS.md, README, memory, scripts) — do not guess node fields or capabilities. Stages a copy of the graph layer at .pi/graph/staging/ — make your changes THERE with normal write/edit tools (the live layer is write-protected), then call graph_edit_submit. Provide a falsifiable prediction: what will measurably improve after the next run.",
    parameters: {
      type: "object",
      properties: {
        root_cause_id: { type: "string", description: "Stable id grouping attempts at this defect. Cite an existing root-cause id from earlier edits.jsonl, or mint a new short kebab-case id (e.g. rc-pick-item-blind)." },
        root_cause: { type: "string", description: "The node or graph defect this edit responds to." },
        change: { type: "string", description: "What you are changing, concretely." },
        rationale: { type: "string", description: "Why this change should fix it." },
        prediction: { type: "string", description: "Free-text before/after claim for the user's approval dialog." },
        predictions: {
          type: "array",
          description: "Structured, mechanically judgeable predictions — only metrics you EXPECT TO MOVE. Unmentioned metrics are implicitly predicted to stay put.",
          items: {
            type: "object",
            properties: {
              metric: { type: "string", description: "Metric id (existing from earlier edits, or new kebab-case id you introduce)." },
              direction: { type: "string", enum: ["up", "down"] },
              size: { type: "string", description: "Expected size/threshold, e.g. '>20% fewer rework exits'." },
              window: { type: "string", description: "Closing rule, e.g. '5 covering runs or 20 total runs'." },
            },
            required: ["metric", "direction", "size", "window"],
          },
        },
      },
      required: ["root_cause_id", "root_cause", "change", "rationale", "prediction"],
    },
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: { cwd: string }) {
      if (!existsSync(graphDir(ctx.cwd))) return text("No graph to edit — /graph init first.", { isError: true });
      const edit: EditRecord = {
        id: `edit-${Date.now()}`,
        date: new Date().toISOString(),
        version: 0, // stamped by applyStaged at approval
        rootCauseId: String(params.root_cause_id ?? "").trim(),
        rootCause: String(params.root_cause ?? "").trim(),
        change: String(params.change ?? "").trim(),
        rationale: String(params.rationale ?? "").trim(),
        prediction: String(params.prediction ?? "").trim(),
        // kept as given: malformed entries are reported by the edit validators, not silently dropped or coerced
        predictions: Array.isArray(params.predictions)
          ? (params.predictions as any[]).map((p) => ({
              metric: String(p?.metric ?? "").trim(),
              direction: p?.direction as Prediction["direction"],
              size: String(p?.size ?? "").trim(),
              window: String(p?.window ?? "").trim(),
            }))
          : [],
      };
      // Validate the record BEFORE staging: a re-propose re-stages (wiping staged work), so record errors
      // must surface here, while nothing has been staged yet — not at submit time.
      const recErrs = runEditValidators(edit, { dir: graphDir(ctx.cwd) }).filter((i) => i.severity === "error");
      if (recErrs.length) return text(`Proposal not staged — fix these and call graph_edit_propose again:\n- ${recErrs.map((i) => i.message).join("\n- ")}`, { isError: true });
      stagedEdit = edit;
      stageCopy(ctx.cwd);
      return text(`Staged a copy at ${stagingDir(ctx.cwd)}. Make your graph changes there (graph.json and node files), then call graph_edit_submit. The user will be asked to approve; nothing goes live without approval.`);
    },
  } as any);

  pi.registerTool({
    name: "graph_edit_submit",
    label: "Graph Edit Submit",
    description: "Submit your staged graph edit for validation and user approval. Validates the staged copy; on approval it replaces the live graph layer and records approval hashes. Do not call until your staging changes are complete.",
    parameters: { type: "object", properties: {}, required: [] },
    executionMode: "sequential",
    async execute(_id: string, _params: any, _s: unknown, _u: unknown, ctx: { cwd: string; ui: any }) {
      if (!stagedEdit) return text("No proposal in progress — call graph_edit_propose first.", { isError: true });
      if (!existsSync(stagingDir(ctx.cwd))) return text("No staging copy — call graph_edit_propose first.", { isError: true });
      // an edit applied mid-run would swap the graph under the run's feet: the current node could
      // vanish and the run record would mix two versions. Finish (or /graph stop) first.
      if (readRunState(ctx.cwd))
        return text("A graph run is in progress — edits cannot be applied mid-run. Finish or /graph stop the run, then submit.", { isError: true });
      const v = validateStaged(ctx.cwd);
      if (!v.ok) return text(`Staged graph is INVALID, not submitted: ${v.error}. Fix the staging copy and resubmit.`, { isError: true });
      const changes = stagedChanges(ctx.cwd);
      if (!changes.length) return text("Staged copy is identical to the live graph — nothing to approve. Make your changes in the staging dir first.", { isError: true });
      const e = stagedEdit;
      const recErrs = runEditValidators(e, { dir: graphDir(ctx.cwd) }).filter((i) => i.severity === "error");
      if (recErrs.length) return text(`Edit record invalid: ${recErrs.map((i) => i.message).join("; ")}`, { isError: true });
      const diff = graphDiff(ctx.cwd);
      const ops: string[] = [
        ...diff.addedNodes.map((n) => `added node ${n}`),
        ...diff.removedNodes.map((n) => `removed node ${n}`),
        ...diff.changedNodes.map((n) => `changed node ${n}`),
        ...diff.addedEdges.map((x) => `added edge ${x.from} —"${x.label}"→ ${x.to}`),
        ...diff.removedEdges.map((x) => `removed edge ${x.from} —"${x.label}"→ ${x.to}`),
      ];
      const desc = [
        `Graph edit proposal "${e.id}" (${changes.length} file change${changes.length === 1 ? "" : "s"}):`,
        ...changes.map((c) => `  - ${c}`),
        ...ops.map((c) => `  - (graph) ${c}`),
        `Root cause [${e.rootCauseId}]: ${e.rootCause}`,
        `Change: ${e.change}`,
        `Rationale: ${e.rationale}`,
        `Prediction: ${e.prediction}`,
        ...e.predictions.map((p) => `  - metric ${p.metric}: expect ${p.direction} — ${p.size} (window: ${p.window})`),
        ...(v.issues.length ? [`Warnings: ${v.issues.map((i) => i.message).join("; ")}`] : []),
      ].join("\n");
      const shown = stagingHashes(ctx.cwd); // what the dialog describes; applyStaged refuses if staging drifts from this
      const yes = await ctx.ui.confirm("Apply this graph edit?", desc);
      if (!yes) return text("User declined the edit. The staging copy remains at .pi/graph/staging/ — revise and resubmit, or graph_edit_propose again.");
      try {
        applyStaged(ctx.cwd, e, shown);
      } catch (err) {
        return text(`Edit NOT applied: ${(err as Error).message}`, { isError: true });
      }
      stagedEdit = null;
      return text(`Edit applied and approved: the live graph now matches the staged copy (${changes.length} change${changes.length === 1 ? "" : "s"}); approval hashes recorded. Run /graph run to test the prediction.`);
    },
  } as any);
}
