/** Validation logic: runs the active validators listed in ./validators/index.ts over a graph or edit record.
 * Graph validators run on a copy after applying an edit (and on load); edit validators run on the record. */
import type { EditRecord, GraphFile, Issue, ValidationCtx } from "./types.ts";
import { graphValidators, editValidators } from "./validators/index.ts";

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
  return editValidators.flatMap((v) => {
    try {
      return v(record, ctx);
    } catch (e) {
      return [{ validator: "internal", severity: "error" as const, message: `edit validator crashed: ${(e as Error).message}` }];
    }
  });
}
