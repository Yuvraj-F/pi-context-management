# pitfalls

Append-only. Format: symptom → cause → fix.

## Models / providers

- **`modelId:level` shorthand breaks for GGUF model IDs → they contain `:` (the quant suffix, e.g. `...GGUF:Q2_K_P`).** Fix: use the standalone `--thinking <level>` flag; works identically with `--provider`/`--model`.
- **Child thinker inherits provider auth via `process.env` → an OAuth-only provider would fail with "No API key found".** Fine for the current llama.cpp setup. Fix when needed: pass explicit auth to the child, or restrict dynamic inheritance to env-auth providers.

## tmux

- **Clicking a pane doesn't focus it; can't type into subagent pane → tmux mouse is off by default.** Fix: think.ts enables mouse per-window (`set-window-option -t <window_id> mouse on`), window-scoped not global; `PI_THINKER_TMUX_MOUSE=0` to opt out.
- **Result wasn't delivered until the pane was closed → delivery was tied to pane close, so the pane couldn't be closed without losing the result.** Fix: watch the child session JSONL (750 ms poll) and deliver as soon as `report` appears.
- **Typing a command via send-keys races pane shell startup → pane split runs the launch script directly (`split-window -d -v ... bash cmd-<stamp>.sh`), no send-keys.**

## General

- **Headless widget only captures `delta.text` → thinking blocks are invisible in the widget.** Not a bug; `--thinking off` changes cost/latency, not display.
- **Earlier summaries claimed `thinker-debug-notes.md` exists — it doesn't.** Verify files before trusting conversation summaries as ground truth.
- **Deleting `.pi/thinker/` as "unused" wipes live session state → the think extension writes per-session JSONLs there (thinker pane state + subagent report delivery).** Fix: treat it as runtime state — git-ignored, recreatable, but don't delete it while sessions may be live (2026-11-05, a rename-to-`tmp/` decision based on it being unused had to be fully reverted).
- **Testing extension loading by calling the standalone `jiti/dist/jiti.cjs` bundle → opaque failure (`Cannot read properties of undefined (reading 'createRequire')`).** The bundle assumes pi's loader context. Fix (verified 2026-11-05): load `.ts` extensions with plain ESM `import()` under this Node (v22.23.4) — native type stripping handles TS, and `memory.ts` registered all hooks + `/memory` cleanly. Keep extensions in erasable-only TS (no enums/namespaces/parameter properties).
