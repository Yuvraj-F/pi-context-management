/**
 * Dependency-graph checks for a plan. Pure functions, no dependencies (a topological check
 * is ~30 lines; a library would add a dependency to an extension folder with no node_modules).
 * The list order of the items is the build order, so every dependency must point to an EARLIER item.
 */

export interface Node {
  id: string;
  deps: string[];
}

/** Human-readable problems; empty when the graph is sound. */
export function checkGraph(nodes: Node[]): string[] {
  const problems: string[] = [];
  const pos = new Map<string, number>();
  nodes.forEach((n, i) => {
    if (pos.has(n.id)) problems.push(`duplicate id ${n.id}`);
    else pos.set(n.id, i);
  });
  for (const [i, n] of nodes.entries()) {
    for (const d of n.deps) {
      if (d === n.id) problems.push(`${n.id} depends on itself`);
      else if (!pos.has(d)) problems.push(`${n.id} depends on unknown item ${d}`);
      else if (pos.get(d)! > i) problems.push(`${n.id} depends on ${d}, which comes later in the list (order the list so dependencies come first)`);
    }
  }
  const cycle = findCycle(nodes);
  if (cycle) problems.push(`dependency cycle: ${cycle.join(" → ")}`);
  return problems;
}

/** First dependency cycle found (as a closed path), or null. */
export function findCycle(nodes: Node[]): string[] | null {
  const deps = new Map(nodes.map((n) => [n.id, n.deps]));
  const state = new Map<string, 0 | 1 | 2>(); // 0/undefined = unseen, 1 = on stack, 2 = done
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      if (!deps.has(d)) continue;
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const n of nodes) {
    const c = visit(n.id);
    if (c) return c;
  }
  return null;
}

/** Ids whose dependencies are all in `done` and that are not themselves done (what can start now). */
export function ready(nodes: Node[], done: Set<string>): string[] {
  return nodes.filter((n) => !done.has(n.id) && n.deps.every((d) => done.has(d))).map((n) => n.id);
}

/** Mermaid flowchart text (for humans; paste into any viewer). */
export function mermaid(nodes: Array<Node & { title?: string }>): string {
  const lines = ["flowchart TD"];
  for (const n of nodes) {
    lines.push(`  ${n.id.replace(/\W/g, "_")}["${n.id}${n.title ? `: ${n.title.replace(/"/g, "'")}` : ""}"]`);
    for (const d of n.deps) lines.push(`  ${d.replace(/\W/g, "_")} --> ${n.id.replace(/\W/g, "_")}`);
  }
  return lines.join("\n");
}
