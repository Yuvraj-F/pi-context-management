# flow-graphs — the workflow as a validated, agent-editable graph

Successor to [flow](../flow/): flow is graph v0 with the topology hardcoded in `src/loop.ts`/`src/stages.ts`. This extension
makes the workflow a data file the agent can propose edits to, with code-validated loading and a human approval gate.

## Layers

| Layer | Where | What |
|---|---|---|
| framework | `src/*.ts` | Pure modules: `types.ts`, `loader.ts` (parse + validate + hash check), `validators.ts` (validation runner, imports the active lists), `validators/` (one file per validator; `index.ts` = the registry lists), `scan.ts` (node import scan), `records.ts` (attempt records + approval hashes), `seed.ts` (flow's loop as the first graph). No `ExtensionAPI` imports — tested with fakes |
| adapter | `index.ts` | pi wiring: `/graph` status (more commands/hooks as slices land) |
| editable layer | `<project>/.pi/graph-nodes/` | `graph.json` + node code. Agent-writable; pi never auto-loads it |
| records | `<project>/.pi/graph-records/` | `records.jsonl` attempt records (SIM fields), `approved-hashes.json`, `edits.jsonl` approved edit proposals |

## Safety model

`.pi/graph-nodes/` is inside the project sandbox, so the agent can write it with any tool. Therefore:

- **Validation runs on LOAD**, not only on edit: structure, reachability, every cycle passes a human node (approval/user —
  no unattended loops), declared outputs match edge labels, code-node files exist, import scan (`require`, dynamic `import`,
  `fs`/`net`/`child_process`, `eval`, `new Function`, `globalThis`, `process`).
- **Hash gate**: at approval time the loader records sha256 of `graph.json` and every node file; a loader run that finds a
  mismatch refuses to run the graph until a human re-approves (`/graph` shows the state).
- Two validator registries: **graph validators** `(graph, ctx) => Issue[]` run on a *copy* after applying an edit;
  **edit validators** run on the edit record (root cause, rationale, falsifiable prediction live there).

## Graph format (JSON for the MVP)

```jsonc
{
  "name": "flow", "start": "plan",
  "nodes": [{ "name": "plan", "type": "llm", "outputs": ["done", "question"], "model": "..." }],
  "edges": [{ "from": "plan", "to": "plan-approval", "label": "done" }]
}
```

Node types: `llm` (injected message into the live pi session), `code` (in-process JS file), `approval` (human confirm),
`user` (free-text answer). LLM/code nodes exit via one of `outputs`; the label selects the edge.

## Adding a validator

One file in `src/validators/` exporting `{ name, run }` (`run(graph | editRecord, ctx) => Issue[]`), plus one import + one
entry in the registry list in `src/validators/index.ts` — `graphValidators` for graph checks, `editValidators` for edit
checks (both run at load; edit validators also run on a proposed edit before approval). `util.ts` holds shared helpers.
The runner in `src/validators.ts` never changes; a registry-identity test fails if a validator file is added but not
registered.

## Status / slices

Built: types, loader + validators + scan + hash gate, seed graph (flow's plan→approval→implement loop, also the test
fixture), records module, `/graph` status, pure walk engine (`src/engine.ts`: advance/planNode, sink completion) + adapter
(`/graph run|stop`, `node_done` tool for LLM-node exits, settle-boundary advance), edit proposal flow (`src/editFlow.ts`
+ `graph_edit_propose`/`graph_edit_submit` tools: stage a copy to `.pi/graph-nodes-staging/` — unguarded, agent-writable —
edit it with normal tools, `graph_edit_submit` validates the copy and asks the user; on approval it swaps in atomically,
records approval hashes and appends the `EditRecord` to `edits.jsonl`). Next: first full improvement cycle
(run→record→propose→validate→approve→measure→record — attempt records not yet written by the engine).

Keep-forever interfaces: node contract, trace schema, edits-as-data (`EditRecord`), evaluator interface. Decisions and
open questions: `.pi/memory/tasks/self-modifying-flow-graphs/`.

## Test

```
node --test ext/flow-graphs/test/*.test.ts
```
