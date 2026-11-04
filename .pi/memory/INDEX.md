# Memory Index

Protocol (strict):
- READ: read this index first → pick entries from headings + one-line descriptions only → read just those paths (target headings for subsections) → no relevant entry, stop. Never bulk-read memory.
- WRITE: read this index first → read the candidate section(s) → fits: update in place (supersede, don't delete) → no fit: add section/subsection per conventions, then rewrite the touched index line(s). Index must stay ≤120 lines and describe contents accurately.
- CONVENTIONS: facts = current truths, overwrite on change · decisions = append-only, dated, what+why · pitfalls = append-only, symptom/cause/fix · findings/ = one timestamped file per research topic · tasks/ = one file per subgoal (status, State overwrites; `tasks/<slug>/` = its source artifacts, listed in its `## Appendix`).

## Project

- [facts](facts.md) — environment, pi/tmux setup, paths, models, thinker knobs.
- [decisions](decisions.md) — dated what+why: thinker architecture, tmux pane UX, memory system, task layer, git workflow (main = baseline; merges only with explicit permission); limits raised 2026-11-05 (index 120 lines/12KB).
- [pitfalls](pitfalls.md) — GGUF colon in model ID, auth inheritance, tmux mouse, pane delivery, `.pi/thinker/` is live runtime state.
- [pi-interactive-subagents](findings/2026-11-04-pi-interactive-subagents.md) — how amosblomqvist/pi-config works; what's ported into think.ts and what remains.
- [memory system design](findings/2026-11-04-memory-system-design.md) — spec for this store: layout (incl. tasks/), read/write protocol, accuracy invariants, task layer, usage; review outcomes 2026-11-05 (generated index, refined enforcement, final spec pins); future-improvement backlog (recursive dir-cache "skeletonising" idea).

## Tasks

- [memory-mvp](tasks/memory-mvp.md) — active. Skeleton (pinned constants + hook registrations + SKILL.md stub) created 2026-11-05, verified loadable; spec pins 1–6 finalized after second opinions (no open conflicts); build plan cites final pins; artifacts incl. spec-pins answers in `tasks/memory-mvp/`, see appendix.
