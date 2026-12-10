import type { EditRecord, EditValidator, Issue } from "../types.ts";

/** Structured predictions must be complete and well-formed; malformed entries are errors, never silently dropped or coerced. */
export const editPredictions: EditValidator = (r: EditRecord): Issue[] => {
  const issues: Issue[] = [];
  (r.predictions ?? []).forEach((p, i) => {
    const where = `prediction ${i + 1}${p?.metric ? ` (${p.metric})` : ""}`;
    if (!String(p?.metric ?? "").trim()) issues.push({ validator: "edit-predictions", severity: "error", message: `${where}: missing metric id` });
    if (p?.direction !== "up" && p?.direction !== "down")
      issues.push({ validator: "edit-predictions", severity: "error", message: `${where}: direction must be "up" or "down" (got ${JSON.stringify(p?.direction)})` });
    if (!String(p?.size ?? "").trim()) issues.push({ validator: "edit-predictions", severity: "error", message: `${where}: missing expected size` });
    if (!String(p?.window ?? "").trim()) issues.push({ validator: "edit-predictions", severity: "error", message: `${where}: missing window (closing rule)` });
  });
  return issues;
};
