---
description: How amosblomqvist/pi-config subagents work; what's ported into think.ts and what remains
---
# pi-interactive-subagents

Findings, 2026-11-04. Repo: github.com/amosblomqvist/pi-config ("pi-interactive-subagents"), cloned at `pi-interactive-subagents/`. All APIs verified against installed pi 1.5.0.

## How it works

- Splits a new pane off `$TMUX_PANE` (repo default: right split; think.ts splits below with `-v`).
- The child runs an **interactive** `pi` (with a session file), not a headless JSON pipe — so the user sees full TUI output including thinking.
- Result is read from the child's **session JSONL** as it progresses; completion detected via sentinel / auto-exit; delivered to the parent via a steer message.
- `PI_SUBAGENT_SHELL_READY_DELAY_MS` — delay for slow shell startups before typing into the pane.

## Ported into think.ts

- Pane split + interactive child with session file; result read from child session JSONL.
- Delivery on `report` (repo uses sentinel/auto-exit; think.ts keeps the `report` tool as the deliver trigger).
- Per-window mouse enable; focus child on spawn, focus parent on completion; previous thinker pane auto-killed.
- Headless fallback (repo assumes tmux; think.ts degrades to `--mode json -p` with widget, 60 s time limit, 6-round handoff loop).

## Not yet ported (candidate improvements)

- Activity-file widget (surfaces per-subagent activity outside the pane).
- Stall detection.
- Error sidecar (structured error reporting from child).
- Report renderer + stats (richer rendering of subagent results).
- Session resume/fork (re-attach to a child session later).
