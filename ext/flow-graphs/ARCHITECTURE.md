# flow-graphs — architecture

How the code is organised, the patterns it follows, and the known inconsistencies /
deferred items (audited 2026-12-10, branch `collectors`) so nothing silently gets lost.

## Layers

```
ext/flow-graphs/
  index.ts          pi entrypoint: wiring only (~105 lines) — registers hooks, tools, commands
  src/
    core/           pure framework. No ExtensionAPI import, no pi types; tested with fakes.
                    engine, loader, editFlow, artifacts, capture, records, coverage, events,
                    jsonl, collectors, reference(-gen), scan, code-worker, seed, init,
                    types, validators/ (+ validators.ts runner)
    adapter/        the pi-facing layer. Owns all I/O and session access.
                    runtime (run state, events, finishRun), drive (the loop),
                    settle (settle boundary + ask/choose), guard,
                    commands/ (+ commands.ts registry), tools/
  test/             unit tests (fakes, scratch dirs under test/.tmp/) + e2e-rpc.mjs
  ARCHITECTURE.md   this file
  DEVELOPING.md     how to work on this extension
```

Dependency rule (enforced by convention, easy to check with grep): `adapter/ → core/`
only, never the reverse; `core/` imports nothing from `adapter/` or pi. `index.ts`
touches everything, `adapter/` touches `core/`, `core/` touches only itself.

## Data on disk

```
.pi/graph/
  nodes/            the editable layer: graph.json + node code files. Hash-gated.
  records/          extension-owned, never agent-edited: events.jsonl, edits.jsonl,
                    approved-hashes.json, version.json, staging/
  run-state.json    current in-progress run (adapter-owned)
```

Safety model: the agent may only change the graph through `graph_edit_propose` →
validation → user approval → `applyStaged` (hash gate). Direct writes are blocked by the
guard (`adapter/guard.ts`, effects-based per comfyagent's lesson); node code is scanned
(`core/scan.ts`, a LINT not a sandbox) and run in a fresh worker with a timeout
(`core/code-worker.ts` — hang guard, not a sandbox).

## Patterns (apply these when adding anything)

1. **Registry pattern** — used four times now: validators, commands, tools, and (as
   aspiration) node kinds. One file per unit + `index.ts` registry list + a runner owning
   the shared plumbing (crash protection, try/catch, uniform signatures). Adding a unit =
   one new file + one registry line.
2. **Result shapes** — discriminated unions `{ ok: false, error } | { ok: true, … }` for
   anything that can fail (`loadGraph`, `planNode`, `advance`, `installSeed`,
   `runCodeNode`); `Issue` for validation problems; `text()` for tool results.
3. **Pure vs adapter** — a module either takes no `ExtensionAPI` and is fake-tested
   (`core/`), or it is pi-facing and thin (`adapter/`, `index.ts`). If you need pi in
   `core/`, the boundary is wrong — push the I/O up.
4. **Why-comments** — every file opens with a header saying what it is and why it exists
   (guard: why effects not regex; events: why append-only; settle: the followUp-queue
   pitfall). Keep doing this.
5. **Defensive boundaries** — jsonl tolerates torn lines; `logEvent`/`logCoverage` never
   throw into a run; `finishRun` falls back to a bare event if record building fails.

## Known inconsistencies and forgotten items (audited 2026-12-10)

Supersede entries here as they are fixed — do not delete history silently.

1. **Artifacts/capture built but not wired** (most important). `core/artifacts.ts` and
   `core/capture.ts` work and are tested, but the adapter ignores them: `node_done`
   doesn't refuse exits missing required inputs, node data and session refs aren't
   recorded. The zero-migration window on `records.jsonl` closes after the first live
   cycle — wire Phase A before that.
2. **Evaluation records + window closing + one-edit gate** — was #3 in the agreed order,
   marked time-sensitive, then collectors jumped the queue (agreed 2026-12-10). Still
   owed; it is next.
3. **Run-from-node primitive** (`startRunFrom`) — designed in detail (doubles as
   temporal enforcement from settle), never implemented.
4. **Activation design** (init dirs + awareness injection, seed optional) — recorded,
   not built.
5. **Phase B context policies** — not built; and before building it, the owed throwaway
   extension must live-probe pi hooks.
6. **Open questions never resolved**: JSON vs YAML graph format (JSON won by default,
   silently); how the framework writes harness memory (`.pi/memory/harness/`) — shared
   module vs documented format; tool-list management for nodes.
7. **Load-check not automated** — the duplicate-`NodeDef` ParseError pitfall said
   "guard not yet automated" (`pi -ne -e index.ts --list-models`); still manual. tsc is
   not installed, so type-check claims remain unverified.
8. **`/flow` retirement split** — generic `/flow` retirement plus keeping `/flow plan`
   until graphs run the same shape; still pending.
9. **Guard decision drift** — the decision record says bash snapshots `nodes/` +
   `records/`; code exempts `records/` (right call: never revert live run appends). Also
   "no FLOW_GRAPHS_UNLOCK until edit tools land" — edit tools landed, never revisited.
10. **Naming drift** — decision records say `.pi/graph-nodes/` + `.pi/graph-records/`
    ("name TBD"); code settled on `.pi/graph/nodes` + `.pi/graph/records`.
11. **Code smells, no bugs** (91/91 green through all of these): `ctx: any` widely used
    in adapter code (~21 sites, no shared `GraphCtx` type); `runtime.ts` is drifting back
    toward a grab-bag (finishRun record building wants to be its own pure-ish module);
    `drive.ts` is the last big inline switch — the registry pattern should eventually be
    applied to node kinds; two node-lookup helpers (`validators/util.ts` `node`,
    `engine.ts` `nodeOf`); two addressing conventions (some functions take the project
    root, some take a dir, bridged by `recordsDir_of` in loader); `version`/`graphHash`
    bolted onto `RunState` as optional fields, forcing `as RunState & { version? }`
    casts.
