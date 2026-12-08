/** Two registries: graph validators run on a copy after applying an edit (and on load); edit validators run on the record.
 * Adding a validator: new file in this dir, one import + one entry below. Removing/disabling: drop the entry; the file stays. */
import type { EditRecord, EditValidator, GraphFile, GraphValidator, Issue, ValidationCtx } from "../types.ts";
import { structural } from "./structural.ts";
import { reachability } from "./reachability.ts";
import { loopThroughApproval } from "./loop-through-approval.ts";
import { outputsMatchEdges } from "./outputs-match-edges.ts";
import { nodeFilesExist } from "./node-files-exist.ts";
import { editPrediction } from "./edit-prediction.ts";
import { editRationale } from "./edit-rationale.ts";

export const graphValidators: GraphValidator[] = [
  structural,
  reachability,
  loopThroughApproval,
  outputsMatchEdges,
  nodeFilesExist,
];

export const editValidators: EditValidator[] = [
  editPrediction,
  editRationale,
];

export function runGraphValidators(graph: GraphFile, ctx: ValidationCtx): Issue[] {
  return graphValidators.flatMap((v) => {
    try {
      return v(graph, ctx);
    } catch (e) {
      return [{ validator: "internal", severity: "error", message: `validator crashed: ${(e as Error).message}` }];
    }
  });
}

export function runEditValidators(record: EditRecord, ctx: ValidationCtx): Issue[] {
  return editValidators.flatMap((v) => v(record, ctx));
}
