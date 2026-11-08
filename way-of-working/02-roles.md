# Roles — Who Does What

Three actors. Each has a small, clear job.

## You (user)

1. **State the goal + constraints** — one prompt per effort
2. **Answer questions** — don't review prose; answer forks
3. **Approve at 3 checkpoints** — spec confirmation, plan approval, exit permission
4. **Unblock** — answer the question when an item is BLOCKED
5. **Say "merge"** — explicit permission to merge to `main`

That's the whole job. Everything else is handled.

## Agent (LLM)

- Bootstrap workspace (dir, branch, AGENTS, memory registration)
- Gather requirements (Q&A → R-IDs with provenance)
- Write spec + plan (WI-IDs, build order, dependencies)
- Per-WI loop: Research → Decide → Implement → Review → Done
- **Keep going** — never idle on a blocker; park and continue
- Maintain `NOTES.md` (append-only) + `HANDOFF.md` (always current)
- Promote to memory at effort end

## Code (deterministic enforcement)

| Layer | Catches |
|---|---|
| **Guard** | Writes outside sandbox, bash side-effects, global state changes |
| **Lint** | ID format, reference integrity (WI→R), append-only violations, HANDOFF staleness |
| **Hook** | Commit must reference WI-ID; no merge to `main` without permission |
| **Gate** | Checkpoints (spec, plan, exit) — agent cannot proceed until approved |
| **Counter** | Research budget ≤5 tool calls per item |
| **Runner** | Tests: run + report pass/fail |

**Rule:** deterministic things are enforced in code; LLM judgment is minimised and contained. The agent proposes; code validates.
