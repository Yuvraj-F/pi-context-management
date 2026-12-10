/** Builds the capability reference the agent reads (tool `graph_reference`) from the sources of truth:
 * the node-type union and NodeDef fields in types.ts (declared below as tables, doc-tested against the
 * interface), the scan rules in scan.ts, and the artifact caps in artifacts.ts. Prose sections (methods,
 * procedure) are literals kept next to this builder. A doc test (test/reference.test.ts) fails if a
 * NodeDef field, node type, cap or scan rule is missing from the generated text — the reference cannot
 * silently go stale. */
import { ARTIFACT_CAP, MAX_ARTIFACT_BYTES } from "./artifacts.ts";
import { SCAN_RULE_LABELS } from "./scan.ts";
import type { NodeType } from "./types.ts";

/** Per-node-type description; the `Fields:` clause is generated from perTypeFields. */
export const NODE_TYPE_INFO: Record<NodeType, string> = {
  llm: "you do the work in the live session with your normal tools (bash, write, ...), then call node_done(output, summary, artifacts?)",
  code: 'a JS file in nodes/ (field `file`) exporting `run({ project, graph, state, inputs, userAnswer, node })` returning { output, note?, artifacts?, options? }. CODE NODES ARE PURE COMPUTATION: they compute from `inputs`/`state` and return a label and artifacts. File/command/network access is enforced by a LINT (the scan rules listed below), not a sandbox: violating the rules is a load/edit error, but the lint is not a security boundary',
  approval: "the user picks one of the node's outputs in a dialog (labels = outputs; shows the node's declared inputs)",
  user: "the user types free text; it becomes this node's `response` artifact and reaches the next llm node automatically",
};

/** Fields only meaningful on one node type. */
export const PER_TYPE_FIELDS: Partial<Record<NodeType, Array<[string, string]>>> = {
  llm: [["prompt", "instructions"]],
  code: [["file", "JS file path relative to nodes/"]],
};

/** Fields every node type accepts (declared on NodeDef in types.ts). */
export const COMMON_NODE_FIELDS: Array<[string, string]> = [
  ["outputs", "required — the edge labels this node may leave by"],
  ["inputs", "required artifacts consumed (dotted names), must be produced on every path from start"],
  ["inputsOptional", "artifacts consumed when present; resolve to null"],
  ["produces", "bare artifact names this node writes (its own namespace is implied)"],
  ["context", "context policy — REJECTED unless left at the defaults until Phase B"],
  ["model", "stored but NOT applied"],
];

/** Scan rules code-node files must satisfy (labels come straight from src/scan.ts). */
const scanRulesClause = () => SCAN_RULE_LABELS.join("; ");

export function nodeTypesSection(): string {
  const lines = ["- Node types:"];
  for (const [type, blurb] of Object.entries(NODE_TYPE_INFO) as Array<[NodeType, string]>) {
    const fields = [...(PER_TYPE_FIELDS[type] ?? []), ...COMMON_NODE_FIELDS]
      .map(([f, d]) => `\`${f}\` (${d})`)
      .join(", ");
    lines.push(`  - ${type}: ${blurb}. Fields: ${fields}.`);
  }
  lines.push(`  - Code-node scan rules: ${scanRulesClause()}.`);
  return lines.join("\n");
}

const unimplementedClause = () =>
  `Fields the harness does NOT implement: \`model\` is stored but not applied; \`context\` other than the default is rejected. Any OTHER extra field you add is kept in graph.json but ignored by the harness; only that node's own code can read it, as \`node\`. Code nodes: run() executes in a worker thread and is terminated if it exceeds the node's \`timeoutMs\` (default 10000 ms; raise it only for genuinely slow work). This bounds hangs — it is NOT a sandbox and cannot undo work already done.`;

const capsClause = () =>
  `Each artifact carries step/visit, so you can tell a fresh one from a stale one. Max ${MAX_ARTIFACT_BYTES} bytes (${MAX_ARTIFACT_BYTES / 1024} KB) each; injected values are truncated at ${ARTIFACT_CAP} characters.`;

