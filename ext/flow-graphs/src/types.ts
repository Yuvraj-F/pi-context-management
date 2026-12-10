/** Core types. JSON graph format for the MVP (YAML deferred; format is not a keep-forever interface). */

export type NodeType = "llm" | "code" | "approval" | "user";

export interface NodeDef {
  name: string;
  type: NodeType;
  /** code nodes: file name relative to the graph dir (.pi/graph/nodes/) */
  file?: string;
  /** edge labels this node may leave by; every outgoing edge label must be declared here */
  outputs: string[];
  /** llm nodes: standing instructions injected with the node message (what this node's work is) */
  prompt?: string;
  /** artifacts this node CONSUMES: dotted names ("plan.items"). Must be produced upstream on every path. */
  inputs?: string[];
  /** artifacts consumed when present; resolved to null at runtime. Warning if actually always produced. */
  inputsOptional?: string[];
  /** artifact names this node produces (its own namespace is implied, e.g. produces: ["item"] → "pick-item.item") */
  produces?: string[];
  /** context policy — Phase B; recorded in the schema but any non-default value is a validation ERROR until then */
  context?: NodeContext;
  /** per-node model override (deferred feature, kept in the schema from day one) */
  model?: string;
  /** code nodes: ms before the worker running this node's run() is terminated (default 10000) */
  timeoutMs?: number;
}

/** Per-node context policy (Phase B — not yet enforced, so non-default values are rejected at validation). */
export interface NodeContext {
  thread?: "shared" | "own" | "fresh";
  system?: "pi" | "custom";
  tools?: string[];
}

/** One artifact value plus its provenance: which step produced it and which visit of the producing node,
 * so consumers can tell "the review from this cycle" from "the review from two cycles ago". */
export interface Artifact {
  value: unknown;
  step: number;
  visit: number;
}

export interface Edge {
  from: string;
  to: string;
  /** which of from.outputs this edge is; the approval-style exit a node chose */
  label: string;
}

export interface GraphFile {
  name: string;
  start: string;
  nodes: NodeDef[];
  edges: Edge[];
}

/** One validator finding. Errors block loading/running; warnings do not. */
export interface Issue {
  validator: string;
  severity: "error" | "warning";
  message: string;
}

export type GraphValidator = (graph: GraphFile, ctx: ValidationCtx) => Issue[];
export type EditValidator = (record: EditRecord, ctx: ValidationCtx) => Issue[];

export interface ValidationCtx {
  /** absolute path of the editable layer (.pi/graph/nodes/) */
  dir: string;
}

/** A measurable quantity a prediction names. Ids let later proposals reuse metrics. */
export interface Prediction {
  /** metric id (existing or introduced by this edit); collectors read run traces */
  metric: string;
  direction: "up" | "down";
  /** expected size/threshold, free text for now (e.g. ">20% fewer rework exits") */
  size: string;
  /** closing rule: N covering runs, e.g. "5 covering runs" or "3 covering runs or 20 runs" */
  window: string;
}

/** Which nodes/edges an edit touches, derived from the live↔staged diff at approval time (editFlow.graphDiff).
 * A run "covers" the edit when it executes a touched node or crosses an added edge. */
export interface CoverageOps {
  addedNodes: string[];
  removedNodes: string[];
  changedNodes: string[];
  addedEdges: Array<{ from: string; label: string; to: string }>;
  removedEdges: Array<{ from: string; label: string; to: string }>;
}

/** An agent-proposed graph edit, as data (keep-forever interface). */
export interface EditRecord {
  id: string;
  date: string;
  /** monotonic graph version this edit creates (== its approval number) */
  version: number;
  /** stable id grouping repeated attempts at the same defect */
  rootCauseId: string;
  /** the node (or graph defect) the edit responds to */
  rootCause: string;
  change: string;
  rationale: string;
  /** free-text before/after claim, shown in the approval dialog for the human */
  prediction: string;
  /** structured, mechanically judgeable predictions (the SIM measurement design) */
  predictions: Prediction[];
  /** touched nodes/edges at approval time (applyStaged derives it from graphDiff); absent on seed installs */
  coverage?: CoverageOps;
}

/** One completed run, facts only — no judgment (the SIM measurement design). Rides on the run's `run-end`
 * event as the `record` payload (no separate runs.jsonl; readers derive records from events). */
export interface RunRecord {
  id: string;
  date: string;
  /** graph version the run executed */
  version: number;
  /** hash of graph.json at run start (the loader's own hash, pins the exact graph) */
  graphHash: string;
  /** entry node (graph.start normally; run-from-node later) */
  entry: string;
  /** true when pi reloaded mid-run and the trace was rebuilt from the current node */
  partial?: boolean;
  exit: { node: string; label: string } | null;
  steps: number;
  /** nodes in execution order (names) */
  nodesExecuted: string[];
  /** edges crossed, in order */
  edgesCrossed: Array<{ from: string; label: string; to: string }>;
  /** user messages sent while a node was working (intervention events, counted at run end);
   * absent on records written before this field existed (collectors treat it as 0) */
  steers?: number;
  /** ask/choose consultations (node-ask events, counted at run end); same caveat as steers */
  asks?: number;
  /** git commit hash at run start and end (repo state the run worked in) */
  gitStart?: string;
  gitEnd?: string;
  /** per-node trace detail, sufficient for later collector backfill */
  trace: NodeTrace[];
  /** which earlier edits this run covered (executed a touched node / crossed an added edge), computed at run end */
  coveredEdits?: Array<{ editId: string; nodes: string[]; edges: string[] }>;
}

/** Per-node execution detail. LLM nodes reference the pi session (no prompt duplication); code nodes keep before/after. */
export interface NodeTrace {
  node: string;
  type: NodeType;
  enteredAt: string;
  exitedAt?: string;
  /** the label the node left by */
  output?: string;
  /** llm: the session entries the node spanned — file, exclusive start id, last id, count, and a content hash */
  session?: { file: string; fromId: string | null; toId: string | null; entries: number; hash: string };
  /** llm: the injected instruction (small; the full context lives in the session file) */
  message?: string;
  /** llm: the node_done summary */
  summary?: string;
  /** code: compact before/after state (what run() saw and returned) */
  code?: { input?: unknown; result?: unknown };
  /** approval/user: the label the human chose */
  human?: { prompt: string; chosen: string };
  /** artifacts snapshot: what the node saw on entry and what it produced (backfill data) */
  artifactsIn?: Record<string, Artifact>;
  artifactsOut?: Record<string, Artifact>;
}

/** One edit's evaluation when its window closes — the SIM attempt (deferred phase; schema from day one). */
export interface EvaluationRecord {
  id: string;
  date: string;
  editId: string;
  /** how the window closed: covering-run count reached, inconclusive cap, or user close/extend */
  closedBy: "window" | "inconclusive" | "user";
  /** covering runs compared (version N) vs these baseline runs (version N-1) */
  runIds: string[];
  baselineRunIds: string[];
  /** verdict per structured prediction */
  verdicts: Array<{ metric: string; verdict: "held" | "failed" | "inconclusive"; note?: string }>;
}
