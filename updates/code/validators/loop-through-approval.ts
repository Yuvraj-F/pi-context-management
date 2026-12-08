import type { GraphFile, GraphValidator, Issue } from "../types.ts";

/** Every cycle must pass through a human node (approval or user): no unattended loop. */
export const loopThroughApproval: GraphValidator = (g: GraphFile): Issue[] => {
  const issues: Issue[] = [];
  const adj = new Map(g.nodes.map((n) => [n.name, g.edges.filter((e) => e.from === n.name).map((e) => e.to)]));
  const state = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 on stack, 2 done
  const stack: string[] = [];
  const approval = new Set(g.nodes.filter((n) => n.type === "approval" || n.type === "user").map((n) => n.name));
  const check = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const s = state.get(v) ?? 0;
      if (s === 1) {
        const cyc = stack.slice(stack.indexOf(v));
        if (!cyc.some((n) => approval.has(n))) issues.push({ validator: "loop-approval", severity: "error", message: `loop ${cyc.join(" → ")} → ${v} passes no approval node` });
      } else if (s === 0) check(v);
    }
    stack.pop();
    state.set(u, 2);
  };
  for (const n of g.nodes) if ((state.get(n.name) ?? 0) === 0) check(n.name);
  return issues;
};
