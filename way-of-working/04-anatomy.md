# Anatomy of a Workspace

What a workspace looks like mid-effort. Each file shown with a realistic snippet.

## Directory structure

```
workspace/
  spec.md            # Canonical design (goal at top)
  plan.md            # WI-IDs in build order
  NOTES.md           # Append-only log (F-IDs, D-IDs)
  HANDOFF.md         # Always-current snapshot
  AGENTS.md          # Workspace rules (overrides global)
  scratch/           # Gitignored: test artifacts, fixtures
```

## spec.md (excerpt)

```markdown
# Goal
Build a memory librarian extension for Pi coding agents.

## Requirements
- **R-001** [user] Memory store must support backlog/active/done task statuses
- **R-002** [user] Agent must not write to main memory during an active effort
- **R-003** [agent] Findings must be tagged VERIFIED or UNVERIFIED

## Design
(spec sections reference R-IDs they implement)
```

## plan.md (excerpt)

```markdown
# Build Order
| # | WI-ID | Description           | Deps          | R-IDs          |
|---|-------|-----------------------|---------------|----------------|
| 1 | WI-001 | Memory store schema   | —             | R-001          |
| 2 | WI-002 | Task CRUD             | WI-001        | R-001          |
| 3 | WI-003 | Isolation guard       | WI-001        | R-002          |
| 4 | WI-004 | Lint + ID validation  | WI-001, WI-002 | R-001, R-003  |
```

## NOTES.md (excerpt)

```markdown
# NOTES

## F-001 [agent] VERIFIED
`memory_update` rejects writes when task status is `active` and target is main store.
Source: test output 2026-11-07.

## D-001 [agent] DECIDED
Use append-only JSONL for NOTES.md (not structured DB).
Rationale: simpler than SQLite for this scale; git handles history.

## D-000 [agent] SUPERSEDED (by D-001)
Use SQLite for NOTES.md.
```

## HANDOFF.md (excerpt)

```markdown
# HANDOFF

## Active item
WI-004: Lint + ID validation

## Phase
Research (2/5 calls used)

## Findings (verbatim)
F-001: `memory_update` rejects writes when task status is `active`...

## Next step
Implement ID format validator for R-IDs, F-IDs, D-IDs, WI-IDs.

## Blockers
None.
```

## AGENTS.md (workspace, excerpt)

```markdown
# Workspace Rules

## Sandbox
- All writes stay in `workspace/`
- `scratch/` is gitignored

## Memory
- Main memory is read-only during this effort
- All notes go to `NOTES.md`

## Overrides
- (any global rules overridden here)
```
