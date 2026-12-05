# think — thinker: collapse context after each run

Part of the [`context-management` bundle](../context-management/README.md). After each run only
the final answer stays in the model's context; everything else (thinking, tool calls, tool
results) is removed with persisted `context_edit` entries. Durable knowledge lives in project
memory (`ext/memory`), and what was dropped verbatim stays searchable with the `recall` tool.

## How it works

- **Collapse at settle, not at the final answer.** Everything except the final answer is dropped
  when the run is really over (`agent_before_settle`), so other extensions can use the
  continuation (memory checkpoint, README note) to ask the agent for follow-up work. This
  extension must load *after* memory and workspace.
- **`context_edit`, not a `context` hook.** pi's footer %, compaction thresholds and compaction
  summariser read the session projection, which honours `context_edit`. A per-request rewrite
  would only be in-memory. No model call: `src/summary.ts` builds the compaction summary from
  user prompts + final answers + the unfinished run's tool calls (manual `/compact` and overflow
  recovery stay pi's default; huge tails fall back to pi's default summariser).
- **Sliding window** (`src/window.ts`): besides its own tool turns, a finished run also drops
  every exchange older than the last `PI_THINKER_KEEP` (default 2; 0 = keep all).
- **Interrupted runs** (aborted/error, no final answer): entries are dropped at the first
  `turn_end` of the next run, and the model is told.
- **Rules injection** (`before_agent_start`): while enabled, the model is told its final message
  is the only thing it will remember, so it must be complete and self-contained.

## Run ledger, snippets and recall

- **Ledger** (`src/ledger.ts`): when a run collapses, a record of it (goal, result, tools, files,
  whether verbatim snippets were captured) is kept in a bounded rolling ledger — the last
  `MAX_LEDGER_RUNS` (4) runs as ONE `custom_message` in context; older entries are dropped.
- **Snippets** (`src/snippets.ts`): the collapsed tool results are saved VERBATIM under
  `.pi/think/snippets/<runId>/` (project-local pi state, truncated per file at a bound). Both the per-run
  directory and the snippets root itself are `lstat`-guarded: symlinked paths are skipped, so
  recall never reads outside the project.
- **Recall** (`src/recall.ts`): a read-only tool that substring-searches the saved snippets and
  returns matching files/lines, so the model can look up earlier work instead of redoing it.
  Registered once at startup; refused in code while the thinker is off.

No report tool, no child process, no extra LLM request. Replaces the old `index.native.ts`
approach — don't load them together.

## Enable and configure

- `/think [on|off]` in a session, or `PI_THINKER=1` env, or a `.pi/think/enabled` marker file
  (`/cm init` creates it).
- `PI_THINKER_KEEP` — exchanges kept by the sliding window (default 2; 0 = keep all).
- `PI_THINKER_VERBOSE=1` — notify when entries are collapsed / interrupted-run entries dropped.

## Files

| File | What it does |
|---|---|
| `index.ts` | Extension wiring: rules injection, turn tracking, settle collapse, `/think` |
| `src/window.ts` | Sliding-window exchange IDs |
| `src/summary.ts` | Final-answer detection + no-model-call compaction summary |
| `src/ledger.ts` | Rolling run ledger (`custom_message`) |
| `src/snippets.ts` | Verbatim snippet capture under `.pi/think/snippets/<runId>/` |
| `src/recall.ts` | Read-only `recall` tool over the snippets |

## Test

```
node --test ext/think/test/*.test.ts          # unit tests (ledger, snippets, window, summary)
node ext/think/test/e2e-rpc.mjs "<goal>"      # manual e2e: real pi + local llama server (not part of node --test)
```
