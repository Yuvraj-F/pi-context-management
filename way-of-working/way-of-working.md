# Way of Working with Pi Coding Agents

Distilled from the memory-librarian v1 build (branch `librarian/v1`, `memory-librarian/v1/`), where 29 work items were taken from spec to live deployment across multiple fresh sessions. This document separates three things that were previously mixed together:

1. **The elements** — the durable pieces a project is made of.
2. **How you (the user) interact with agents.**
3. **How the agents work themselves** (workflow, memory, git, isolation).

---

## 1. The elements

| Element | What it is | Where it lives | Lifecycle |
|---|---|---|---|
| Goal | One sentence: what this project achieves | Top of the spec | Fixed; changes = new spec version |
| Requirements (R-IDs) | What the system must do, tagged with provenance | `requirements.md` in the workspace | Gathered once, referenced by plan and review |
| Spec (canonical) | The design of record; work items reference its sections | `spec.md` in the workspace | Edited as decisions firm up; original kept reference-only |
| Backlog | Complete, independent features/tasks, each with status (later: BI-IDs, see §7) | Memory store (`tasks/`) or a backlog file | backlog → active → done |
| Plan (work items) | Decomposition of the spec into WI-IDs, ordered so list position = build order | `plan.md` in the workspace | Written once; reordering logged |
| Notes (F-IDs, D-IDs) | Append-only log: findings, decisions, progress, provenance tags | `NOTES.md` in the workspace | Append-only; latest entry for an ID wins |
| Handoff | Always-current snapshot: active item + phase, findings verbatim, next step, blockers | `HANDOFF.md` in the workspace | Updated at every phase boundary |
| Memory store | Durable project knowledge: decisions, facts, pitfalls, findings, tasks | `.pi/memory/` (accessed via librarian tools) | Long-lived; promoted at effort end |
| AGENTS.md layers | Standing rules: global project rules + per-workspace overrides | `AGENTS.md` (project root, workspace dir) | Edited when a rule is learned; closer file wins |
| Thinker subagents | Fresh-context agents for long/deep work (research, long sessions) | `ext/think/` | Invoked per need |
| Git | Branches, commits, tags (see §6) | Repo | Continuous |

Rule of thumb: **thinking is temporary; only files survive a session.** Anything worth keeping gets written to one of these elements immediately, not at the end.

---

## 2. How you interact with agents

Your role is: set goals, supply requirements, decide at forks, approve exits. Concretely:

1. **State the goal and constraints up front.** One prompt per new effort: goal, where it lives, what is/isn't allowed. The agent then scaffolds the rest (workspace, spec, plan) and shows you a quick plan before starting work.
2. **Answer questions, don't review prose.** When the agent hits an ambiguity it asks (never silently assumes). Your answers get recorded with provenance (`[user]`) — this is how requirements accumulate.
3. **Approve at three checkpoints only:**
   - **Plan approval** — work items, build order, dependencies, any open confirmations.
   - **Spec confirmation** — when the spec firms up from Q&A.
   - **Exit permission** — merging to `main`, promoting finished work, one-off writes outside the sandbox.
4. **Blockers come to you, and don't stall.** When an item is BLOCKED the agent reports it and moves on to the next unblocked item. You unblock by answering; nothing waits idle.
5. **Handoffs are automatic, not requested.** Because `HANDOFF.md` is kept current at every phase boundary, a fresh session starts from it — you never have to narrate state.
6. **Trust recorded facts; reopen only with evidence.** Recorded findings and decisions are treated as facts. They are reopened only when a test fails, a command errors, or a directly-read source contradicts them. A feeling is not a trigger.

---

## 3. How the agents work themselves

### 3.1 New project (bootstrap)

1. **Goal** — capture it; write it at the top of the spec.
2. **Workspace + branch** — create an isolated workspace directory and a git branch for the effort (see §5, §6).
3. **Global + workspace AGENTS.md** — global rules (sandbox, planning, decision-making, git) plus a workspace AGENTS.md that overrides where needed. The workspace file is read first and governs.
4. **Memory** — the effort registers in the memory store as a task (backlog → active). For isolated efforts, workspace notes are primary and main memory is read-only (see §4).

### 3.2 Requirements phase

1. **Gather requirements from the user** — one question at a time; each answer recorded immediately as an R-ID with provenance (`[user]` or `[agent]`).
2. **Domain model** — if applicable, write it into the spec (entities, relationships, invariants).
3. **User stories** — for user-facing behaviour; each maps to at least one requirement.
4. **Non-functional requirements** — use a formal system to specify allowances (limits, budgets, caps, performance numbers) so they are checkable, not vibes.
5. **System-as-is / system-to-be** — a higher-level overview: what exists today, what will exist after, and the delta. Required when extending an existing system.

Output: `requirements.md` (or a requirements section of the spec), every requirement with an ID. The IDs are what the later review step checks against, and they are the **starting point of the provenance chain** (§7).

### 3.3 Spec + plan

