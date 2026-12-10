# memory extension

File-based project memory for pi. The store is plain markdown in `<project>/.pi/memory/`. The extension injects a
short rules file plus a generated index into the prompt, gives the agent a few **deterministic tools** to change the
store, and **locks direct edits** (comfyagent-style). It makes **no model calls**, so it never causes a model/context
switch.

Usable standalone (`install.sh` links this folder into `~/.pi/agent/extensions/memory`); `ext/context-management`
composes it with `ext/think`. Never load both at once (double registration).

## How it behaves

- **Active** when `.pi/memory/` exists, has the current layout and has no `.off` marker. `/memory init` creates the store.
  Otherwise it is inert: no prompt section, no tools, no guard, no lint.
- **Pause per project:** `/memory off` writes `.pi/memory/.off`; `/memory on` removes it. `/memory` shows status.
- **Lift the lock-down:** `/memory unlock` (this session only; a new session starts locked), `/memory lock` restores it.
- **Old-layout stores are paused** with a notice until `/memory migrate [dry]` converts them (backup first).
- **Tools** (code adds dates and `[user]`/`[inferred]` tags): `memory_search`, `memory_add` (decision/pitfall/finding),
  `memory_fact` (replace by key), `memory_task` (create/update task state), `memory_edit` (replace one section — including
  a task's own `overview.md` Goal/State/Next steps via `file="overview.md"` + `task`; status stays a `memory_task` affair).
- **Read before replace:** `memory_edit`, `memory_fact` on an existing key and `memory_task` on an existing task do not
  write on the first call: they return the stored text (`NOT saved: …`) and the agent re-sends. The write goes through
  only if the target is unchanged since it was shown in the current run (`src/gate.ts`; "shown" resets at every run
  start). Creating a task or fact and `memory_add` (append-only) are not gated.
- **Active task state in the prompt:** State and Next steps of the two most recently updated active tasks are injected
  with the index on every run (`src/taskstate.ts`), so a run builds on what memory records, not on old chat.
- **File-tied memory (phase 1, `src/bindings.ts` + `src/inject.ts`):** notes can bind to files/directories
  (`memory_add` gains `paths`, plus `retryWhen` for pitfalls and `predict` for predicted outcomes). Each bound note
  gets a stable ID (`P-14`); the prose entry carries an ID marker, the sidecar `bindings.json` holds path → note
  (absolute normalized paths, sha256 of the bound file at bind time, hit counters; rebuildable from the prose). When
  a tool call touches a bound path: **edit/write are blocked once** with the note packet attached (re-send passes;
  the same call never blocks twice), reads and bash get a non-blocking `memory-bind` message — once per file per
  prompt. A changed file hash marks the note **stale** (a label on the packet — "verify" — never a suppression).
  Every injection is appended to the isolated `injection-log.jsonl`; nothing else reads it. Design + schemas:
  `tmp/memory-design/` (repo scratch).
- **End-of-run checkpoint:** the extension records the run's successful changes (write/edit, mutating bash such as
  git commit or redirects, other non-read tools) and memory writes. If the run settles (`agent_before_settle`) with
  changes and no memory write, it asks once per prompt, with the recorded list, what belongs in memory (a
  `memory-checkpoint` message plus one continuation). The continuation also lists the paths this run touched so new
  notes can bind to them (`paths`). The thinker collapses the run only after that continuation, so the
  agent answers with its thinking and tool calls still in context. The wording tells it to store only what a tool or the
  user showed it, never guesses about the environment. `MEMORY_CHECKPOINT=0` turns it off (`src/checkpoint.ts`).
- **Atomic writes:** a tool call builds the new file contents, writes them, lints the whole store and restores the
  previous contents if the write *introduced* a lint failure (pre-existing issues never block). Every call is appended to
  `audit.jsonl`.
- **Lock-down:** `write`/`edit` on anything in the store and bash mutations of it are blocked. `/memory unlock` or `MEMORY_UNLOCK=1` lifts it;
  you can always edit files by hand.
- **Advisory lint + rollup** run at `turn_end` (stale tasks, budget, missing descriptions; done tasks beyond 15 are
  archived whole).

## Store layout (`src/constants.ts`)

```
INDEX.md                          generated, never edited          audit.jsonl   tool-write log (not indexed)
bindings.json                     generated sidecar: path → note (file-tied memory; code-written, rebuildable)
injection-log.jsonl               append-only injection log (isolated; nothing else reads it)
decisions.md facts.md pitfalls.md findings.md   project-level catch-alls (H1 + dated H2 sections)
tasks/<slug>/overview.md          task state: frontmatter status|updated|description, ## State, ## Next steps
tasks/<slug>/{decisions,facts,pitfalls,findings}.md   task-level, on demand        tasks/<slug>/<other>   artifacts
tasks/archive/<slug>/             archived done tasks (whole dir)
```

## Modules

| File | Responsibility |
|---|---|
| `index.ts` | Entry point: wires the modules into pi hooks, tools and commands. Lint-message throttling and telemetry only. |
| `AGENT.md` | The rules injected each turn (short; edit to change the contract). |
| `src/constants.ts` · `types.ts` | Pinned constants and layout names · shared types. |
| `src/frontmatter.ts` · `sections.ts` | Parse the frontmatter subset and headings · H2-section helpers. |
| `src/store.ts` | Scan the store, classify files, snapshots/diffs, safe path resolution, legacy-layout detection. |
| `src/indexgen.ts` | Deterministic INDEX.md, budget, truncation, atomic write-if-changed. |
| `src/lint.ts` · `rollup.ts` | Lint rules · archive of old done tasks. |
| `src/txn.ts` | `commitFiles`: write → lint → keep or restore. The only code path that writes memory files for the tools. |
| `src/ops.ts` | `addEntry`, `setFact`, `setTask`, `editSection`: build new contents, delegate to `txn`. `addEntry` writes ID markers and registers sidecar bindings. |
| `src/tools.ts` · `search.ts` · `audit.ts` | Tool definitions (JSON-schema params; run() takes one typed MemoryToolCtx object — never positional args, they get dropped by closures) · keyword search · audit log. |
| `src/gate.ts` | Read-before-replace gate for the replacing tools. |
| `src/bindings.ts` | Sidecar bindings.json (path → note, hashes, counters), entry markers, path collector. |
| `src/inject.ts` | Injection packets (budget/priority), note prose lookup, injection log, and the pure `decideInjection` (framework layer — the adapter in index.ts applies its side effects). |
| `src/checkpoint.ts` | Which calls count as changes; the end-of-run checkpoint text. |
| `src/taskstate.ts` | The active-task State/Next steps block added to the prompt. |
| `src/guard.ts` · `enabled.ts` | Lock-down checks · on/off state. |
| `src/init.ts` · `migrate.ts` · `status.ts` | Store creation · old→new layout migration · text for `/memory` and `/backlog`. |
| `src/contract.ts` | Loads `AGENT.md`; write-trigger reminder. |

## Rules for the code

- `src/*` import only `node:*` and each other (explicit `.ts` extensions), never pi packages, so they run under plain
  `node --test`. Only `index.ts` has a type-only import of the pi API.
- Code docs (this README, comments) live outside the store; the store holds only memory content.
- Behavior changes need a test: `node --test ext/memory/test/*.test.ts` (temp projects in `test/.tmp`, gitignored).
- Tool-behavior changes also need the live e2e: `node ext/memory/test/e2e-rpc.mjs` (real pi over RPC in a fresh
  tmp dir, needs the local llama server; NOT part of node --test). It exercises the full hop unit tests miss
  (tool registration → ajv validation → execute) — the layer where the dropped-cwd bug lived.
