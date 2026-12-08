import type { GraphFile, GraphValidator, Issue } from "../types.ts";
import { node } from "./util.ts";

export const outputsMatchEdges: GraphValidator = (g: GraphFile): Issue[] => {
  const issues: Issue[] = [];
  for (const e of g.edges) {
    const n = node(g, e.from);
    if (!n) continue;
    if (!n.outputs.includes(e.label)) issues.push({ validator: "outputs", severity: "error", message: `${n.name} → ${e.to} uses label "${e.label}" which ${n.name} does not declare` });
  }
  for (const n of g.nodes) {
    const used = new Set(g.edges.filter((e) => e.from === n.name).map((e) => e.label));
    for (const o of n.outputs) if (!used.has(o)) issues.push({ validator: "outputs", severity: "warning", message: `${n.name} declares output "${o}" with no edge` });
  }
  return issues;
};
