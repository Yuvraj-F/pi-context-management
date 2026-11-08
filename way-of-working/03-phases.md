# Phase Cards

Each card: **Input → Output → Exit criteria → Who does what → Artifacts**

## Bootstrap

- **Input:** Goal + constraints (one prompt)
- **Output:** Workspace dir, git branch, AGENTS.md (global + workspace), memory task registered
- **Exit:** Workspace exists; memory task is `active`
- **Agent:** Creates everything
- **Code:** Guards write paths; memory system enforces task status
- **Artifacts:** `workspace/`, branch, `AGENTS.md`, memory task

## Requirements

- **Input:** User Q&A (one question at a time)
- **Output:** `requirements.md` — every requirement has an R-ID + provenance tag
- **Exit:** All requirements gathered; spec confirmation checkpoint passed
- **Agent:** Asks questions, records R-IDs, writes domain model / user stories / NFRs
- **Code:** Lint validates R-ID format + provenance tags
- **Artifacts:** `requirements.md` (or spec section)

## Spec + Plan

- **Input:** Requirements, domain model
- **Output:** `spec.md` (canonical), `plan.md` (WI-IDs in build order)
- **Exit:** Plan approval checkpoint passed; dependency scan clean
- **Agent:** Writes spec, decomposes into WIs, orders them, consistency pass
- **Code:** Lint checks: every dependency points to earlier position; WI→R references exist
- **Artifacts:** `spec.md`, `plan.md`, NOTES entries for consistency fixes

## Work Item Loop (repeat per WI, in build order)

### Research
- **Input:** Active WI + spec sections
- **Output:** F-IDs in NOTES.md (≤5 tool calls)
- **Exit:** All findings recorded with status
- **Agent:** Researches, records findings
- **Code:** Budget counter (≤5); lint validates F-ID format + status
- **Artifacts:** NOTES.md entries

### Decision
- **Input:** Findings from research
- **Output:** DECIDED sub-item + one-line rationale
- **Exit:** Decision recorded; old decisions SUPERSEDED (never deleted)
- **Agent:** Makes the choice
- **Code:** Lint validates D-ID format
- **Artifacts:** NOTES.md entries

### Implement
- **Input:** Decision + plan
- **Output:** Code + tests
- **Exit:** Tests pass
- **Agent:** Writes code + tests
- **Code:** Runs tests; reports pass/fail
- **Artifacts:** Source files, test files

### Review
- **Input:** Implementation + spec sections + R-IDs
- **Output:** Review notes (which tests passed, which R-IDs satisfied)
- **Exit:** Implementation satisfies spec + requirements
- **Agent:** Checks implementation against spec
- **Code:** Verifies cited R-IDs/spec sections exist; test execution
- **Artifacts:** NOTES.md entries

### Done
- **Input:** Review passed
- **Output:** NOTES entry, HANDOFF updated, commit
- **Exit:** Memory task marked done; commit references WI-ID
- **Agent:** Appends NOTES, updates HANDOFF, commits
- **Code:** Hook validates commit message; memory system enforces status
- **Artifacts:** NOTES.md, HANDOFF.md, git commit

## Exit

- **Input:** All WIs done
- **Output:** Promoted memory, merged branch
- **Exit:** `main` updated (explicit permission)
- **Agent:** Promotes durable knowledge to memory
- **Code:** Gate blocks merge without permission; hook validates
- **Artifacts:** Memory store updates, git merge