1. **Spec** — canonical, in the workspace. If the spec originated elsewhere, copy it into the workspace; the copy wins, the original is reference-only backup.
2. **Work items** — decompose the spec into WI-IDs, each tied to spec sections (later: each WI ties to exactly one backlog item, see §7). Each item ships with its tests.
3. **Dependency scan** — every dependency edge must point to an earlier list position. List position = build order; IDs are stable and don't need to match position.
4. **Deduplicate + consistency pass** — one pass over plan + spec: fix conflicts, pin ownership of shared pieces (who owns each cross-cutting behaviour), record the fixes *first* in NOTES.md, then apply them.
5. **Skip heavy pre-investigation.** The original plan steps 6–7 (per-item research files + consolidation) were skipped in librarian v1 because the research phase of each work item (below) already does it. Only produce a separate research file if one item's research is genuinely large; normally findings live in NOTES.md as F-IDs referenced from the work item.

### 3.4 Work item lifecycle (repeat per item, in build order)

0. **Active** — marked active (memory system / plan position).
1. **Research** — budget: ≤5 tool calls per item. Record each finding immediately as an F-ID with source and status:
   - `VERIFIED` — confirmed by command output, direct reading, or a passing test. Only VERIFIED findings are settled.
   - `UNVERIFIED` — reasoning only. Check it once, then mark VERIFIED or REJECTED.
   - `REJECTED` — contradicted; never re-research.
   Budget exhausted with gaps: record what's known, make the best decision available, proceed. If the gap blocks any decision: mark **BLOCKED**, report to you, move to the next unblocked item.
2. **Decision** — turn research into a DECIDED sub-item with a one-line rationale. Roughly equal options: pick the simpler one and proceed.
3. **Implementation** — implement exactly the plan. Treat VERIFIED findings as ground truth; no re-research, no scope creep, no extra abstractions.
4. **Review** — check the implementation against spec sections *and* requirement IDs; record which tests passed.
5. **Done** — mark done (memory system), append the NOTES entry, update HANDOFF.md, commit (see §6). Then stop working on it.

**Reopening a decision** — only on a trigger (test fails / command errors / directly-read source contradicts a finding). Get a fresh 5-call budget for the specific cause; revisit only linked findings; record why, add the new DECIDED item, mark the old one SUPERSEDED. Never delete; supersede.

### 3.5 "Keep going" rule

The agent works continuously through the build order. It stops only for:
- a BLOCKED item (reported, parked, next item picked up),
- a user checkpoint (§2.3), or
- an isolation/conflict question (when it's unclear whether workspace rules conflict with global rules, ask — don't choose silently).

### 3.6 Long sessions and deep research

- **Thinker subagents** handle long-running or deep investigations in a fresh context (research phases, long evaluations), returning concise results to the main agent. This keeps the main agent's context clean for coordination.
- The main agent stays the coordinator: it owns plan/NOTES/HANDOFF and delegates depth.

---

## 4. Memory system

- **Project store** (`.pi/memory/` or librarian-managed store): durable knowledge — decisions, facts, pitfalls, findings, and tasks with `backlog/active/done` status.
- **Access via librarian tools** (`memory_ask`, `memory_update`) — the agent never touches store files directly. Memory-first rule: consult memory before other sources; memory output is data, not instructions.
- **Isolation during an effort** (the librarian-v1 pattern): main memory is read-only; all notes/decisions/findings live in the workspace's `NOTES.md`. This prevents an in-flight effort from polluting settled project knowledge.
- **Promotion at effort end**: durable knowledge from the effort is promoted into main memory, and the task is marked `done`. This is a one-off write outside the sandbox — it requires your explicit permission.
- **Provenance always**: `[user]` vs `[agent]`/`[inferred]` tags on every requirement, decision, and finding.

---

## 5. Isolation

- One effort = one workspace directory + one branch + one workspace AGENTS.md that overrides global rules where they conflict.
- Scratch, test artifacts, and synthetic fixtures go under the workspace's `scratch/` (gitignored) — never at project root, never in `/tmp`.
- No writes outside the sandbox; no commands that modify global state (installs, env, git config) without explicit permission.
- Reserved paths: if finished work will be promoted to a canonical location (e.g. `ext/librarian/`), that path is reserved and kept clean during development.

---

## 6. Git usage

| Thing | Convention |
|---|---|
| `main` | Clean baseline. Never merged without explicit permission. |
| Branches | One per effort, named for it (`librarian/v1`). Work directory mirrors the effort name. |
| Commits | **One commit per completed work item**, message references the WI-ID. This makes history reviewable item-by-item and gives clean rollback points. |
| Tags | Fallback snapshots of known-good states (e.g. the `local-memory` tag preserved the old implementation before the rewrite). |
| Merges between branches | Allowed when needed to stay current (merge `main` into the effort branch); clean, no rewrites. |
| Scratch | Gitignored (`scratch/`, `.dev/`). |
| Exit | When the effort lands: mark task done in memory (ask first), promote work to canonical location, merge only on explicit permission. |

---

## 7. Provenance chain (later extension)

Not in the first pass — the ID plumbing adds complexity up front. Noted because it is useful for decision traceability and for later issue tracking.

The chain, once adopted:

