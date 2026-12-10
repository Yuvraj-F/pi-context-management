/** Warning (not error) for files in the editable layer that no node references. hashState() counts them
 * as content that must be approved, so an unnoticed stray file turns the graph unapproved after the next
 * approve(); surfacing it at validation time makes the cause visible instead of a generic "changes since
 * approval" message later. */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { GraphFile, GraphValidator, Issue, ValidationCtx } from "../types.ts";

export const unreferencedFiles: GraphValidator = (g: GraphFile, ctx: ValidationCtx): Issue[] => {
  let entries: string[];
  try {
    entries = readdirSync(ctx.dir);
  } catch {
    return [];
  }
  const referenced = new Set(g.nodes.filter((n) => n.file).map((n) => n.file as string));
  return entries
    .filter((name) => name !== "graph.json" && !referenced.has(name))
    .sort()
    .map((name) => ({
      validator: "unreferenced-file",
      severity: "warning" as const,
      message: `file "${name}" in the graph layer is not referenced by any node — it must be approved like everything else; remove it or reference it`,
    }));
};
