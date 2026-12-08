import type { EditRecord, EditValidator, Issue } from "../types.ts";

export const editPrediction: EditValidator = (r: EditRecord): Issue[] =>
  r.prediction.trim() ? [] : [{ validator: "edit-prediction", severity: "error", message: "an edit record needs a falsifiable prediction" }];
