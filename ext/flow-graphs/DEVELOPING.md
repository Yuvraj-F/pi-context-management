# flow-graphs — developer notes

How to work on this extension. Architecture and known debts: [ARCHITECTURE.md](ARCHITECTURE.md);
module map: [src/README.md](src/README.md).

## Workflow

- Branch off `main` (never merge back without explicit permission). Current working branch: `collectors`.
- Commit as you go; run the tests after every change; keep the file-header why-comments current.
- After changing the extension, **reload pi** — a running session keeps the old code.

## Tests

```
node --test ext/flow-graphs/test/*.test.ts        # 91 tests, must stay green
node ext/flow-graphs/test/e2e-rpc.mjs "<goal>"    # manual, NOT in --test: real pi over RPC, plays the user
```

- Unit tests drive `core/` with fakes — no pi. `adapter/` is covered by `adapter.test.ts` + e2e.
- Test scratch dirs go under `ext/flow-graphs/test/.tmp/` (gitignored) — never write scratch into `ext/` itself.
- e2e flags: `GRAPH_MODEL` (default strata/inkling-2-mini-sq-10), `POST=1` hash-gate probe, `EDIT=1` full
  improvement cycle. The extension is loaded with `pi -e ext/flow-graphs/index.ts` — no installs, no symlinks
  (sibling-import pitfall).

## Checks before pushing

1. `node --test` green (above).
2. `pi -ne -e ext/flow-graphs/index.ts --list-models` — loads the extension cleanly. Catches duplicate
   `NodeDef` registration (a duplicate name is a ParseError). **Not automated yet** — see ARCHITECTURE.md #7.
3. `bash scripts/build-updates.sh` — rebuilds `updates/code-all.ts.txt` (the reviewer package's single-file
   source snapshot). It **fails if a flow-graphs source file is not listed**, so a new module cannot be
   silently left out; add new files to `core_order`/`adapter_order` in that script.
4. No tsc in this repo — type-check claims are unverified; be careful with `as` casts (see ARCHITECTURE.md #11).

## Conventions

- **Registry pattern**: one file per unit (validator/command/tool) + `index.ts` registry + a runner owning
  the shared plumbing. Adding a unit = one file + one registry line; the runner never changes.
- **Result shapes**: `{ ok: false, error } | { ok: true, … }` unions; `Issue` for validation problems; `text()`
  for tool results.
- **Pure vs adapter**: `core/` never imports ExtensionAPI or pi; if it needs pi, the boundary is wrong.
- Every file opens with a header comment explaining what it is and *why*.
- Update in this order when behavior changes: file headers → src/README.md (module map) → README.md →
  updates/ docs (reviewer package) → ARCHITECTURE.md inconsistencies list (supersede, don't delete).

## Lessons already paid for (do not re-learn)

- Effects-based bash guard, not regex-on-bash (comfyagent's lesson: regex left 6 bypasses after 4 rounds).
- Records are extension-owned: the guard snapshots only `nodes/`, never `records/` (live run appends must not
  be reverted by a bash guard).
- Validate on LOAD, not only on edit — the editable layer sits inside the sandbox.
- Node code: scan is a lint, the worker timeout is a hang guard; neither is a security boundary.
- Spawned pi sessions and worker_threads have their own quirks — see the task pitfalls in project memory
  (`.pi/memory/tasks/self-modifying-flow-graphs/`).
