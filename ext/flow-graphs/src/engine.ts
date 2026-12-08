/**
 * Pure graph-walk engine: no pi imports, no I/O (tested with fakes, like flow's src/engine.ts).
 * The adapter (index.ts) reads the run state, asks this module what to do for the current node,
 * performs the action (send a message, confirm dialog, code module), and advances here.
 *
 * Node contract (keep-forever interface):
 *   llm      — the adapter prompts the live session; the agent exits by calling the node_done tool
 *              with { output, summary }; output must be one of the node's declared outputs.
 *   code     — the adapter imports <graph-dir>/<node.file>; its default export `run()` returns
 *              { output, note? } with output ∈ outputs.
 *   approval — the adapter shows a Yes/No confirm; labels are the node's outputs (approved/rejected…).
 *   user     — the adapter asks the user for free text; the reply advances via the node's output(s).
 *
 * A node whose chosen output has no outgoing edge ends the run (sink; outputs-match-edges flags a
 * missing edge only as a warning, so this is a legal way to finish).
 */
import type { Artifact, GraphFile, NodeDef } from "./types.ts";

/** Persisted by the adapter (records dir, run-state.json). node = null → not running. */
export interface RunState {
  node: string | null;
  startedAt: string;
  steps: number;
  lastLabel: string | null;
  /** captured by the adapter at run start; finishRun attributes the run to these */
  version?: number;
  graphHash?: string;
  /** run-level artifact store: dotted name ("pick-item.item") → value + provenance; persisted so it survives the settle boundary */
  artifacts?: Record<string, Artifact>;
  /** per-node visit counts (which visit of a node produced an artifact) */
  visits?: Record<string, number>;
}

/** Render a node's declared inputs (current values + provenance) for an LLM message. Capped per artifact. */
const ARTIFACT_CAP = 2000; // characters of JSON per injected artifact
export function renderInputs(node: NodeDef, state: RunState): string | null {
  const names = [...(node.inputs ?? []), ...(node.inputsOptional ?? [])];
  if (!names.length) return null;
  const lines: string[] = [];
  for (const name of names) {
    const a = state.artifacts?.[name];
    if (!a) {
      lines.push(`- ${name}: (not present${(node.inputsOptional ?? []).includes(name) ? " — optional" : ""})`);
      continue;
    }
    const json = JSON.stringify(a.value) ?? "null";
    const shown = json.length > ARTIFACT_CAP ? json.slice(0, ARTIFACT_CAP) + `…(truncated, ${json.length} chars)` : json;
    lines.push(`- ${name} = ${shown} (produced at step ${a.step}, visit ${a.visit})`);
  }
  return lines.join("\n");
}

export const startRun = (graph: GraphFile, date = new Date().toISOString()): RunState => ({
  node: graph.start,
  startedAt: date,
  steps: 0,
  lastLabel: null,
});

export const nodeOf = (graph: GraphFile, name: string | null): NodeDef | null =>
  name ? (graph.nodes.find((n) => n.name === name) ?? null) : null;

/** `null` when the label is declared, else the error message. */
export const checkOutput = (node: NodeDef, output: string): string | null =>
  node.outputs.includes(output) ? null : `node ${node.name} cannot exit with "${output}" (declared: ${node.outputs.join(", ")})`;

export type AdvanceResult =
  | { ok: true; state: RunState; done: boolean; note: string }
  | { ok: false; error: string };

/** Take `label` from the current node; returns the new state, or run completion for a sink output. */
export function advance(graph: GraphFile, state: RunState, label: string, date = new Date().toISOString()): AdvanceResult {
  const cur = nodeOf(graph, state.node);
  if (!cur) return { ok: false, error: "no current node — the run is not active" };
  const bad = checkOutput(cur, label);
  if (bad) return { ok: false, error: bad };
  const edge = graph.edges.find((e) => e.from === cur.name && e.label === label);
  if (!edge)
    return {
      ok: true,
      done: true,
      note: `${cur.name} exited with "${label}"; no outgoing edge — graph complete`,
      state: { ...state, node: null, steps: state.steps + 1, lastLabel: label },
    };
  const next = nodeOf(graph, edge.to);
  if (!next) return { ok: false, error: `edge ${cur.name} → ${edge.to} targets an unknown node` };
  return {
    ok: true,
    done: false,
    note: `${cur.name} —${label}→ ${next.name}`,
    state: { ...state, node: next.name, steps: state.steps + 1, lastLabel: label },
  };
}

export type NodeAction =
  | { kind: "llm"; node: NodeDef; message: string }
  | { kind: "approval"; node: NodeDef; prompt: string }
  | { kind: "user"; node: NodeDef; prompt: string }
  | { kind: "code"; node: NodeDef; file: string };

/** What the adapter must do for the current node. */
export function planNode(graph: GraphFile, state: RunState): { ok: true; action: NodeAction } | { ok: false; error: string } {
  const node = nodeOf(graph, state.node);
  if (!node) return { ok: false, error: "no current node — the run is not active" };
  switch (node.type) {
    case "llm": {
      const outs = node.outputs.map((o) => `"${o}"`).join(" | ");
      const inputs = renderInputs(node, state);
      return {
        ok: true,
        action: {
          kind: "llm",
          node,
          message:
            `You are executing node "${node.name}" of graph "${graph.name}". Do the work this node describes, ` +
            `then call the node_done tool exactly once with output = one of ${outs} and a one-line summary.` +
            (node.prompt ? `\nNode instructions: ${node.prompt}` : "") +
            (inputs ? `\nNode inputs (artifacts from earlier nodes, with when they were produced):\n${inputs}` : "") +
            (node.produces?.length ? `\nThis node produces artifact${node.produces.length === 1 ? "" : "s"} ${node.produces.map((p) => `"${node.name}.${p}"`).join(", ")} — set them via node_done's artifacts parameter.` : "") +
            `\nReserved escapes, always available: exit with output "ask" to ask the user a question (put the question in summary); exit with output "choose" to give the user a pick-one dialog (put the question in summary and the options in options).`,
        },
      };
    }
    case "approval":
      return { ok: true, action: { kind: "approval", node, prompt: `Graph "${graph.name}", node "${node.name}": approve?` } };
    case "user":
      return { ok: true, action: { kind: "user", node, prompt: `Graph "${graph.name}", node "${node.name}" — your answer:` } };
    case "code":
      if (!node.file) return { ok: false, error: `code node ${node.name} has no file` };
      return { ok: true, action: { kind: "code", node, file: node.file } };
  }
}
