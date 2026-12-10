import type { EditRecord, EditValidator, Issue } from "../types.ts";
import { readEdits } from "../records.ts";

/** Unknown prediction metrics: a warning, not an error (the agent may introduce a new metric id), but the
 * proposal dialog shows it so the human knows no collector/backfill history exists for the metric yet.
 * Known = named in an earlier approved edit's predictions. Prior edits live next to the graph layer. */
export const editPredictionMetrics: EditValidator = (r: EditRecord, ctx): Issue[] => {
  let known: Set<string>;
  try {
    known = new Set(readEdits(joinRecords(ctx.dir)).flatMap((e) => (e.predictions ?? []).map((p) => p.metric)));
  } catch {
    known = new Set();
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
