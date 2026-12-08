# Open questions, known gaps, deferred work

## Known gaps (acknowledged, not hidden)

1. **LLM trace session reference** — the `session` field (file + entry range + hash) is in the
   NodeTrace schema but not wired; need to check what the pi ExtensionAPI exposes. Until then
   LLM nodes record message + summary only, so collector backfill over prompts won't work yet.
2. **Trace accumulation is module state** — a session crash mid-run loses the in-progress
   trace. Records are only written on completion, so a crashed run leaves *no* record at all
   (stopped/failed runs are invisible in runs.jsonl — intentional for now: facts-only records
   of incomplete runs invite misreading).
3. **e2e EDIT cycle vs the local model** — inkling-2-mini often stages invalid graphs; the
   validation gate refuses and the script now fails fast with that reason. Not a pipeline bug;
   it's the model's authoring quality. Options if revisited: stronger model, more prescriptive
   EDIT_PROMPT, or manual edit cycles.
4. **`events` for delayed outcomes, metric lifecycle, worker-thread timeouts for stuck
   collectors** — all from your spec, all deferred past the collectors phase.

## Deferred phases (in order, per the phasing decision)

1. Evaluation records + window closing + one-edit gate (needs the window rule finalized above)
2. Collectors: pure functions over one run's trace + appended events; backfill; purity check by
   running twice; verification at proposal time through the same pipeline as node code
3. Tolerance bands from natural variation (backfill-provided) + implicit predictions =
   Goodhart protection

## Designed but not built (awaiting a live cycle to inform them)

- **Run-from-node primitive** (`startRunFrom` + drive): user entry control (`/introspect`) and
  temporal enforcement from the settle hook are the same mechanism. Open choice: free-form
  `/graph run <node>` vs only nodes flagged `entry:`.
- **Activation design**: cm-style init = dirs + awareness injection; seed optional. Enforce-
  ment spectrum recorded: awareness < structural validator (improve node required) < temporal
  drive.
- **Ask-user pathway**: preferred design is a reserved global output label `ask` routed by the
  adapter — engine-level, so a proposal can't forget it; validator-warning as the weaker option.
- **cm awareness injection** for graph tools (proposed, not committed).
- **Steer/mistake detection**: deferred as flaky; structured signals first (prediction/observed,
  rework exits, user-answer loops), a `graph_note` tool later if needed.

## Where the durable record lives

`.pi/memory/tasks/self-modifying-flow-graphs/` — decisions (incl. the full measurement design
text), findings (activation/enforcement spectrum, run-from-node, two-layer validation split),
pitfalls (incl. the silent settle-handler failure and the -ne/double-load lesson). Ask if you
want any of it verbatim.
