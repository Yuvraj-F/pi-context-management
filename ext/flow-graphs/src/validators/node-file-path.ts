import { isAbsolute, resolve, sep } from "node:path";
import type { GraphFile, GraphValidator, Issue, ValidationCtx } from "../types.ts";

/** Node file paths must stay inside the editable layer: an escaping path would run unguarded,
 * unhashed code from outside `.pi/graph/nodes/`. Absolute paths and `..` escapes are errors. */
export const nodeFilePath: GraphValidator = (g: GraphFile, ctx: ValidationCtx): Issue[] => {
  return g.nodes
    .filter((n) => n.type === "code" && n.file)
    .filter((n) => {
      if (isAbsolute(n.file!)) return true;
      const p = resolve(ctx.dir, n.file!);
      return !p.startsWith(ctx.dir + sep);
    })
    .map((n) => ({ validator: "node-file-path", severity: "error", message: `code node ${n.name}: file path "${n.file}" escapes the editable layer — relative paths inside .pi/graph/nodes/ only` }));
};
