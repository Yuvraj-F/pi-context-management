/** Core types. JSON graph format for the MVP (YAML deferred; format is not a keep-forever interface). */

export type NodeType = "llm" | "code" | "approval" | "user";

export interface NodeDef {
  name: string;
  type: NodeType;
  /** code nodes: file name relative to the graph dir (.pi/graph-nodes/) */
  file?: string;
  /** edge labels this node may leave by; every outgoing edge label must be declared here */
  outputs: string[];
  /** per-node model override (deferred feature, kept in the schema from day one) */
  model?: string;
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
  /** absolute path of the editable layer (.pi/graph-nodes/) */
  dir: string;
}

/** An agent-proposed graph edit, as data (keep-forever interface). */
export interface EditRecord {
  id: string;
  date: string;
  /** the node (or graph defect) the edit responds to */
  rootCause: string;
  change: string;
  rationale: string;
  /** falsifiable before/after claim, judged against the attempt record after the next run */
  prediction: string;
}

/** Attempt record with the SIM paper fields from day one (keep-forever interface). */
export interface AttemptRecord {
  id: string;
  date: string;
  editId: string;
  rootCause: string;
  change: string;
  rationale: string;
  prediction: string;
  observed: string;
  provenance: "agent" | "user";
}
