/** Two registries: graph validators run on a copy after applying an edit (and on load); edit validators run on the record. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EditRecord, EditValidator, GraphFile, GraphValidator, Issue, ValidationCtx } from "./types.ts";

export const graphValidators: GraphValidator[] = [
  vStructure,
  vReachability,
  vLoopThroughApproval,
  vOutputsMatchEdges,
  vNodeFilesExist,
];

export const editValidators: EditValidator[] = [
  (r) => (r.prediction.trim() ? [] : [{ validator: "edit-prediction", severity: "error", message: "an edit record needs a falsifiable prediction" }]),
  (r) => (r.rationale.trim() ? [] : [{ validator: "edit-rationale", severity: "error", message: "an edit record needs a rationale" }]),
];

export function runGraphValidators(graph: GraphFile, ctx: ValidationCtx): Issue[] {
  return graphValidators.flatMap((v) => {
    try {
      return v(graph, ctx);
    } catch (e) {
      return [{ validator: "internal", severity: "error", message: `validator crashed: ${(e as Error).message}` }];
    }
  });
}

export function runEditValidators(record: EditRecord, ctx: ValidationCtx): Issue[] {
  return editValidators.flatMap((v) => v(record, ctx));
}

const node = (g: GraphFile, name: string) => g.nodes.find((n) => n.name === name);

function vStructure(g: GraphFile): Issue[] {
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
}

function vReachability(g: GraphFile): Issue[] {
  if (!node(g, g.start)) return [];
  const seen = new Set([g.start]);
  const queue = [g.start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of g.edges.filter((e) => e.from === cur)) if (!seen.has(e.to)) (seen.add(e.to), queue.push(e.to));
  }
  return g.nodes.filter((n) => !seen.has(n.name)).map((n) => ({ validator: "reachability", severity: "error", message: `${n.name} is unreachable from ${g.start}` }));
}

/** Every cycle must pass through a human node (approval or user): no unattended loop. */
function vLoopThroughApproval(g: GraphFile): Issue[] {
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
}

function vOutputsMatchEdges(g: GraphFile): Issue[] {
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
}

function vNodeFilesExist(g: GraphFile, ctx: ValidationCtx): Issue[] {
  return g.nodes
    .filter((n) => n.type === "code")
    .filter((n) => n.file && !existsSync(join(ctx.dir, n.file)))
    .map((n) => ({ validator: "node-file", severity: "error", message: `code node ${n.name}: file ${n.file} is missing` }));
}

