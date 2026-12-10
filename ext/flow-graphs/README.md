# flow-graphs — the workflow as a validated, agent-editable graph

Successor to [flow](../flow/): flow is graph v0 with the topology hardcoded in `src/loop.ts`/`src/stages.ts`. This extension
makes the workflow a data file the agent can propose edits to, with code-validated loading and a human approval gate.

## Layers

| Layer | Where | What |
|---|---|---|
| framework | `src/core/` | Pure modules, no `ExtensionAPI` imports, tested with fakes: `types.ts`, `loader.ts` (parse + validate + hash gate, `importApprovedNode`), `engine.ts` (walk: advance/planNode), `artifacts.ts` + `capture.ts` (node data and session capture — see Artifacts), `validators.ts` + `validators/` (runner + one file per validator), `scan.ts` (node-code scan), `records.ts` (run/edit records, versions, approval hashes), `editFlow.ts` (stage → validate → approve → apply), `init.ts` (`/graph init`), `seed.ts` (flow's loop as the first graph), `collectors.ts`, `coverage.ts`, `events.ts`, `jsonl.ts`, `reference.ts`. Module map: [src/README.md](src/README.md) |
| adapter | `src/adapter/` + `index.ts` | pi-facing layer: `runtime.ts` (run state, events, finishRun), `drive.ts` (the loop), `settle.ts` (settle boundary + `ask`/`choose`), `guard.ts` (effects-based guard), `commands/` (`/graph init\|run\|stop\|resume\|status`), `tools/` (`node_done`, `graph_edit_propose`, `graph_edit_submit`, `graph_reference`); `index.ts` is wiring only. Architecture + known debts: [ARCHITECTURE.md](ARCHITECTURE.md); dev workflow: [DEVELOPING.md](DEVELOPING.md) |
| editable layer | `<project>/.pi/graph/nodes/` | `graph.json` + node code. Agent-writable; pi never auto-loads it |
| records | `<project>/.pi/graph/records/` | engine-only: `events.jsonl` (append-only run events, written as they happen: also stopped/paused/abandoned runs, plus interventions; a completed run's record rides on its `run-end` event — see Run events), `edits.jsonl` (approved edits), `version.json` (monotonic graph version), `approved-hashes.json`, `run-state.json` / `pending-exit.json` |

## Safety model

`.pi/graph/nodes/` is inside the project sandbox, so the agent can write it with any tool. Therefore:

- **Validation runs on LOAD**, not only on edit: structure (unknown types, unknown edge ends, duplicate `(from, label)`
  edges), reachability, every cycle passes a human node (remove all approval/user nodes — any cycle left is an
  unattended loop), declared outputs match edge labels, code-node files exist and stay inside `nodes/`, artifact
  declarations (see Artifacts), and the node-code scan (`src/scan.ts`).
- **Node-code scan (a lint, not a sandbox)**: node code only computes and returns a label. Any module reference — `import`, `export … from`,
  `require`, dynamic `import()`, relative paths included — is an error unless its specifier is in `ALLOWED_MODULES`
  (empty on purpose); a computed specifier is never allowed. Also errors: `eval` (direct or indirect), any `Function`
  reference, `globalThis` access, any `process` reference (covers `getBuiltinModule`, env, exit, …), and `.constructor(...)`
  calls. The scan is deterministic pattern matching, not a security boundary: it makes the obvious bypass paths loud at
  load/edit time, and the reference describes it as a lint. A true boundary (e.g. a `--experimental-permission`
  subprocess) was considered and ruled out.
- **Hash gate**: approval records sha256 of `graph.json` and every file in `nodes/`; any mismatch, extra file or deleted
  file refuses the run until a human re-approves (`/graph` shows the state).
- **Code nodes run only approved bytes**: `readApprovedNode` reads the file once and compares that exact content to the
  approved hash; then `runCodeNode` runs it in a `worker_threads` Worker — no check-then-reread gap, no stale import
  cache. A hung `run()` is terminated after the node's `timeoutMs` (default 10s, per-node configurable) so the run
  pauses with an error instead of freezing pi. NOT a security boundary (same access as the host); the scan is the
  lint. Each call gets a fresh Worker: no module-level state survives between calls, including across "ask" re-runs.
  A consequence: code nodes are plain `.js`/`.mjs` and cannot import sibling files.
- **Edit flow**: the agent stages a copy and edits it with normal tools; the live layer is write-protected (bash
  mutations of `nodes/` are snapshotted and rolled back; `records/` is extension-owned and exempt, so live run appends
  are never reverted — direct write/edit into it is still blocked). Staging hashes are recorded when the approval dialog
  opens and `applyStaged` refuses if staging changed; the swap is copy-to-sibling then rename. Edits are refused while a
  run is active.
- Two validator registries: **graph validators** `(graph, ctx) => Issue[]` (at load, and on the staging copy at submit);
  **edit validators** `(editRecord, ctx) => Issue[]` (at `graph_edit_propose`, before staging, and again at submit):
  rationale, falsifiable prediction, root-cause id, well-formed structured predictions.

## Graph format (JSON for the MVP)

```jsonc
{
  "name": "flow", "start": "plan",
  "nodes": [{ "name": "plan", "type": "llm", "outputs": ["done", "question"], "model": "..." }],
  "edges": [{ "from": "plan", "to": "plan-approval", "label": "done" }]
}
```

Node types: `llm` (injected message into the live pi session), `code` (in-process JS file), `approval` (human confirm),
`user` (free-text answer). A node exits by emitting one of its declared `outputs`; the label selects the edge, and labels
are the only steering mechanism. llm nodes may carry `prompt` (standing instructions injected as "Node instructions").

**Reserved escapes, valid from any node without drawn edges** (handled by the adapter above the graph, so a proposal
cannot remove them): `ask` (free-text question) and `choose` (pick-one dialog; llm nodes pass `options[]` to `node_done`,
code nodes return `options`). The user's answer is re-injected into the same node; code nodes re-run with `userAnswer`.

## Adding a validator

One file in `src/validators/` exporting a function (`(graph, ctx) => Issue[]` or `(editRecord, ctx) => Issue[]`), plus one
import + one entry in the registry list in `src/validators/index.ts` — `graphValidators` for graph checks (run at load
and on the staging copy), `editValidators` for edit checks (run at `graph_edit_propose` and again at submit). `util.ts`
holds shared helpers.
The runner in `src/validators.ts` never changes; a registry-identity test fails if a validator file is added but not
registered.

## Artifacts — node data (Phase A, landed)

Design (decisions in `.pi/memory/tasks/self-modifying-flow-graphs/`): a node has CONTROL (the label), ARTIFACTS (its
natural output other nodes consume) and CONTEXT (what the model sees while it runs). Each node writes named artifacts
under its own namespace (`pick-item.item`); consumers declare `inputs` (must be produced on every path from start) and
`inputsOptional` (resolve to null; a warning if actually always produced); `produces` lists bare names. llm and user
nodes implicitly produce `response` (the agent's last answer / what the user typed). Every artifact carries
`{value, step, visit}` so a consumer can tell this cycle's from a stale one; injected values are capped, stored values
refused above 64 KB.

**Landed:** the schema (`inputs`, `inputsOptional`, `produces`, `context`), the `artifacts` validator (path analysis,
naming, optional-warning; any non-default `context` is an ERROR until Phase B), pure `src/artifacts.ts` and
`src/capture.ts`, and the adapter wiring (`index.ts`, tested against a fake pi in `test/adapter.test.ts`):
- Entering a node bumps its visit count. An llm node also records the session's leaf entry id (`nodeStartLeaf` in
  `run-state.json`); the entries after it are the node's span.
- `node_done` takes an optional `artifacts` object (bare names the node declares, plus `response`). `response` defaults to
  the agent's last assistant text in the span, falling back to the summary. A refused exit (undeclared artifact, or the
  target node of the label taken needs an input still missing) is a normal tool error: the agent corrects it and retries.
  Only the edge actually taken is checked. `ask`/`choose` record nothing.
- Code nodes get `inputs` in `run({...})` and may return `artifacts`; user nodes write `response`; approval dialogs show the
  node's declared inputs. The store persists in `run-state.json`.
- A user node's reply reaches the llm node it leads to automatically ("The user replied (node X): …", from the run's
  `prevNode`), declared input or not; a user dialog shows the most recent llm node's answer, so the question being
  answered is visible. Declaring `<user-node>.response` as an input is still how a node sees an EARLIER reply.
