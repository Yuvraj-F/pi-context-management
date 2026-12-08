/** The list of active validators — one line each. Add: new file in this dir, one import + one entry.
 * Remove/disable: drop the entry; the file stays. The run logic lives in ../validators.ts. */
import type { EditValidator, GraphValidator } from "../types.ts";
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
