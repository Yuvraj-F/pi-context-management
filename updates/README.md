# flow-graphs implementation — reviewer package

What happened since your spec and reviews: the engine slice, edit/approval flow, guard,
measurement layer (your run/edit/evaluation-records design), and a first live run were built.
Everything lives in `ext/flow-graphs/`, currently on branch `collectors` (pushed; the code outgrew
`graph-edit-flow`). This folder is self-contained: `code-all.ts.txt` holds **verbatim source**
(2,869 lines at the current branch head: all `src/core/*` + `src/adapter/*` + `index.ts` + all
validators, each file delimited by a `/* ===== FILE: ... ===== */` header — the repo, tests, and
`.pi/memory/tasks/self-modifying-flow-graphs/` with the full decisions/findings/pitfalls are
available on request).

- `code-all.ts.txt` — verbatim source, one file with FILE: delimiters (core modules in dependency order, then the adapter, then index.ts, validators, commands and tools sections); tests excluded (91/91 summarized below)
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