- Node prompts reach the agent at the settle boundary as an appended `graph-node` entry with `continue: true` (also for
  the ask/choose re-entry), not as a queued follow-up: with the thinker's ledger appended at settle, a queued message is
  delivered one turn late and the agent takes a stray turn on the old node first. `/graph run` (idle session) still
  uses `sendUserMessage`. `response` is the last assistant text after the node's last user-side entry, so a memory
  checkpoint exchange is never captured. `/graph init` also writes `records/.gitignore` for `run-state.json` and
  `pending-exit.json`, so the agent's `git add -A` does not commit harness state.
- Trace entries carry `artifactsIn`/`artifactsOut`, and llm entries a `session` reference (file, fromId, toId, entries,
  hash). Without a recorded start leaf (pi reloaded mid-run) no span is guessed.
- The seed is a complete loop: `plan` (produces `items`) → `plan-approval` (shows the items; rejection goes through a
  `plan-feedback` user node back to `plan`) → `pick-item` (code: hands out `plan.items` one per visit, tracking
  `pick-item.index`) → `implement` (llm; sees `pick-item.item`, and optional `feedback.response`) → `verify` (approval; shows
  `implement.response`) → `commit` (llm: runs git itself, since code nodes cannot import modules) → back to `pick-item`;
  `rework` goes through a `feedback` user node into `implement`; no items left → `finish`. Only `pick-item.js` is a node file.

