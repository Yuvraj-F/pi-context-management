# flow-graphs/src — module map

Two layers, mirrored by the two directories. The rule: **`core/` never imports
`ExtensionAPI` and owns no I/O** (everything is tested with fakes); **`adapter/` is the
pi-facing layer** (hooks, tools, commands, session access). The big picture lives in
[ARCHITECTURE.md](../ARCHITECTURE.md) and [the extension README](../README.md).

## `core/` — pure framework

| File | What it does |
|---|---|
| `collectors.ts` | Pure per-run metric collectors (executed only when a metric is needed; no stored observations), `collectAll`/`metricsKnown` |
| `types.ts` | The contracts: `GraphFile`/`NodeDef` (incl. `prompt`, `inputs`, `inputsOptional`, `produces`, `context`), `Artifact`, `EditRecord` (+ `Prediction`), `RunRecord`, `NodeTrace`, `EvaluationRecord` (schema only), `Issue` |
| `loader.ts` | Parse `graph.json`, run the graph validators + node-code scan, enforce the hash gate over every file in `nodes/`; `readApprovedNode` (read once, check against the approved hash) → `importApprovedNode` (data: URL import, used by tests) or `runCodeNode` |
| `code-worker.ts` | Run a code node's approved bytes in a fresh `worker_threads` Worker per `run()` call; `terminate()` after `timeoutMs` (default 10s) — a hang guard, not a sandbox |
| `engine.ts` | Pure walk: `startRun`, `advance` (declared labels only; a declared output with no edge ends the run), `planNode` (llm message incl. node prompt, rendered inputs and the reserved-escape line) |
| `artifacts.ts` | Node data: namespaced `recordArtifacts` with step/visit provenance and a size cap, `resolveInputs`, `missingRequiredFor` (checks only the edge taken), `renderInputs`; llm/user nodes implicitly produce `response`. Not yet used by the adapter |
| `capture.ts` | From pi session entries: `lastAssistantText` (skips tool-call-only messages), `entriesSince`, `sessionRef` (file, from/to ids, count, content hash). Not yet used by the adapter |
| `validators.ts` | Validation runner: imports the lists from `validators/index.ts` and runs them with crash protection. Never changes when validators are added |
| `validators/` | One file per validator; [adding a validator](validators/README.md) |
| `scan.ts` | Node-code scan (a LINT, not a sandbox): module references only for `ALLOWED_MODULES` (empty), no computed specifiers, no `eval` (direct or indirect), no `Function`, no `globalThis`, no `process`, no `.constructor(...)` calls |
| `records.ts` | completed runs derived from `run-end` events (`readRunRecords`), `edits.jsonl`, `version.json` (monotonic), `approve()` (bumps the version, stores approval hashes) |
| `editFlow.ts` | Stage → validate → apply: `stageCopy`, `validateStaged`, `stagingHashes`, `applyStaged` (verifies staging, rename-swap, version-stamps the edit), `graphDiff` (coverage ops), `stagedChanges` |
| `init.ts` | `/graph init`: installs the seed graph and records the first approval; refuses to overwrite |
| `seed.ts` | Flow's plan→approval→implement loop as the first graph (also the test fixture) and its stub node files |
| `events.ts` | Append-only run events under `.pi/graph/records/` (`run-start`, `node-exit`, `run-end`, …), also written for unfinished/aborted runs |
| `coverage.ts` | Coverage ops on edit records: `runCoverage`, `coveredEditsForRun`, `coveredEditsFromEvents` |
| `jsonl.ts` | Append/read JSONL; tolerates a torn last line |
| `reference.ts` / `reference-gen.ts` | The `graph_reference` capability reference; generated from `types.ts` + `scan.ts` labels, so it cannot go stale (doc-tests pin it) |

## `adapter/` — the pi-facing layer

| File | What it does |
|---|---|
| `runtime.ts` | Run-state I/O under `.pi/graph/` (`run-state.json`), open-run accumulators, event helpers, `finishRun` record building incl. steers/asks stamping |
| `drive.ts` | The engine loop: per node kind — llm (planNode + pause), code (`readApprovedNode` → worker), user (reserved `ask`/`choose` escapes) |
| `settle.ts` | Settle boundary: end-of-run advance + followUp queue (arrives next turn), the `ask`/`choose` escapes |
| `guard.ts` | Effects-based guard: direct write/edit into `.pi/graph/nodes` blocked; bash calls snapshot `nodes/` (the editable layer) — `records/` is extension-owned and exempt so the guard never reverts live run appends |
| `commands.ts` + `commands/` | `/graph init|run|stop|resume|status` — one file per command + a validators-style registry (`index.ts`) and runner (`commands.ts`) |
| `tools/` | `graph-edit.ts` (propose/submit tools), `node-done.ts` (the node-exit tool), `reference.ts` (the capability reference tool) |
