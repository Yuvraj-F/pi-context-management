import type { GraphFile, GraphValidator, Issue } from "../types.ts";

/**
 * Every cycle must pass through a human node (approval or user): no unattended loop.
 *
 * Method: delete every human node, then look for cycles in what is left. Any cycle that survives the
 * deletion is, by construction, a loop with no human node on it — and every such loop survives it, so
 * the check is complete. (The previous version only inspected cycles closed by DFS back edges and
 * skipped edges into finished nodes, so a loop that re-entered an already-explored region was missed.)
 *
 * Cycles are reported per strongly connected component (Tarjan): one issue per unattended loop region,
 * listing its nodes, rather than one issue per elementary cycle (which can be exponentially many).
 */
export const loopThroughApproval: GraphValidator = (g: GraphFile): Issue[] => {
  const human = new Set(g.nodes.filter((n) => n.type === "approval" || n.type === "user").map((n) => n.name));
  const names = g.nodes.map((n) => n.name).filter((n) => !human.has(n));
  const keep = new Set(names);
  const adj = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of g.edges) if (keep.has(e.from) && keep.has(e.to)) adj.get(e.from)!.push(e.to);

  // Tarjan's SCC, iterative so a long chain of nodes cannot overflow the call stack.
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  for (const root of names) {
    if (index.has(root)) continue;
    const work: Array<{ v: string; i: number }> = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const top = work[work.length - 1];
      const succ = adj.get(top.v)!;
      if (top.i < succ.length) {
        const w = succ[top.i++];
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1].v;
        low.set(parent, Math.min(low.get(parent)!, low.get(top.v)!));
      }
      if (low.get(top.v) === index.get(top.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          comp.push(w);
        } while (w !== top.v);
        sccs.push(comp.reverse());
      }
    }
  }

  const issues: Issue[] = [];
  for (const comp of sccs) {
    const selfLoop = comp.length === 1 && adj.get(comp[0])!.includes(comp[0]);
    if (comp.length > 1 || selfLoop)
      issues.push({
        validator: "loop-approval",
        severity: "error",
        message: selfLoop
          ? `${comp[0]} loops to itself without passing an approval or user node`
          : `nodes ${comp.join(", ")} form a loop that passes no approval or user node`,
      });
  }
  return issues;
};
