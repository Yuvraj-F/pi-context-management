import type { EditRecord, EditValidator, Issue } from "../types.ts";

export const editRationale: EditValidator = (r: EditRecord): Issue[] =>
  r.rationale.trim() ? [] : [{ validator: "edit-rationale", severity: "error", message: "an edit record needs a rationale" }];
