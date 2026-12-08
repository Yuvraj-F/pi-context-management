# validators — one file per validator

The recipe (details in [the extension README](../../README.md#adding-a-validator)):

1. New file here exporting `{ name, run }` where `run(graph | editRecord, ctx) => Issue[]`.
2. One import + one entry in the registry list in `index.ts`: `graphValidators` for graph checks, `editValidators` for
   edit checks. Both run at load; edit validators also run on a proposed edit before approval.
3. Done — `src/validators.ts` (the runner) never changes. A registry-identity test fails if a validator file exists but
   is not registered.

| File | Checks |
|---|---|
| `structural.ts` | Known node types, single start, edges reference existing nodes/outputs, no duplicate (from, label) edges |
| `reachability.ts` | Every node reachable from `start` |
| `loop-through-approval.ts` | Every cycle passes a human node (`approval`/`user`) — no unattended loops |
| `outputs-match-edges.ts` | Declared node outputs match the labels of outgoing edges |
| `node-files-exist.ts` | `code` nodes point at files that exist |
| `edit-prediction.ts` | Edit record carries a falsifiable prediction |
| `edit-rationale.ts` | Edit record carries root cause + rationale |
| `index.ts` | The registry lists (import each validator, export the two arrays) |
| `util.ts` | Shared helpers |

Each validator is unit-tested in `ext/flow-graphs/test/` with fixture graphs from `seed.ts`.