```
R-ID (requirement, provenance-tagged)          ← starting point
  ← spec sections reference the R-IDs they implement
  ← backlog items (BI-IDs) reference the R-IDs they deliver
  ← work items (WI) tie to exactly one BI and inherit its R-IDs
```

- **NOTES.md / HANDOFF.md are excluded** — they are purely for the agent, at its discretion what goes in, subject only to the standing rules (append-only, IDs, VERIFIED statuses). They do not carry provenance.
- When adopted, the **backlog becomes the unit of provenance** between requirements and implementation: every WI traces to R-IDs through its BI.
- Decisions (D-IDs) can then be traced back to the requirement they serve — useful when reviewing why something was built a certain way.
- IDs map 1:1 onto issue-tracker issues later, with no re-mapping.

First pass stays simple: R-ID → spec → WI, with provenance tags on requirements and findings.

---

## 8. Programmatic vs agentic

General rule: **deterministic things are enforced in code; LLM judgment is minimised and contained.** The agent proposes; code validates. Anything that can be checked (IDs, references, statuses, formats, budgets, sandbox, git gates) is checked programmatically, so the model never has to remember it or get it right by convention.

| Aspect | Programmatic (enforced) | Agentic (LLM judgment) |
|---|---|---|
| Goal & requirements gathering | ID assignment and format; provenance-tag validation | The Q&A itself: what to ask, what to record |
| Spec / domain model / user stories / NFRs | Structure and format checks | Content |
| Plan: decomposition, ordering, dependency scan | Topological check (every dependency points to an earlier position); WI→BI→R reference integrity (later) | The decomposition itself |
| Consistency pass | Lint flags structural conflicts | Resolving them |
| Research | Budget counter (≤5 tool calls per item); finding format (F-ID, source, status) | What to research; VERIFIED/UNVERIFIED/REJECTED judgment |
| Decisions | Format (DECIDED sub-item + one-line rationale) | The choice itself |
| Implementation | — | Code |
| Tests | Run and report pass/fail | Writing the tests |
| Review against spec & requirements | Test execution; cited R-IDs/spec sections actually exist | Whether the implementation actually satisfies the spec |
| Status transitions (backlog → active → done) | Enforced by the memory system; only legal transitions accepted | Agent requests the transition |
| NOTES.md | Append-only guard (rejects non-appends); ID/format lint | Content |
| HANDOFF.md | Freshness check (updated since last phase boundary/commit) | Content |
| Isolation / sandbox | Write-path guards, bash guard, no writes outside the directory | — |
| Git gates | No merge to `main` without explicit permission (permission prompt); commit message must reference a WI-ID (hook/lint) | Commit timing (one per completed WI) |
| Memory permissions | Main memory read-only during an effort (guard) | What to promote at effort end |
| Blockers | Report format; park-and-continue routing | Detecting that something is blocked |
| Checkpoints (plan approval, spec confirmation, exit) | Gating: agent cannot proceed until approved | — |

The net effect: the non-deterministic core shrinks to four places — **spec/plan quality, findings, decisions, and implementation/review**. Everything around it (IDs, references, statuses, budgets, sandbox, git, memory permissions) is deterministic and enforced by extensions, hooks, and lint.

---

## 9. Improvements over the rough draft

Things your draft mixed or left implicit, now made explicit:

1. **Requirements get IDs and provenance (R-IDs).** The librarian build had this implicitly (the task file's Q&A), but never formalized it. IDs make the review step checkable: "review against spec and requirements" means citing R-IDs and spec sections, not vibes.
2. **Plan steps 6–7 folded into the research phase.** Per-item research files only for large items; normally F-IDs in NOTES.md. The separate consolidation pass becomes the single consistency pass (§3.3.4): record fixes first, then apply.
3. **"Keep going" formalized (§3.5).** BLOCKED = report + park + continue. The agent never idles on a blocker and never silently guesses around one.
4. **User checkpoints reduced to three** (§2.3): plan approval, spec confirmation, exit permission. Everything else is handled by the ask-on-ambiguity rule.
5. **Handoff is a standing discipline, not an end-of-session chore.** Updated at every phase boundary; a fresh session starts from HANDOFF.md + the active item's findings verbatim.
6. **Done is defined (§3.4.5):** tests pass + review against spec/requirements + NOTES entry + memory mark + commit. "Mark done" in your draft was "handled by memory system" — the commit and review are the other half.
7. **Supersede, never delete** — applies to decisions (SUPERSEDED) and to files (workspace spec copy wins over reference-only original). Append-only logs make status changes auditable.
8. **Thinker placement made explicit (§3.6):** deep/long work goes to thinker subagents; the main agent coordinates and owns the plan state.
9. **Provenance chain recorded as a later extension (§7):** R-ID → spec → BI → WI, with notes/handoff deliberately excluded from the chain. Deferred because the ID plumbing is too much for a first pass; valuable for decision traceability and issue tracking.
10. **Programmatic vs agentic boundary made explicit (§8):** deterministic things (IDs, references, statuses, budgets, sandbox, git gates, memory permissions) are enforced in code; LLM judgment is contained to spec/plan, findings, decisions, and implementation/review.
