# Decisions (condensed, in the order that matters for review)

## Measurement design (your three-record spec — adopted with phasing)

- **Run record** (facts only: version, graphHash, entry, exit, steps, nodes/edges executed,
  git hashes at start/end, per-node trace) — **implemented**.
- **Edit record** (at approval) — **implemented**, now with `rootCauseId` (grouping repeated
  attempts) and structured `predictions: [{metric, direction, size, window}]` alongside the
  free-text prediction for the human dialog.
- **Evaluation record** (window closes → verdict per prediction) — **schema recorded, phase
  deferred**. Window rule lives in the proposal's `window` field (N covering runs + an
  inconclusive cap so a rarely-reached node can't block the gate forever; user close/extend
  command planned).
- **Attribution via versions** — implemented (monotonic counter at each approval; runs record
  their version). The one-unevaluated-edit-at-a-time gate is deferred until evaluation records
  exist.
- **Coverage is computable** — implemented via live↔staged `graph.json` diff (your option (a):
  free-form editing UX kept, ops derived, not declared).
- **Traces keep backfill-sufficient detail** — implemented: LLM nodes store the injected message
  + summary (session-file reference is in the schema but not yet wired — TODO); code nodes store
  their `{output, note}` result. Rationale: data not recorded in the first live runs is
  unrecoverable, so this moved from "later" to "now" per your review.
- **Collectors** (pure over traces, backfill, purity check by double-run, lifecycle) and
  **tolerance bands / implicit predictions** (Goodhart protection) — designed, deferred.
- The old per-run AttemptRecord was removed before anything was deployed live — zero migration,
  and the window for interface change closes after the first live cycle, which is why the
  rework happened immediately.

## Trust architecture

- Validation runs on **LOAD**, not only on edits; the hash gate refuses anything that changed
  since approval. Enforcement point is `runGraph`/`drive` (refuse unapproved) — the hash check,
  not path interception, is the guarantee.
- **The edit flow lives outside the graph** (harness code, like validators): the agent may only
  change *work*, never the rules for changing itself. Staging is a real copy the agent edits
  with normal tools (unguarded); `applyStaged` re-validates inside apply.
- **Guard is effects-based**: bash is never judged (regex proved unreliable); snapshots roll
  back any mutation of `nodes/`+`records/` and report it in the tool result. >5 MB files are
  reported-only (SNAP_CAP) — accepted, irrelevant for node code.
- **The first-approval path had to exist** — `/graph init` was referenced but unimplemented;
  now installs + approves the seed with a user confirm, refusing to overwrite.

## Smaller decisions with reasons

- **Duplicate `(from,label)` edges are an error** (only the first would ever fire; approval
  would approve phantom behavior). Transition-map normalization left as optimization-only.
- **`appendRecord` void, like `appendEdit`** — the old fake `{ok: undefined}` return was
  misleading through a forced cast.
- **Code-node imports are cache-busted by content hash** (`?v=<sha256>`): otherwise an approved
  edit kept running the stale module for the rest of the session — same phantom-behavior class.
- **NodeDef.prompt** (optional, free text): nodes previously carried no description of their
  work; the seed's `question→answer` loop is the goal-intake mechanism and planNode now says so.
- **Loop-through-approval** (no unattended cycles) is treated as the template for future
  "can't remove its own introspection" enforcement — the improve-node validator idea works the
  same way.
