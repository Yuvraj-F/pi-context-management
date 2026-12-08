import type { GraphFile, GraphValidator, Issue } from "../types.ts";

export const structural: GraphValidator = (g: GraphFile): Issue[] => {
  const out: Issue[] = [];
  const names = new Set(g.nodes.map((n) => n.name));
  if (!names.size) out.push({ validator: "structure", severity: "error", message: "graph has no nodes" });
  if (!g.start || !names.has(g.start)) out.push({ validator: "structure", severity: "error", message: `start "${g.start}" is not a node` });
  const seen = new Set<string>();
  for (const n of g.nodes) {
    if (seen.has(n.name)) out.push({ validator: "structure", severity: "error", message: `duplicate node ${n.name}` });
    seen.add(n.name);
    const known = new Set(["llm", "code", "approval", "user"]);
    if (!known.has(n.type)) out.push({ validator: "structure", severity: "error", message: `${n.name}: unknown type "${n.type}"` });
    if (!Array.isArray(n.outputs)) out.push({ validator: "structure", severity: "error", message: `${n.name}: outputs must be a list` });
  }
  for (const [i, e] of g.edges.entries()) {
    if (!names.has(e.from) || !names.has(e.to)) out.push({ validator: "structure", severity: "error", message: `edge ${i}: ${e.from} → ${e.to} references an unknown node` });
  }
  return out;
};
