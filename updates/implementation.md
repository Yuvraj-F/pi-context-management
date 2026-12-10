# Implementation map (ext/flow-graphs/)

Layout (2026-12-10): `index.ts` is a ~105-line wiring-only entrypoint; the code is split into
`src/core/` (pure framework — no ExtensionAPI imports, tested with fakes) and `src/adapter/`
(the pi-facing layer: run-state I/O, the loop, settle boundary, guard, commands, tools).
Project state lives under one root: `.pi/graph/` with `nodes/` (editable layer), `staging/`
(unguarded proposal copy), `records/` (engine-only). Full architecture and known debts:
`ext/flow-graphs/ARCHITECTURE.md`; module map: `ext/flow-graphs/src/README.md`.

| File | What it does |
|---|---|
| `src/core/types.ts` | GraphFile/NodeDef/Edge, Issue, EditRecord (version, rootCauseId, structured `predictions[]`), RunRecord + NodeTrace, EvaluationRecord (schema only, deferred phase) |
| `src/core/loader.ts` | The gate: every load parses + validates + hash-checks vs `records/approved-hashes.json`; refuses mismatches. `approve()` bumps a monotonic version counter |
| `src/core/validators/` (+ `validators.ts` runner) | One file per validator + registry lists in `validators/index.ts` (identity test fails if a file is unregistered). structural, reachability, loop-through-approval, outputs-match-edges, node-files-exist + edit validators incl. per-metric edit-prediction checks |
| `src/core/scan.ts` | Static scan of node code: any module reference unless allowlisted (empty), computed specifiers, eval, Function, globalThis, process, `.constructor(...)` |
| `src/core/engine.ts` | Pure walk: startRun/advance/planNode. LLM nodes pause the run (message + node_done tool); sink outputs complete legally. `NodeDef.prompt` injected as "Node instructions" + standing "exit question if unclear" escape |
| `src/core/records.ts` | Completed runs derived from `run-end` events in `events.jsonl` (append-only, written as the run goes), edits.jsonl, version.json, approve() → versioned approved-hashes |
| `src/core/editFlow.ts` | stage → validate → user-approves → apply. `graphDiff()` derives coverage ops from the live↔staged diff (node add/remove/change incl. node-file hash; edge key includes `to` so retargets are visible) |
| `src/core/init.ts` + `seed.ts` | `/graph init`: installs the seed graph (flow's plan→implement loop; stub code nodes) + records the first approval; refuses overwrite |
| `src/core/artifacts.ts` + `capture.ts` | Node data (recordArtifacts/resolveInputs, size cap) and session capture — tested, NOT yet wired into the adapter |
| `src/core/collectors.ts` + `coverage.ts` | Pure per-run metric collectors (collectAll/metricsKnown) and coverage ops on edit records |
| `src/adapter/guard.ts` | Effects-based guard: write/edit blocked on `nodes/`; bash snapshots `nodes/` only (`records/` exempt so the guard never reverts live run appends) — regex-on-bash rejected per comfyagent's lesson |
| `src/adapter/runtime.ts` | run-state.json I/O, open-run accumulators, event helpers, finishRun record building (steers/asks stamping) |
| `src/adapter/drive.ts` | The engine loop per node kind: llm (planNode + pause), code (approved bytes → worker_threads worker, timeout), user (reserved `ask`/`choose` escapes) |
| `src/adapter/settle.ts` | Settle-boundary advance + followUp queue (arrives next turn) |
| `src/adapter/commands/` + `commands.ts` | `/graph init|run|stop|resume|status` — registry pattern (one file per command) |
| `src/adapter/tools/` | `graph_edit_propose`/`graph_edit_submit` (approval dialog shows file changes + graph ops + SIM fields + per-metric predictions), `node_done`, `graph_reference` |
| `index.ts` | Wiring only: registers the above with pi (~105 lines) |
| `test/` | 91 unit tests (fakes) + e2e-rpc.mjs (real pi over RPC, plays the user, EDIT=1 improvement-cycle mode, POST=1 hash-gate probe) |

## Deviations / refinements vs the earlier spec

1. **Duplicate-edge validator added** — `(from, label)` must be unique: `advance` picks the first
   match, so a duplicate is always dead code and approving it would approve a change that never
   happens. DFA normalization (transition map) deferred as optimization-only.
2. **`node-files-exist` and the loader hash-check are the only ctx-dependent checks**; everything
   else is pure graph math.
3. **Node-specific semantics live in nodes, not validators** (your two-layer split, adopted):
   a node's input sanitization failures are runtime outcomes routed via output labels, not
   static validation. No project-level validator registry — validators stay harness-owned.
4. **The seed graph is bootstrap content, not the default**: activation design (recorded, not
   built) is dirs + awareness injection; the seed stays as the test fixture and `--seed`-style
   optional install.
5. **Run-from-node primitive** (startRunFrom + drive) designed as the single mechanism behind
   both user entry control (`/introspect`) and temporal enforcement from the settle hook —
   not implemented yet.
