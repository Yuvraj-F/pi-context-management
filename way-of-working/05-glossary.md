# ID & Provenance Glossary

## ID Types

| ID | Name | Where it lives | Assigned by | Status lifecycle | Provenance tag |
|---|---|---|---|---|---|
| **R-ID** | Requirement | `requirements.md` / spec | Agent + user (Q&A) | Fixed after spec confirmation | `[user]` or `[agent]` |
| **F-ID** | Finding | `NOTES.md` | Agent | `UNVERIFIED` → `VERIFIED` / `REJECTED` | `[user]` / `[agent]` / `[inferred]` |
| **D-ID** | Decision | `NOTES.md` | Agent | `DECIDED` → `SUPERSEDED` | `[user]` / `[agent]` |
| **WI-ID** | Work Item | `plan.md` | Agent | `active` → `done` | — |
| **BI-ID** | Backlog Item *(later)* | `tasks/` (memory) | Agent | `backlog` → `active` → `done` | — |

## Provenance Tags

Every requirement, finding, and decision carries a tag:
- `[user]` — came from the user (Q&A answer, explicit instruction)
- `[agent]` — agent's own reasoning or investigation
- `[inferred]` — derived from context, not directly stated

## Provenance Chain (later extension)

```
R-ID (requirement, provenance-tagged)          ← starting point
  ← spec sections reference the R-IDs they implement
  ← backlog items (BI-IDs) reference the R-IDs they deliver
  ← work items (WI) tie to exactly one BI and inherit its R-IDs
```

**NOTES.md / HANDOFF.md are excluded** from the chain — they are purely for the agent, at its discretion.

First pass: `R-ID → spec → WI`. Later: `R-ID → spec → BI → WI`.

## Status Rules

| Status | Meaning |
|---|---|
| **VERIFIED** | Confirmed by command output, direct reading, or passing test. Only VERIFIED findings are settled. |
| **UNVERIFIED** | Reasoning only; must be checked once, then marked VERIFIED or REJECTED. |
| **REJECTED** | Contradicted; never re-research. |
| **SUPERSEDED** | Replaced by a newer entry; never deleted. |
| **BLOCKED** | Research gap prevents a decision; item is parked, agent moves on. |
