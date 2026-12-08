# flow-graphs/src — framework layer

Pure modules, no `ExtensionAPI` imports — everything here is tested with fakes. The big picture (layers, safety model,
graph format, status) lives in [the extension README](../README.md); this file is the module map.

| File | What it does |
|---|---|
| `types.ts` | `Graph`, `Node`, `Edge`, `Issue`, `EditRecord` — the keep-forever contracts |
| `loader.ts` | Parse `graph.json`, run validation, enforce the approval hash gate |
| `validators.ts` | Validation runner: imports the registry lists from `validators/index.ts` and runs them. Never changes when validators are added |
| `validators/` | One file per validator; [adding a validator](validators/README.md) |
| `scan.ts` | Import scan of node code (`require`, dynamic `import`, `fs`/`net`/`child_process`, `eval`, …) |
| `records.ts` | Attempt records (`records.jsonl`, SIM fields) + approval hashes (`approved-hashes.json`) |
| `seed.ts` | Flow's plan→approval→implement loop as the first graph (also the test fixture) |
| `guard.ts` | Effects-based guard: bash snapshot/restore + blocking writes into `.pi/graph-nodes|graph-records` |
