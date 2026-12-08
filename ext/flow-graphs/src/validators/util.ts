import type { GraphFile, Issue } from "../types.ts";

/** Look up a node by name. */
export const node = (g: GraphFile, name: string) => g.nodes.find((n) => n.name === name);
