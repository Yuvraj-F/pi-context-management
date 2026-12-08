import type { GraphFile, GraphValidator, Issue } from "../types.ts";
import { node } from "./util.ts";

export const reachability: GraphValidator = (g: GraphFile): Issue[] => {
  if (!node(g, g.start)) return [];
  const seen = new Set([g.start]);
  const queue = [g.start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of g.edges.filter((e) => e.from === cur)) if (!seen.has(e.to)) (seen.add(e.to), queue.push(e.to));
  }
  return g.nodes.filter((n) => !seen.has(n.name)).map((n) => ({ validator: "reachability", severity: "error", message: `${n.name} is unreachable from ${g.start}` }));
};
