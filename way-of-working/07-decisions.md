# Decision Table — When Do You Need to Act?

Four moments require your response. Everything else is handled.

| # | When | What you see | What happens if you don't act |
|---|---|---|---|
| 1 | **Spec confirmation** | Draft spec + requirements (R-IDs). "Does this match what you asked for?" | Agent waits. No work starts until confirmed. |
| 2 | **Plan approval** | Work items, build order, dependencies, any open confirmations. "Is this the right decomposition?" | Agent waits. No implementation starts until approved. |
| 3 | **BLOCKED report** | The blocker + the specific question that needs answering. | Agent parks the item, continues with the next unblocked WI. Nothing stalls. |
| 4 | **Exit permission** | Summary of completed work. "Ready to promote + merge to `main`?" | Agent waits. Work stays on the branch until you say merge. |

## What you never have to do

- Review prose or validate formatting (code does that)
- Track status (memory system + HANDOFF.md do that)
- Narrate state for a new session (HANDOFF.md is always current)
- Decide implementation details (agent decides; you only answer forks)
- Unblock idle agents (BLOCKED items are parked, not waited on)
