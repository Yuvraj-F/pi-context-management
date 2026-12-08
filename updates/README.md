# flow-graphs implementation — reviewer package

What happened since your spec and reviews: the engine slice, edit/approval flow, guard,
measurement layer (your run/edit/evaluation-records design), and a first live run were built.
Everything lives in `ext/flow-graphs/` on branch `graph-edit-flow` (pushed). This folder is
self-contained: `code-all.ts.txt` holds **verbatim source** (1,494 lines after the first review-patch round: all `src/*` + the
adapter `index.ts` + all 9 validators, each file delimited by a `/* ===== FILE: ... ===== */`
header; snapshot at the current branch head — the repo, tests, and `.pi/memory/tasks/self-modifying-
flow-graphs/` with the full decisions/findings/pitfalls are available on request).

- `code-all.ts.txt` — verbatim source, one file with FILE: delimiters (src modules in dependency order, adapter last, validators section at the end); tests excluded (30/30 summarized below)
- `implementation.md` — per-file map: what each module does, design points, deviations from the spec
- `decisions.md` — the decisions that shaped the code, condensed, with your design's fate per point
- `open-questions.md` — known gaps, deferred phases, and where we knowingly cut corners

## Verify quickly

```
node --test ext/flow-graphs/test/*.test.ts     # 30/30
node ext/flow-graphs/test/e2e-rpc.mjs          # real-pi RPC run of the seed graph (~20s warm)
EDIT=1 POST=1 node ext/flow-graphs/test/e2e-rpc.mjs   # + improvement cycle + hash-gate probe
```

The e2e needs the local model (strata provider via pi-local-router). Known e2e outcome: the
baseline run + records pass; the EDIT cycle usually stalls because the small local model stages
invalid graphs — `graph_edit_submit` correctly refuses them, and the script fails fast with that
reason (beae932). Edit authoring quality, not pipeline behavior.

## What's verified live (not just unit-tested)

A manual session (`tmp/live-test/TEST-PLAN.md`) and the e2e confirmed: `/graph init`, full seed
walk (all four node types, loops through implement/verify/commit), settle-boundary advance for
LLM nodes, run records with traces written on completion, and the finishRun import bug that the
first live run caught (ab7cea0 — settle-boundary failures are silent; side-effect files must be
checked, not just notifies).
