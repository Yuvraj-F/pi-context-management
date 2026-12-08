# Implementation map (ext/flow-graphs/)

Layout follows the agreed layering: `src/*.ts` pure modules (no ExtensionAPI imports, tested
with fakes); `index.ts` is the only pi-facing adapter. Project state lives under one root:
`.pi/graph/` with `nodes/` (editable layer), `staging/` (unguarded proposal copy), `records/`
(engine-only).

| File | What it does |
|---|---|
| `src/types.ts` | GraphFile/NodeDef/Edge, Issue, EditRecord (version, rootCauseId, structured `predictions[]`), RunRecord + NodeTrace, EvaluationRecord (schema only, deferred phase) |
| `src/loader.ts` | The gate: every load parses + validates + hash-checks vs `records/approved-hashes.json`; refuses mismatches. `approve()` bumps a monotonic version counter |
| `src/validators/` | One file per validator + registry lists in `index.ts` (identity test fails if a file is unregistered). structural, reachability, loop-through-approval, outputs-match-edges, node-files-exist + two edit validators |
| `src/scan.ts` | Static scan of node code: fs/net/child_process imports, require/dynamic-import, eval, new Function, globalThis, process access |
| `src/guard.ts` | Effects-based guard: write/edit blocked by path; bash calls snapshot `nodes/`+`records/` and any change is restored + reported in the tool result (regex-on-bash rejected, per comfyagent's lesson) |
| `src/engine.ts` | Pure walk: startRun/advance/planNode. LLM nodes pause the run (message + node_done tool); sink outputs complete legally. `NodeDef.prompt` injected as "Node instructions" + standing "exit question if unclear" escape |
| `src/records.ts` | runs.jsonl (RunRecord append/read), edits.jsonl, version.json, approve() → versioned approved-hashes |
| `src/editFlow.ts` | stage → validate → user-approves → apply. `graphDiff()` derives coverage ops from the live↔staged diff (node add/remove/change incl. node-file hash; edge key includes `to` so retargets are visible) |
| `src/init.ts` | `/graph init`: installs the seed graph + stub code nodes, records the first approval (this path didn't exist before — nothing could ever run a first graph) |
| `src/seed.ts` | flow's plan→implement loop as the first graph; code nodes are named-`run()` stubs the agent is expected to replace via edit proposals |
| `index.ts` | Adapter: guard hooks, graph_edit_propose/submit tools (approval dialog shows file changes + graph ops + SIM fields + per-metric predictions), `/graph init|run|stop`, node_done, settle-boundary advance, run-record accumulation |
| `test/` | 30 unit tests (fakes) + e2e-rpc.mjs (real pi over RPC, plays the user, EDIT=1 improvement-cycle mode, POST=1 hash-gate probe) |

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
