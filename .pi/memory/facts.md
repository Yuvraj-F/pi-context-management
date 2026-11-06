# facts

Current truths. Overwrite on change; the "why" lives in decisions.md.

## Environment

- OS: Linux Mint 22.3 (apt).
- pi: 1.5.0, release install at `/home/yuvraj/.pi/agent/install/releases/1.5.0/`.
- tmux: installed; pi runs inside tmux (since 2026-11-04), so the thinker's interactive pane mode is the default path.

## Paths

- Project root: `/home/yuvraj/projects/pi_test` — sandbox for all writes (see AGENTS.md).
- Extensions: `ext/think/index.ts` (the thinker; global via `ext/think/install.sh`, per-project via `/think init`), `.pi/extensions/read-fresh.ts` (read_fresh tool).
- Rollback snapshot: `.pi/extensions/backups/think-working.ts` (pre-tmux: hardcoded model, defineTool, no widget).
- Thinker artifacts: `.pi/thinker/` (launch scripts `cmd-<stamp>.sh` + child session JSONLs).
- Research clone: `pi-interactive-subagents/` (github.com/amosblomqvist/pi-config).
- Test artifacts: `out/`; docs: `research/`.

## Models

- Fallback (used only when the session model is `unknown`): `llama.cpp/HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P`.
- Thinker child inherits the calling session's provider/model from `ctx.model`.

## Thinker knobs (env vars, in ext/think/index.ts)

- `PI_THINKER_TIME_LIMIT_MS` (default 180000; 0 disables deadlines) — per-round budget. The child's system prompt states it, and a child-side timer injects a strict TIME WARNING at the WARN_AT point and TIME IS UP at 100%.
- `PI_THINKER_WARN_AT` (default 0.75, capped at 0.95) — fraction of the budget where the warning fires.
- `PI_THINKER_GRACE_MS` (default 120000) — extra time after the budget for the child to report before the pane is killed. Raise for slow models / big contexts.
- `PI_THINKER_HEADLESS=1` — legacy headless path; disabled by default, and without tmux the extension errors instead of running.
- `PI_THINKER_MAX_ROUNDS` (default 6) — continuation rounds when the child reports `done=false` with a handoff (fresh round seeded with the handoff).
- `PI_THINKER_HISTORY_TURNS` (default 10) / `PI_THINKER_HISTORY_CHARS` (default 4000) — condensed history per run; `PI_THINKER_HISTORY_BUDGET` (default 24000) — stable-prefix budget with hysteresis for llama.cpp cache hits; `PI_THINKER_KEEP_SESSIONS` (default 20) — child-session pruning.
- `PI_THINKER_TMUX_MOUSE=0` — opt out of per-window mouse enable.
- `PI_THINKER_SELF` — override path to ext/think/index.ts the child loads as an extension.
- `PI_THINKER_CHILD=1` — child mode: registers only the `report` tool.
- Child tools = `read,bash,edit,write,grep,find,ls,report`. Deadline messages use customType `thinker-deadline` (searchable in the child JSONL).
- `--thinking off` flag exists on the pi CLI (levels: off…max, auto-clamped) but is NOT currently passed to the child — deferred by user (see decisions).

## Memory extension behavior

- The memory extension guarantees recall, not capture: the index is injected every turn, but writes happen only when the agent judges content durable. The one automatic nudge is a prompt matching `WRITE_TRIGGER_RE` (`remember that/this/to`, `don't forget`, `from now on`, `going forward`, `we decided`, `let's go/stick with`) — the extension then appends a save reminder to the turn. `[inferred] 2026-11-05: verified in use_gemini, where the store stayed empty scaffolding despite the agent having read the protocol.`
