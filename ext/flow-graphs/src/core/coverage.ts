/** Coverage: which earlier edits a run exercised (pure, no I/O — tested with fakes).
 *
 * A run COVERS an edit when it executes a node the edit added or changed, or crosses an edge the edit
 * added. Covered edits are recorded two ways: as `coverage` events appended while the run is going (so
 * aborted runs and mid-run consumers get the facts — see index.ts's logCoverage), and on the RunRecord
 * of completed runs. `coveredEditsFromEvents` scores every run in an event stream, including aborted
 * ones (append-only: nothing on the edit or run records is rewritten). */
import type { RunEvent } from "./events.ts";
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

/** Coverage for EVERY run in an event stream, including the ones that never wrote a run record
 * (stopped, crashed, abandoned) — the whole point of events being appended as things happen.
 * Rebuilds each run's nodes/edges from node-enter/node-exit events and applies coveredEditsForRun.
 * Edges need the `to` node, which node-exit events carry only since it was added (older events are
 * matched on nodes only). Returns one entry per run id, in first-appearance order. */
export function coveredEditsFromEvents(edits: EditRecord[], events: RunEvent[]): Map<string, NonNullable<RunRecord["coveredEdits"]>> {
  const runs = new Map<string, { version: number; nodes: string[]; edges: { from: string; label: string; to?: string }[] }>();
  const get = (run: string) => {
    let r = runs.get(run);
    if (!r) runs.set(run, (r = { version: 0, nodes: [], edges: [] }));
    return r;
  };
  for (const e of events) {
    if (e.type === "run-start") get(e.run).version = (e.version as number) ?? 0;
    else if (e.type === "node-enter") {
      const r = get(e.run);
      if (!r.nodes.includes(e.node as string)) r.nodes.push(e.node as string);
    } else if (e.type === "node-exit") {
      get(e.run).edges.push({ from: e.node as string, label: e.label as string, to: e.to as string | undefined });
    }
  }
  const out = new Map<string, NonNullable<RunRecord["coveredEdits"]>>();
  for (const [runId, r] of runs) {
    const covered = coveredEditsForRun(edits, { version: r.version, nodesExecuted: r.nodes, edgesCrossed: r.edges as RunRecord["edgesCrossed"] });
    if (covered) out.set(runId, covered);
  }
  return out;
}
