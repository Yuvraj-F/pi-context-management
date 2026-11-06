---
description: Deferred idea: rewrite think as input-hook + child pi process with a report tool; needs re-test first
---
# think route-2 rewrite (deferred)

Status: NOT started. The current `ext/think/index.ts` (tmux thinker) works as is. Re-test the original problem before rewriting; the user no longer remembers the failure that triggered this.

## Origin (2026-11-06)
- First `think` was a tool the router had to call, running an in-process `createAgentSession` with `modelRuntime: ctx.modelRegistry`. That crashed with `TypeError: this._modelRuntime.checkAuth is not a function` (the extension-facing `ModelRegistry` is a facade, not a `ModelRuntime`). `--no-extensions` also broke llama.cpp auth unless `LLAMA_BASE_URL` was set.
- Claude's review proposed "route 2" (below). A first rewrite was written, then discarded by the user (`git restore`) before testing.

## Route-2 design (from Claude's review)
- `input` event handler returns `{action:"handled"}` so the main session never calls the model; nothing in the main context grows.
- The thinker is a child process: `pi --mode json -p --no-session --no-extensions -e <self>` with env `PI_THINKER_CHILD=1`; prompt sent on stdin. Avoids SDK-session recursive extension loading and the auth crash.
- Child registers one tool `report({summary, handoff?, done})` with `terminate: true`; the parent parses the child's JSONL (split on LF only) for `tool_execution_end` with `toolName==="report"` and reads `result.details`.
- `done:false` starts a fresh child with condensed history plus the hidden `handoff` notes (max ~6 rounds).
- Each exchange persisted via `pi.appendEntry("thinker-turn", ...)` and shown via `pi.registerEntryRenderer`; these never enter LLM context and survive restarts.
- Alternative with no code: a pruner extension (pi-condense; set `autoBudgetThreshold` so it fires mid-run) or a subagent package as a tool with `terminate: true`.

## Known risks to verify
- Esc/abort may not kill the child (`ctx.signal` is usually undefined in the `input` handler).
- Child re-reads files each round (slow with a local model); mitigate with a NOTES.md and an append-only history prefix for prompt-cache hits.
- `--no-extensions` + `-e` combination and `--model` pinning unverified; whether pi echoes a handled prompt in the chat is unverified (possible duplicate prompt line).
- `terminate` only stops early if `report` is the only tool call in the batch.
- API details: tool `execute(id, params, signal, onUpdate, ctx)`; `ctx.model`/`ctx.modelRegistry` on the context, `pi.getModel` does not exist; `registerCommand` handler is `(args, ctx)`.

## Next step when picked up
Reproduce the original problem with the current tmux thinker first; only then decide whether route 2 is needed.
