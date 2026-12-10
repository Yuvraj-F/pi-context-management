/** Coverage: which earlier edits a run exercised (pure, no I/O — tested with fakes).
 *
 * A run COVERS an edit when it executes a node the edit added or changed, or crosses an edge the edit
 * added. This is the write path for the measurement design's coverage question ("did later runs actually
 * exercise the change?") — the adapter computes it once per completed run and stores it on the RunRecord
 * (append-only: nothing on the edit or run records is rewritten). Windows/evaluation come later; this only
 * records facts. */
import type { CoverageOps, EditRecord, RunRecord } from "./types.ts";

const edgeKey = (e: { from: string; label: string; to: string }) => `${e.from}\u0000${e.label}\u0000${e.to}`;

/** Coverage of one edit's ops by one run. */
export function runCoverage(
  ops: CoverageOps,
  run: Pick<RunRecord, "nodesExecuted" | "edgesCrossed">,
): { covered: boolean; nodes: string[]; edges: string[] } {
  const touched = new Set([...ops.addedNodes, ...ops.changedNodes]);
  const nodes = run.nodesExecuted.filter((n) => touched.has(n));
  const addedEdges = new Set(ops.addedEdges.map(edgeKey));
  const edges = run.edgesCrossed.filter((e) => addedEdges.has(edgeKey(e))).map(edgeKey);
  return { covered: nodes.length > 0 || edges.length > 0, nodes, edges };
}

/** Every edit this run covered (edit version must be ≤ the version the run executed). Edits without
 * coverage ops (seed installs) are skipped; an edit whose touched nodes/edges were not exercised is
 * simply absent — absence is the fact "not covered yet". */
export function coveredEditsForRun(edits: EditRecord[], run: Pick<RunRecord, "version" | "nodesExecuted" | "edgesCrossed">): RunRecord["coveredEdits"] {
  const out: NonNullable<RunRecord["coveredEdits"]> = [];
  for (const edit of edits) {
    if (!edit.coverage || edit.version > run.version) continue;
    const c = runCoverage(edit.coverage, run);
    if (c.covered) out.push({ editId: edit.id, nodes: c.nodes, edges: c.edges });
  }
  return out.length ? out : undefined;
}
