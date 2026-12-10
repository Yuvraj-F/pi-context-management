# think — thinker: collapse context after each run

Part of the [`context-management` bundle](../context-management/README.md). After each run only
the final answer stays in the model's context; everything else (thinking, tool calls, tool
results) is removed with persisted `context_edit` entries. Durable knowledge lives in project
memory (`ext/memory`); dropped tool results are saved verbatim as snippet files that can be
searched directly.

> **Ledger and recall are parked** (2026-12-11): observation showed agents rarely used the
> run ledger and re-ran commands instead of calling `recall`. Both are disabled by default —
> code kept, `PI_THINKER_LEDGER=1` re-enables. Snippet capture is unaffected: the verbatim
> files keep accumulating, so a future replacement (file-tied memory injection) or a
> re-enabled recall can use them with no data loss.

## How it works

- **Collapse at settle, not at the final answer.** Everything except the final answer is dropped
  when the run is really over (`agent_before_settle`), so other extensions can use the
  continuation (memory checkpoint, README note) to ask the agent for follow-up work. This
  extension must load *after* memory and workspace.
- **`context_edit`, not a `context` hook.** pi's footer %, compaction thresholds and compaction
  summariser read the session projection, which honours `context_edit`. A per-request rewrite
  would only be in-memory.
- **Threshold compaction is cancelled and re-done with context_edits** (manual `/compact` and
  overflow recovery stay pi's default; huge tails fall back to pi's default summariser).
  `session_before_compact` cancels pi's threshold compaction and stashes a plan from `src/summary.ts`;
  the next `turn_end` applies it: `context_edit` entries drop the pre-cut entries from the MODEL's
  context (the UI and session file keep the full transcript — no compaction entry ever wipes it),
  the previous summary `custom_message` is replaced by the new one (model-facing, `display: false`),
  and a `think-compaction` custom entry renders the summary in the UI like pi's own compaction
  notice. The summary lists only the last `PI_THINKER_KEEP` pairs (the window would drop the rest
  anyway) plus the current unfinished prompt and its tool calls — built by code, no model call.
  Caveat: the request that triggered the cancelled compaction runs one turn over threshold.
- **Sliding window** (`src/window.ts`): besides its own tool turns, a finished run also drops
  every exchange older than the last `PI_THINKER_KEEP` (default 2; 0 = keep all).
- **Interrupted runs** (aborted/error, no final answer): entries are dropped at the first
  `turn_end` of the next run, and the model is told.
- **Rules injection** (`before_agent_start`): while enabled, the model is told its final message
  is the only thing it will remember, so it must be complete and self-contained.

## Run ledger, snippets and recall

- **Ledger** (`src/ledger.ts`, parked): when a run collapses, a record of it (goal, result, tools, files,
  whether verbatim snippets were captured) is kept in a bounded rolling ledger — the last
  `MAX_LEDGER_RUNS` runs as ONE `custom_message` in context; older entries are dropped. Off unless
  `PI_THINKER_LEDGER=1`; its prompt sentence is owned by this module (`LEDGER_PROMPT_NOTE`) and only
  injected while active.
- **Snippets** (`src/snippets.ts`): the collapsed tool results are saved VERBATIM under
  `.pi/think/snippets/<runId>/` (project-local pi state, truncated per file at a bound). Both the per-run
  directory and the snippets root itself are `lstat`-guarded: symlinked paths are skipped, so
  recall never reads outside the project.
- **Recall** (`src/recall.ts`, parked): a read-only tool that substring-searches the saved snippets and
  returns matching files/lines, so the model can look up earlier work instead of redoing it.
  Off unless `PI_THINKER_LEDGER=1` (not registered at all); its prompt sentence is owned by this module
  (`RECALL_PROMPT_NOTE`).

No report tool, no child process, no extra LLM request. Replaces the old `index.native.ts`
approach — don't load them together.

## Enable and configure

- `/think [on|off]` in a session, or `PI_THINKER=1` env, or a `.pi/think/enabled` marker file
  (`/cm init` creates it).
- `PI_THINKER_KEEP` — exchanges kept by the sliding window (default 2; 0 = keep all).
- `PI_THINKER_VERBOSE=1` — notify when entries are collapsed / interrupted-run entries dropped.
- `PI_THINKER_LEDGER=1` — re-enable the parked run ledger and `recall` tool (default off).

## Files

| File | What it does |
|---|---|
| `index.ts` | Extension wiring: rules injection, turn tracking, settle collapse, `/think` |
| `src/window.ts` | Sliding-window exchange IDs |
| `src/summary.ts` | Final-answer detection + compaction plan (summary text, pre-cut entry ids, previous-summary replacement) |
| `src/ledger.ts` | Rolling run ledger (`custom_message`) |
| `src/snippets.ts` | Verbatim snippet capture under `.pi/think/snippets/<runId>/` |
| `src/recall.ts` | Read-only `recall` tool over the snippets |

## Test

```
node --test ext/think/test/*.test.ts          # unit tests (ledger, snippets, window, summary)
node ext/think/test/e2e-rpc.mjs "<goal>"      # manual e2e: real pi + local llama server (not part of node --test)
```
