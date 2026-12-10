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
import { ARTIFACT_CAP, renderInputs } from "./artifacts.ts";

export { renderInputs };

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
  /** llm node: the session's leaf entry id when the node started (entries after it = the node's span); null = session start */
  nodeStartLeaf?: string | null;
  /** the node the run just came from (set by advance; unchanged by the ask/choose self-loop) */
  prevNode?: string | null;
  /** id of this run in events.jsonl (run-start … run-end) */
  runId?: string;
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
      state: { ...state, node: null, steps: state.steps + 1, lastLabel: label, prevNode: cur.name },
    };
  const next = nodeOf(graph, edge.to);
  if (!next) return { ok: false, error: `edge ${cur.name} → ${edge.to} targets an unknown node` };
  return {
    ok: true,
    done: false,
    note: `${cur.name} —${label}→ ${next.name}`,
    state: { ...state, node: next.name, steps: state.steps + 1, lastLabel: label, prevNode: cur.name },
  };
}

/** Text of the `response` artifact of the node the run just came from, if it has one (capped like injected inputs). */
const prevResponse = (graph: GraphFile, state: RunState): { node: NodeDef; text: string } | null => {
  const prev = nodeOf(graph, state.prevNode ?? null);
  const a = prev && state.artifacts?.[`${prev.name}.response`];
  if (!prev || !a) return null;
  const t = typeof a.value === "string" ? a.value : (JSON.stringify(a.value) ?? "");
  return { node: prev, text: t.length > ARTIFACT_CAP ? `${t.slice(0, ARTIFACT_CAP)}…(truncated, ${t.length} chars)` : t };
};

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
      // a user node's reply is delivered to the llm node it leads to, wired or not (declaring it as an input is
      // still the way to see an EARLIER reply)
      const reply = prevResponse(graph, state);
      const fromUser = reply && reply.node.type === "user" ? reply.text : null;
      return {
        ok: true,
        action: {
          kind: "llm",
          node,
          message:
            `You are executing node "${node.name}" of graph "${graph.name}". Do the work this node describes, ` +
            `then call the node_done tool exactly once with output = one of ${outs} and a one-line summary.` +
            (node.prompt ? `\nNode instructions: ${node.prompt}` : "") +
            (fromUser ? `\nThe user replied (node "${state.prevNode}"): ${fromUser}` : "") +
            (inputs ? `\nNode inputs (artifacts from earlier nodes, with when they were produced):\n${inputs}` : "") +
            (node.produces?.length ? `\nThis node produces artifact${node.produces.length === 1 ? "" : "s"} ${node.produces.map((p) => `"${node.name}.${p}"`).join(", ")} — set them via node_done's artifacts parameter.` : "") +
            `\nReserved escapes, always available: exit with output "ask" to ask the user a question (put the question in summary); exit with output "choose" to give the user a pick-one dialog (put the question in summary and the options in options).`,
        },
      };
    }
    case "approval":
      return { ok: true, action: { kind: "approval", node, prompt: `Graph "${graph.name}", node "${node.name}": approve?` } };
    case "user":
    {
      // show what is being answered: the most recent llm node's answer (e.g. its question, or the plan being rejected)
      let asked: { node: string; text: string; step: number } | null = null;
      for (const [key, art] of Object.entries(state.artifacts ?? {})) {
        const n = key.endsWith(".response") ? nodeOf(graph, key.slice(0, -".response".length)) : null;
        if (n?.type !== "llm" || (asked && art.step < asked.step)) continue;
        const t = typeof art.value === "string" ? art.value : (JSON.stringify(art.value) ?? "");
        asked = { node: n.name, step: art.step, text: t.length > ARTIFACT_CAP ? `${t.slice(0, ARTIFACT_CAP)}…(truncated, ${t.length} chars)` : t };
      }
      return { ok: true, action: { kind: "user", node, prompt: `Graph "${graph.name}", node "${node.name}" — your answer:` + (asked ? `\n${asked.node} said: ${asked.text}` : "") } };
    }
    case "code":
      if (!node.file) return { ok: false, error: `code node ${node.name} has no file` };
      return { ok: true, action: { kind: "code", node, file: node.file } };
  }
}
