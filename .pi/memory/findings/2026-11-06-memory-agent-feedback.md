---
description: Another model's agent-experience feedback on the memory system, with verdicts and an implementation order
---
# memory system: agent-experience feedback

Source: feedback from another model (2026-11-06) plus the assistant's assessment. Nothing here is implemented yet; do it on the `memory` branch as its own task.

## What worked (per the model)
Auto-injected index (no INDEX.md read), clear anti-bloat criteria, trust rules, kind-by-location routing.

## Feedback and verdicts
1. **Write constraints live only in SKILL.md; prompt only softly says read it.** Valid. Fix: the guard blocks the first store write per session until SKILL.md was read (message: "read SKILL.md first"); plus a ~3-line frontmatter/lifecycle cheat-sheet in the injected prompt (keep tiny, paid every turn). Check first whether the existing skill-read gate already covers this.
2. **"Supersede, don't delete" (SKILL.md) vs "overwrite on change" (facts.md header, SKILL.md table).** Valid wording conflict. Rule to adopt: `facts.md` overwrites in place (history lives in decisions.md); all else supersedes. One-line SKILL.md edit: "except facts.md".
3. **Durable context outside the store (e.g. a loose `important_context.txt`) is invisible to the injected prompt.** Valid. Short term: user tells the agent to distill it into memory. Longer term: `/memory import <file>` (agent distills into the right entry, original moved to a sources dir or deleted); or an injected warning "unreviewed context file: X" for loose root `*.txt`/`*.md` not on an allowlist. Do not auto-index raw files (bypasses anti-bloat/kind routing).
4. **Empty `findings/` and `tasks/` dirs absent from the index.** Minor; show a "(none yet)" line per dir (~2 lines).
5. **No usage feedback vs the 120-line/12KB budget.** Cheap; add one line like `index 41/120 lines, 3.1/12 KB`.
6. **Backlog not tracked as `tasks/<slug>.md`, so no status/updated in the index.** Partly valid: seed task files only for backlog items actually planned, not all of them. Needs a `backlog` task status (lint currently allows only `active|done`, `ext/memory/index.ts` task-status check) or another convention; see finding `2026-11-06-backlog.md`.

## Suggested implementation order
(a) skill-read-before-write guard + cheat-sheet; (b) facts/supersede wording fix; (c) budget usage line + "(none yet)" dirs; (d) `/memory import` or loose-file warning; (e) backlog status (item 6).
