import type { EditRecord, EditValidator, Issue } from "../types.ts";
import { readEdits } from "../records.ts";
import { metricsKnown } from "../collectors.ts";

/** Unknown prediction metrics: a warning, not an error (the agent may introduce a new metric id), but the
 * proposal dialog shows it so the human knows no collector history exists for the metric yet. Known = any
 * metric a collector produces (collector-side truth, executed on demand) or an earlier approved edit measured. */
export const editPredictionMetrics: EditValidator = (r: EditRecord, ctx): Issue[] => {
  let known: Set<string>;
  try {
    known = new Set([...metricsKnown(), ...readEdits(joinRecords(ctx.dir)).flatMap((e) => (e.predictions ?? []).map((p) => p.metric))]);
  } catch {
    known = metricsKnown();
  }
  return (r.predictions ?? [])
    .filter((p) => p?.metric && !known.has(p.metric))
    .map((p) => ({
      validator: "edit-prediction-metrics",
      severity: "warning" as const,
      message: `metric "${p.metric}" is new (no earlier edit measured it) — fine if you intend to introduce it; if not, check the id against earlier edits`,
    }));
};

const joinRecords = (dir: string) => `${dir}/../records`;
