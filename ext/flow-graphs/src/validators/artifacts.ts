import { qualifiedProduces } from "../artifacts.ts";
import type { GraphFile, GraphValidator, Issue } from "../types.ts";

/** Artifact declarations: dotted names, required inputs produced on every path, optional-input
 * hints, and context policies (non-default values rejected until Phase B implements them). */
export const artifacts: GraphValidator = (g: GraphFile): Issue[] => {
  const issues: Issue[] = [];
  const err = (message: string) => issues.push({ validator: "artifacts", severity: "error", message });
  const warn = (message: string) => issues.push({ validator: "artifacts", severity: "warning", message });
  const dotted = /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/;
  const nodeNames = new Set(g.nodes.map((n) => n.name));

  // names, self-namespace, context policy
  for (const n of g.nodes) {
    for (const io of [...(n.inputs ?? []), ...(n.inputsOptional ?? [])]) {
      if (!dotted.test(io)) err(`${n.name}: input "${io}" must be a dotted artifact name (<node>.<name>)`);
      else if (!nodeNames.has(io.split(".")[0])) err(`${n.name}: input "${io}" references unknown node "${io.split(".")[0]}"`);
    }
    for (const io of n.inputs ?? []) {
      if ((n.inputsOptional ?? []).includes(io)) err(`${n.name}: input "${io}" declared both required and optional`);
    }
    for (const p of n.produces ?? []) {
      if (p.includes(".")) err(`${n.name}: produces "${p}" should be a bare name — the node's own namespace is implied ("${n.name}.<name>")`);
    }
    const c = n.context;
    if (c && ((c.thread !== undefined && c.thread !== "shared") || (c.system !== undefined && c.system !== "pi") || c.tools !== undefined)) {
      err(`${n.name}: context policy is not supported yet (Phase B) — remove the context field or use the defaults (thread shared, system pi)`);
    }
  }

  // Must-analysis. avail(n) = artifacts guaranteed to exist when n is entered, on EVERY path from start:
  //   avail(start) = ∅ (the first entry comes from nowhere)
  //   avail(n)     = ⋂ over predecessors p of ( avail(p) ∪ produced(p) )
  // Start from the universe and shrink to a fixpoint. Unreachable nodes are reachability's concern.
  const produced = new Map(g.nodes.map((n) => [n.name, new Set(qualifiedProduces(n))]));
  const preds = new Map(g.nodes.map((n) => [n.name, g.edges.filter((e) => e.to === n.name).map((e) => e.from)]));
  const universe = new Set<string>();
  for (const s of produced.values()) for (const a of s) universe.add(a);
  const avail = new Map<string, Set<string>>(g.nodes.map((n) => [n.name, n.name === g.start ? new Set<string>() : new Set(universe)]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of g.nodes) {
      if (n.name === g.start) continue;
      let inter: Set<string> | null = null;
      for (const p of preds.get(n.name) ?? []) {
        const s = new Set([...(avail.get(p) ?? []), ...(produced.get(p) ?? [])]);
        inter = inter === null ? s : new Set([...inter].filter((x) => s.has(x)));
      }
      const next = inter ?? new Set<string>(); // no predecessors → nothing guaranteed
      if (next.size !== (avail.get(n.name) as Set<string>).size) {
        avail.set(n.name, next);
        changed = true;
      }
    }
  }

  for (const n of g.nodes) {
    for (const io of n.inputs ?? []) {
      if (!avail.get(n.name)?.has(io)) err(`${n.name}: required input "${io}" is not produced on every path from start — make it optional (inputsOptional) or fix the graph`);
    }
    for (const io of n.inputsOptional ?? []) {
      if (avail.get(n.name)?.has(io)) warn(`${n.name}: input "${io}" is optional but produced on every path — consider making it required`);
    }
  }
  return issues;
};
