# memory extension

File-based project memory for pi. The store is plain markdown in `<project>/.pi/memory/`; this extension
injects a generated index into the prompt, guards writes to the store, lints it after each turn and archives
finished tasks. It makes **no model calls** — everything is deterministic code.

Usable standalone (link this folder into `~/.pi/agent/extensions/memory`, run `/memory-old init` in a project).
`ext/context-management` composes it with `ext/think`; never load both at once (double registration).

## Layout

| File | Responsibility |
|---|---|
| `index.ts` | Entry point: wires the modules below into pi hooks and commands. No logic of its own except lint-message throttling and telemetry. |
| `src/constants.ts` | Pinned constants (budgets, thresholds, filename grammars). Pure data. |
| `src/contract.ts` | The static prompt contract and write-trigger reminder. |
| `src/types.ts` | Shared types (`StoreEntry`, `LintFailure`, `Snapshot`). |
| `src/frontmatter.ts` | Parse the frontmatter subset and extract H1/H2 headings. |
| `src/store.ts` | Scan the store, classify files by location, content-hash snapshots and diffs. |
| `src/indexgen.ts` | Generate `INDEX.md` deterministically, budget accounting, truncation, atomic write-if-changed. |
| `src/guard.ts` | Write guard: path classification, rules for `write`/`edit`, bash mutation check, prior-read tracking. |
| `src/lint.ts` | Lint rules (advisory, never blocking). |
| `src/rollup.ts` | Archive the oldest done tasks past the threshold. |
| `src/init.ts` | `/memory-old init`: scaffold the store and copy the skill. |
| `src/status.ts` | Text for the status and `/backlog` commands. |
| `SKILL.md` | Write protocol for the agent (copied into the project by init). |
| `test/` | `node --test ext/memory/test/memory.test.ts` (temp projects live in `test/.tmp`, gitignored). |

## Rules for the modules

- `src/*` import only `node:*` and each other (with explicit `.ts` extensions) — never pi packages — so they are
  testable with plain `node --test`. Only `index.ts` has a type-only import of the pi API.
- Code docs (this README, comments) live outside the store; the store itself holds only memory content.
- Behavior changes need a test in `test/`.
