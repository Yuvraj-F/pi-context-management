/** Collectors: pure functions from per-run facts to metric observations. NO I/O inside a collector and
 * NO stored observations — they are EXECUTED ONLY WHEN A METRIC IS NEEDED (status request, edit
 * evaluation, window closing), and can be re-run at any time because the event log is append-only and
 * complete. Backfill is therefore not separate machinery: collectAll over the records dir simply scores
 * every completed run afresh. metricsKnown() is the sole source of known metric ids: an edit proposal
 * naming any other metric is a validation ERROR (nothing can measure it until a collector exists). */
import { readRunRecords } from "./records.ts";
import type { RunRecord } from "./types.ts";

/** The per-run input a collector sees (a completed run's record; more sources later if ever needed). */
export type RunFact = Pick<RunRecord, "id" | "version" | "exit" | "steps" | "nodesExecuted" | "edgesCrossed" | "coveredEdits" | "steers" | "asks">;

export interface Collector {
  /** stable collector id (namespace for its metrics) */
  id: string;
  /** metric ids this collector can produce */
  metrics: string[];
  /** metric → value for one run */
  collect(run: RunFact): Record<string, number>;
}

/** Rework exits: nodes executed more than once in one run (the loop revisited them). nodesExecuted keeps
 * one entry per visit after the first departure, so duplicates here are rework. */
export const reworkCount: Collector = {
  id: "rework-count",
  metrics: ["rework-count"],
  collect(run) {
    const seen = new Set<string>();
    let rework = 0;
    for (const n of run.nodesExecuted) {
      if (seen.has(n)) rework++;
      else seen.add(n);
    }
    return { "rework-count": rework };
  },
};

/** Run length: how many node executions it took to finish. */
export const nodesToFinish: Collector = {
  id: "nodes-to-finish",
  metrics: ["nodes-to-finish"],
  collect(run) {
    return { "nodes-to-finish": run.nodesExecuted.length };
  },
};

/** Backtrack exits from the edge list, one metric per interesting label: rework (the user sent work
 * back) and rejected (the user rejected the plan). Ask/choose are NOT edges (the node stays current),
 * they are counted from node-ask events instead (ask-count, below). Other labels are not counted. */
const LABEL_METRICS: Record<string, string> = {
  rework: "rework-exits",
  rejected: "plan-rejection-exits",
};

export const labelExits: Collector = {
  id: "label-exits",
  metrics: Object.values(LABEL_METRICS),
  collect(run) {
    const out: Record<string, number> = {};
    for (const m of Object.values(LABEL_METRICS)) out[m] = 0;
    for (const e of run.edgesCrossed) {
      const metric = LABEL_METRICS[e.label];
      if (metric) out[metric]++;
    }
    return out;
  },
};

/** User interruptions of one run: steers = the user sent a message while a node was working
 * (intervention events, counted at run end); asks = the agent consulted the user via the reserved
 * ask/choose escapes (node-ask events, counted at run end). Absent on pre-field records → 0. */
export const interruptions: Collector = {
  id: "interruptions",
  metrics: ["steer-count", "ask-count"],
  collect(run) {
    return { "steer-count": run.steers ?? 0, "ask-count": run.asks ?? 0 };
  },
};

export const defaultCollectors: Collector[] = [reworkCount, nodesToFinish, labelExits, interruptions];

/** One run's observations: identity + coverage context + the metric values. */
export interface Observation {
  runId: string;
  version: number;
  coveredEdits?: RunRecord["coveredEdits"];
  metrics: Record<string, number>;
}

/** Pure core: score the given run records with the given collectors (tests pass synthetic records). */
export function collect(records: RunFact[], collectors: Collector[] = defaultCollectors): Observation[] {
  return records.map((r) => ({
    runId: r.id,
    version: r.version,
    coveredEdits: r.coveredEdits,
    metrics: Object.assign({}, ...collectors.map((c) => c.collect(r))),
  }));
}

/** Score every completed run in the records dir. Run on demand — never scheduled. */
export function collectAll(recordsDir: string, collectors: Collector[] = defaultCollectors): Observation[] {
  return collect(readRunRecords(recordsDir) as RunFact[], collectors);
}

/** Every metric id any of the collectors can produce — the only known metrics (edit-prediction-metrics.ts). */
export function metricsKnown(collectors: Collector[] = defaultCollectors): Set<string> {
  return new Set(collectors.flatMap((c) => c.metrics));
}
