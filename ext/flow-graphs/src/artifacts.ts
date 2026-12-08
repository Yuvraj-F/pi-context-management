/** Artifacts: the data nodes pass to each other. Pure module (no pi imports, no I/O), tested with fakes.
 *
 * A node writes named artifacts under its OWN namespace ("pick-item.item"); consumers declare which they read
 * (NodeDef.inputs / inputsOptional). Every artifact carries provenance (step + visit of the producing node), so a
 * consumer can tell this cycle's artifact from a stale one. llm and user nodes implicitly produce "response"
 * (their natural output: the agent's last answer, or what the user typed). */
import type { Artifact, GraphFile, NodeDef } from "./types.ts";

/** Minimal slice of RunState this module needs (engine.ts owns the full type). */
export interface ArtifactState {
  node: string | null;
  steps: number;
  artifacts?: Record<string, Artifact>;
  visits?: Record<string, number>;
}

export const ARTIFACT_CAP = 2000; // characters of JSON per artifact injected into an LLM message
export const MAX_ARTIFACT_BYTES = 64 * 1024; // refuse to store more per artifact (write a file and pass the path instead)

/** Artifact names a node produces without declaring them. */
export const implicitProduces = (node: NodeDef): string[] => (node.type === "llm" || node.type === "user" ? ["response"] : []);

/** Every bare artifact name a node may write: declared produces plus implicit ones. */
export const producibleNames = (node: NodeDef): string[] => [...new Set([...(node.produces ?? []), ...implicitProduces(node)])];

/** Fully qualified names ("node.name") a node produces, for the validator's path analysis. */
export const qualifiedProduces = (node: NodeDef): string[] => producibleNames(node).map((p) => `${node.name}.${p}`);

/** Mark entry to a node: bumps its visit count (which visit produced an artifact). Pure. */
export function enterNode<S extends ArtifactState>(state: S): S {
  if (!state.node) return state;
  const visits = { ...(state.visits ?? {}) };
  visits[state.node] = (visits[state.node] ?? 0) + 1;
  return { ...state, visits };
}

export type RecordResult<S> = { ok: true; state: S; written: Record<string, Artifact> } | { ok: false; error: string };

/** Record artifacts a node produced. Names must be bare and producible by the node; each value is size-capped. */
export function recordArtifacts<S extends ArtifactState>(state: S, node: NodeDef, values: Record<string, unknown> | undefined): RecordResult<S> {
  const allowed = new Set(producibleNames(node));
  const written: Record<string, Artifact> = {};
  for (const [name, value] of Object.entries(values ?? {})) {
    if (!allowed.has(name)) return { ok: false, error: `node ${node.name} cannot produce artifact "${name}" (declared: ${[...allowed].join(", ") || "none"})` };
    const json = JSON.stringify(value) ?? "null";
    if (json.length > MAX_ARTIFACT_BYTES) return { ok: false, error: `artifact ${node.name}.${name} is ${json.length} bytes, over the ${MAX_ARTIFACT_BYTES} limit — write it to a file in the project and pass the path instead` };
    written[`${node.name}.${name}`] = { value, step: state.steps, visit: state.visits?.[node.name] ?? 1 };
  }
  return { ok: true, state: { ...state, artifacts: { ...(state.artifacts ?? {}), ...written } }, written };
}

/** The node's declared inputs resolved against the store: Artifact, or null when absent. */
export function resolveInputs(node: NodeDef, state: ArtifactState): Record<string, Artifact | null> {
  const out: Record<string, Artifact | null> = {};
  for (const name of [...(node.inputs ?? []), ...(node.inputsOptional ?? [])]) out[name] = state.artifacts?.[name] ?? null;
  return out;
}

/** Required inputs of the node reached by `label` from `from` that the store (after this node's writes) still lacks.
 * Empty when the label has no edge (run ends) or the target needs nothing missing. */
export function missingRequiredFor(graph: GraphFile, from: string, label: string, state: ArtifactState): string[] {
  const edge = graph.edges.find((e) => e.from === from && e.label === label);
  const target = edge && graph.nodes.find((n) => n.name === edge.to);
  if (!target) return [];
  return (target.inputs ?? []).filter((name) => !state.artifacts?.[name]);
}

/** Render a node's declared inputs (current values + provenance) for an LLM message. Capped per artifact. */
export function renderInputs(node: NodeDef, state: ArtifactState): string | null {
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
