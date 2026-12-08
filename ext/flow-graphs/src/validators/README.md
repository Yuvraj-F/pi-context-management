# validators — one file per validator

The recipe (details in [the extension README](../../README.md#adding-a-validator)):

1. New file here exporting a function: `(graph, ctx) => Issue[]` for a graph check, `(editRecord, ctx) => Issue[]` for an edit check.
2. One import + one entry in the registry list in `index.ts`: `graphValidators` for graph checks, `editValidators` for edit
   checks. Graph validators run at load and on the staging copy at submit; edit validators run at `graph_edit_propose`
   (before staging) and again at submit.
3. Done — `src/validators.ts` (the runner) never changes. A registry-identity test fails if a validator file exists but
   is not registered.

| File | Checks |
|---|---|
| `structural.ts` | Known node types, valid start, edges reference existing nodes, no duplicate (from, label) edges |
| `reachability.ts` | Every node reachable from `start` |
| `loop-through-approval.ts` | Remove all approval/user nodes; any cycle left is an unattended loop (one issue per strongly connected region) |
| `outputs-match-edges.ts` | Edge labels are declared by the source node (error); declared outputs with no edge (warning) |
| `node-files-exist.ts` | `code` nodes point at files that exist |
| `node-file-path.ts` | Node file paths stay inside `nodes/` (no `..` escapes, no absolute paths) |
| `artifacts.ts` | Artifact declarations: dotted/known names, bare `produces`, required inputs guaranteed on every path from start, optional-but-always-produced warning, non-default `context` rejected (Phase B) |
| `edit-prediction.ts` | Edit record carries a falsifiable prediction |
| `edit-rationale.ts` | Edit record carries a rationale |
| `edit-root-cause-id.ts` | Edit record carries a kebab-case root-cause id |
| `edit-predictions.ts` | Structured predictions are complete (metric, direction up/down, size, window); malformed ones are errors, never coerced |
| `index.ts` | The registry lists (import each validator, export the two arrays) |
| `util.ts` | Shared helpers |

Each validator is unit-tested in `ext/flow-graphs/test/`, mostly with fixture graphs from `seed.ts`.
