/** `/graph` (no subcommand): status — graph shape, approval state, run state. */
import { graphDir, recordsDir, loadGraph } from "../../core/loader.ts";
import { readRunState } from "../runtime.ts";

export function statusCommand(_pi: unknown, project: string, ctx: any) {
  const r = loadGraph(graphDir(project));
  if (!r.ok) return void ctx.ui.notify(`graph: ${r.error}`, "warning");
  const errs = r.issues.filter((i) => i.severity === "error");
  const run = readRunState(project);
  ctx.ui.notify(
    [
      `graph: ${r.graph.name} — start=${r.graph.start}, ${r.graph.nodes.length} nodes, ${r.graph.edges.length} edges`,
      errs.length ? `INVALID (${errs.length} errors): ${errs.map((i) => i.message).join("; ")}` : "valid",
      r.hashState === "approved" ? "hashes match the approved record" : r.hashState === "unapproved" ? "CHANGES SINCE APPROVAL — nodes will not run until re-approved" : "no approval recorded yet",
      run ? `run in progress: at "${run.node}" (step ${run.steps}, last label ${run.lastLabel ?? "—"})` : "no run in progress (`/graph run`)",
      `(editable layer: ${graphDir(project)}, records: ${recordsDir(project)})`,
    ].join("\n"),
    errs.length || r.hashState !== "approved" ? "warning" : "info",
  );
}
