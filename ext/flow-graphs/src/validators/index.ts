/** The list of active validators — one line each. Add: new file in this dir, one import + one entry.
 * Remove/disable: drop the entry; the file stays. The run logic lives in ../validators.ts. */
import type { EditValidator, GraphValidator } from "../types.ts";
import { structural } from "./structural.ts";
import { reachability } from "./reachability.ts";
import { loopThroughApproval } from "./loop-through-approval.ts";
import { outputsMatchEdges } from "./outputs-match-edges.ts";
import { nodeFilesExist } from "./node-files-exist.ts";
import { nodeFilePath } from "./node-file-path.ts";
import { artifacts } from "./artifacts.ts";
import { unreferencedFiles } from "./unreferenced-files.ts";
import { editPrediction } from "./edit-prediction.ts";
import { editRationale } from "./edit-rationale.ts";
import { editRootCauseId } from "./edit-root-cause-id.ts";
import { editPredictions } from "./edit-predictions.ts";
import { editPredictionMetrics } from "./edit-prediction-metrics.ts";

export const graphValidators: GraphValidator[] = [
  structural,
  reachability,
  loopThroughApproval,
  outputsMatchEdges,
  nodeFilesExist,
  nodeFilePath,
  artifacts,
  unreferencedFiles,
];

export const editValidators: EditValidator[] = [
  editPrediction,
  editRationale,
  editRootCauseId,
  editPredictions,
  editPredictionMetrics,
];
