import type { EditRecord, EditValidator, Issue } from "../types.ts";

/** Root-cause ids group repeated attempts at the same defect; a blank or malformed id silently breaks the grouping. */
export const editRootCauseId: EditValidator = (r: EditRecord): Issue[] => {
  const id = (r.rootCauseId ?? "").trim();
  if (!id) return [{ validator: "edit-root-cause-id", severity: "error", message: "an edit record needs a root-cause id (cite an existing one or mint a new kebab-case id)" }];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id))
    return [{ validator: "edit-root-cause-id", severity: "error", message: `root-cause id "${id}" must be kebab-case (lowercase letters, digits, hyphens)` }];
  return [];
};