const SECTION_1_AND_2 = `# How you can improve how you work

Read this before proposing an improvement. Do not guess what a node can do or which fields exist: this is the full list.

## 1. Find the failure first
- Records: \`.pi/graph/records/events.jsonl\` has EVERY run, including stopped, paused and abandoned ones: run-start, node-enter/exit, node-ask, run-paused, run-end (how: complete|stopped|abandoned|error) and "intervention" events (the user's messages during a node, tool errors, aborts) — the user's interjections and tool errors are where failures show. A run's completion is one run-end event and the full run record rides on it as \`record\`: per-node trace with llm nodes carrying a \`session\` reference (file + entry ids) into the full session, plus which earlier edits the run covered (\`coveredEdits\`). \`edits.jsonl\` has approved graph edits, their predictions and the nodes/edges each edit touched (\`coverage\`).
- Name the failure concretely (what happened, at which node, what the user had to do) before choosing a method.

## 2. Choose the method (each has limits)
| Method | Use it for | What it can NOT do |
|---|---|---|
| Graph edit (graph_edit_propose / graph_edit_submit) | Structure: add/remove/reorder nodes, change a node's prompt, route by labels, require user approval at a point, pass data between nodes | Change tools, the harness, or what code nodes may do (see section 3). Needs the user's approval. Prompts are still only text the model may ignore |
| AGENTS.md (project root; you may edit it) | Standing conventions and rules for this project; loaded into your prompt every run | Enforce anything: it is guidance. Writes outside the project (e.g. the global ~/.pi/agent/AGENTS.md) are blocked by the sandbox |
| README.md (project root; you may edit it) | What the project is and how to use/test it; the root README is injected into your prompt | Same: documentation, not enforcement |
| Memory (memory_add / memory_fact / memory_task) | Durable facts, decisions, pitfalls (symptom → cause → fix) that later sessions should know; an index is injected into the prompt | Enforce anything; memory only informs. Record only what you verified |
| Project scripts/tests (e.g. tests/smoke.sh) | Repeatable checks | Run by themselves: a script helps only if something (a node's instructions, you) actually runs it, with its own timeout |
| Harness / extension changes (tool timeouts, new node types, guards) | Anything the above cannot do | You cannot make these. Describe the need and ask the user |

Rules of thumb: a rule that must always hold needs structure (a node, an approval, a script that is run), not just a sentence. Knowledge and conventions belong in memory / AGENTS.md / README, not in a node prompt. If the right fix is a harness change, say so instead of faking it with a graph edit.`;

const SECTION_3_PROSE = `## 3. The graph format (.pi/graph/nodes/graph.json)
The live graph layer is write-protected; you edit a staged copy (graph_edit_propose creates .pi/graph/staging/, change files there with normal tools, then graph_edit_submit). Edits are refused while a run is in progress.
- graph.json: { name, start, nodes[], edges[] }. Edge = { from, to, label }. A node leaves by choosing one of its declared \`outputs\` labels; the edge with that label is followed. A label with no edge ends the run.`;

const RESERVED_EXITS = `- Reserved exits valid from ANY node without drawn edges: "ask" (free-text question to the user; put the question in summary/note) and "choose" (pick-one dialog; options in \`options\`). The answer returns to the same node.`;

const ARTIFACTS_PROSE = `- Artifacts (data between nodes): a node writes under its own namespace ("plan.items"). \`produces\` lists bare names; llm and user nodes also produce \`response\` (your last answer text / what the user typed). \`inputs\` are required and must be produced on EVERY path from start (validator checks); \`inputsOptional\` may be absent. node_done refuses an exit whose next node needs an input that is still missing.`;

const VALIDATION_AND_APPROVAL = `- Validation (errors block the edit): known node types, valid start and edges, every node reachable, every cycle must pass through an approval or user node (no unattended loops), edge labels declared by the source node, code files exist inside nodes/ and pass the scan, artifact declarations consistent.
- Approval: the user sees the list of changed files and node/edge changes in a Yes/No dialog, NOT file contents. Describe exactly what changed and why in \`change\` and \`rationale\`. Each approved edit is a new graph version; runs record the version they ran on.
- Predictions: give a falsifiable \`prediction\` (what will measurably differ in later runs) and, where you can, structured \`predictions\` (metric, direction, size, window). Nothing evaluates them automatically yet: the user compares later runs by reading the records.`;

const SECTION_4 = `## 4. Procedure
1. Read the records and the session around the failure; state the failure in one or two sentences.
2. Pick the method(s) from section 2. More than one is fine (e.g. a memory pitfall AND a graph edit).
3. Check your idea against section 3: can the node type you plan to use really do it?
4. Make the change; for graph edits propose with a prediction, wait for approval, and say what you could not do and why.
5. Do not claim behaviour you have not verified (e.g. do not record "the node is time-bounded" if nothing bounds it).
`;

export function buildGraphReference(): string {
  const body = [
    SECTION_1_AND_2,
    "",
    SECTION_3_PROSE,
    nodeTypesSection(),
    RESERVED_EXITS,
    ARTIFACTS_PROSE,
    `  ${capsClause()}`,
    `  ${unimplementedClause()}`,
    VALIDATION_AND_APPROVAL,
    "",
    SECTION_4,
  ].join("\n");
  return body;
}

export const GRAPH_REFERENCE = buildGraphReference();
