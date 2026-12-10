import { existsSync } from "node:fs";
import { join } from "node:path";
import type { GraphFile, GraphValidator, Issue, ValidationCtx } from "../types.ts";

export const nodeFilesExist: GraphValidator = (g: GraphFile, ctx: ValidationCtx): Issue[] => {
  return g.nodes
    .filter((n) => n.type === "code")
    .filter((n) => n.file && !existsSync(join(ctx.dir, n.file)))
    .map((n) => ({ validator: "node-file", severity: "error", message: `code node ${n.name}: file ${n.file} is missing` }));
};