**Phase B** (context policies: thread shared/own/fresh, custom system prompt, tool allowlist, one save/restore mechanism)
is designed, not built.

## Run events and the capability reference

- **Run events** (`src/events.ts`, `records/events.jsonl`): `run-start`, `node-enter`, `node-exit`, `node-ask`, `run-paused`,
  `run-resume`, `run-end` (`how`: complete / stopped / abandoned / error), and `intervention` events logged against the
  current node: the user's typed messages during a run, tool errors (including blocked and aborted calls) and aborts. The
  runs that need improving are the ones that did not finish; they simply have no `run-end` event, so everything about them
  stays visible in the stream. A run found unfinished when the next one starts is marked `abandoned`. `node-exit` events
  carry `to` so the crossed edge is reconstructible. A run's completion is one `run-end` event carrying the full run
  record as its `record` payload (there is no separate runs.jsonl).
- **Coverage as the run goes**: whenever the set of earlier edits a run has exercised changes, a `coverage` event is
  appended (`covered`: the list). Mid-run consumers can read it live, and aborted runs keep their coverage — `src/jsonl.ts`
  (shared JSONL append/read, torn-line tolerant) backs this, and `coveredEditsFromEvents` (`src/coverage.ts`) scores every
  run in the event stream, finished or not.
- **Stop / resume**: `/graph stop` records `stopped` and keeps the position in `records/run-state.stopped.json`;
  `/graph resume` restores it and re-sends the current node's prompt (refuses if the node no longer exists or the graph has
  unapproved changes). The resumed run's record is marked partial (the in-memory trace is gone).
- **`graph_reference`** (`src/reference.ts`, built by `src/reference-gen.ts`): the capability reference the agent reads
  before proposing an improvement — node types and fields, what code nodes cannot do, which fields do not exist
  (`timeout`), the records to learn from, and every improvement method (graph edit, AGENTS.md, README, memory, project
  scripts, harness changes) with its limits. `graph_edit_propose`'s description points at it. It is GENERATED from the
  sources of truth (node-type/field tables doc-tested against `types.ts`, scan rules from `scan.ts`, caps from
  `artifacts.ts`); `test/reference.test.ts` fails if the reference drifts from the schema. Prose sections (methods,
  procedure) are literals in `reference-gen.ts` — update those when records or methods change. Unknown node fields are
  not rejected; they are kept, ignored by the harness, and readable by that node's own code as `node`.

## Status

Built: loader + validators + scan + hash gate, seed graph (flow's loop; also the test fixture), `/graph init|run|stop`,
pure walk engine with sink completion, `node_done` for llm-node exits with a settle-boundary advance, the edit flow
(`graph_edit_propose` / `graph_edit_submit`), reserved `ask`/`choose`, and the measurement now-phase: **run records**
(riding on the run's `run-end` event, derived from events by `readRunRecords`; `partial: true` if pi reloaded mid-run;
attributed to the version the run started on), **graph versions** (`version.json`, bumped at each approval), **edit records** with `rootCauseId` and
structured `predictions` (`{metric, direction, size, window}`), and **coverage ops**: `applyStaged` derives the touched
nodes/edges from the live↔staged diff and stores them on the edit record (`coverage`); each completed run records which
earlier edits it covered (`coveredEdits`, computed by the pure `src/coverage.ts`). **Collectors** (`src/collectors.ts`):
pure per-run metric functions (built-ins: `rework-count`, `nodes-to-finish`) executed only when a metric is needed
(status, edit evaluation, window closing) — no stored observations; `collectAll` re-scores the whole event log on demand.
Unknown prediction metrics (no earlier edit measured the id and no collector produces it) produce a warning at propose
time (`validators/edit-prediction-metrics.ts`), not an error.

Planned: evaluation records (one per edit when its window closes — the SIM attempt), the one-unevaluated-edit gate,
collectors (pure functions over traces), tolerance bands; wiring the trace's session reference (`capture.ts`) into
the adapter. Design + phasing: `.pi/memory/tasks/self-modifying-flow-graphs/` (decisions).

Keep-forever interfaces: node contract, trace schema, edits-as-data (`EditRecord`), evaluator interface. Decisions and
open questions: `.pi/memory/tasks/self-modifying-flow-graphs/`.

## Test

```
node --test ext/flow-graphs/test/*.test.ts
pi -ne -e ext/flow-graphs/index.ts --list-models 2>&1 | grep -i 'failed to load'   # no output = pi can load it
```

`node --test` strips types before parsing, so it can pass code that pi's extension loader rejects (a duplicate import is
a load-time ParseError in pi) — run the load check after changing the extension. Live end-to-end:
`node ext/flow-graphs/test/e2e-rpc.mjs` (real pi over RPC; `EDIT=1` adds an improvement cycle, `POST=1` a hash-gate probe).
