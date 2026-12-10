import type { EditRecord, EditValidator, Issue } from "../types.ts";
import { metricsKnown } from "../collectors.ts";

/** Unknown prediction metrics are an ERROR: the known set is exactly what collectors can produce, and no
 * collector can ever measure a metric the agent invented — counting earlier edits' metrics as "known" let a
 * typo ("rework-cout") warn once and then legitimize itself forever. If the agent wants a new metric, the
 * fix is a collector, not a bare prediction id. */
export const editPredictionMetrics: EditValidator = (r: EditRecord, ctx): Issue[] => {
  const known = metricsKnown();
  void ctx;
  return (r.predictions ?? [])
    .filter((p) => p?.metric && !known.has(p.metric))
    .map((p) => ({
      validator: "edit-prediction-metrics",
      severity: "error" as const,
      message: `metric "${p.metric}" is not produced by any collector — nothing can ever measure it; use a collector metric id or propose a collector for it`,
    }));
};

const joinRecords = (dir: string) => `${dir}/../records`;
