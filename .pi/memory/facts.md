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

- `PI_THINKER_TIME_LIMIT_MS` (default 60000; 0 disables) — hard cap for headless runs.
- `PI_THINKER_HISTORY_TURNS` (default 10) / `PI_THINKER_HISTORY_CHARS` (default 4000) — condensed history passed into each run.
- `PI_THINKER_TMUX_MOUSE=0` — opt out of per-window mouse enable.
- `PI_THINKER_SELF` — override path to ext/think/index.ts the child loads as an extension.
- `PI_THINKER_CHILD=1` — child mode: registers only the `report` tool.
- Constants: `MAX_ROUNDS=6` (headless loop), `TRACE_MAX_LINES=30` (widget), child tools = `read,bash,edit,write,grep,find,ls,report`.
- `--thinking off` flag exists on the pi CLI (levels: off…max, auto-clamped) but is NOT currently passed to the child — deferred by user (see decisions).
