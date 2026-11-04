# Second-opinion review: memory system for a terminal coding agent

You are reviewing a memory system design before implementation. The store already exists and is populated; what's being built is the **discovery + enforcement layer** (an MVP defined below). Give a candid design review: prioritized risks, concrete recommendations, and a clear verdict on what to change before implementation.

## 1. Context: the runtime

**pi** is a terminal coding agent (a Claude Code analog): an LLM agent that loops over tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), renders a TUI, persists each session as a JSONL file, and performs **compaction** when context fills up (older messages get summarized; everything below the cut is lossy). A memory system must therefore survive *below* the compaction line.

Relevant primitives:

- **Extensions** — TypeScript files in `.pi/extensions/`. Can register tools and custom commands, hook lifecycle events, render UI widgets, and inject **system-prompt sections**. Pi diffs section contents, so re-patching a section only when it *changes* is prompt-cache-safe.
  - `before_agent_start` — inject a message into the conversation, or patch system-prompt sections (natural "auto-recall" point).
  - `tool_call` — inspect a tool call (name + args) before execution; can block it with an error.
  - `turn_end` / `session_before_compact` — the latter receives the exact messages about to be summarized and can supply a custom summary.
  - `pi.appendEntry()` — persist data into the session JSONL *without* entering LLM context. `pi.sendMessage()` (custom type) *does* enter context.
- **Skills** — a directory containing `SKILL.md` with frontmatter `name` + `description`. Name + description are always in the system prompt; the full body is loaded on demand when the agent consults it (lazy loading). Force-loadable via `/skill:name`.
- **Tools** — `pi.registerTool(name, jsonSchema, handler)`; declared in the prompt only while active. `defaultActive: false` + a `tool_search` mechanism makes tools lazily discoverable.
- **Cheap models** — a model registry/classifier lets background work (e.g. "is this memory-worthy?") be routed to a small model.

Design stance: **short-term memory = the model's context** (no separate mechanism). **Long-term memory = a file store** the agent consults and writes. The hard problems are (a) the agent *knowing* the store exists, and (b) a **strict, cheap protocol** for reading and writing it.

## 2. The store (already built and populated)

Location: `.pi/memory/` (project scope). A global scope `~/.pi/memory/` with identical shape is designed but not created.

**Layout:**

| File | Convention |
|---|---|
| `INDEX.md` | The only file always read. Hard budget ~40–50 lines. One line per entry: `[name](path) — one-line description of current contents.` |
| `facts.md` | Current truths. **Overwrite** on change. |
| `decisions.md` | Append-only. Dated. What + why. |
| `pitfalls.md` | Append-only. Symptom/cause/fix, 1–3 lines each. |
| `findings/<date>-<topic>.md` | Atomic research/design notes (cheap inbox). |
| `tasks/<slug>.md` | One file per active subgoal (working-memory tier). |

**Read protocol (strict):**
1. Read `INDEX.md` (both scopes if both exist).
2. Select entries from headings + one-line descriptions only.
3. Read *only* those paths; target headings for subsections (never whole-file reads of non-index memory files).
4. No relevant entry → stop. Never bulk-read memory.

Cost per memory op: 1 small index read + N targeted reads. The index *is* the cheap layer of long-term memory.

**Write protocol (strict):**
1. Read `INDEX.md`.
2. Read the candidate section(s).
3. Fits existing → update/append/supersede **in place**. *Supersede, don't delete* (mark stale facts `superseded (date, see X)` or rewrite the line) — this keeps the index permanently accurate.
4. No fit → create a new section/subsection following the conventions, then write.
5. **Always** rewrite the index line(s) touched. Budget check: over budget → split/archive first.

**Accuracy invariants:**
- Index entry name == the H1 heading in the target file (drift-proof by construction).
- Index description = what is there *now*; rewritten on each write.
- Max 2 levels under the index (index → section file → H2 subsections, read via heading search).
- Archive rollup: many findings/tasks → one index line (`[archive](archive/YYYY-MM.md)`).
- Cheap verification (planned): a lint checks index paths exist, entry name == H1, no orphan store files, budget OK.

**Write criteria (anti-bloat):** durable knowledge only — decisions + rationale, resolved bugs + root cause, stable facts, user preferences. Never: session-transient state, anything derivable from the repo, speculation.

**Task layer (working-memory tier, task lifetime):** `tasks/<slug>.md` per subgoal, same store, same protocol.
- Shape: `status: active|done`, `goal`, then **State/Next steps** (overwritten per session, never appended), **Findings/Decisions** (append, dated), **Deferred**, **Open questions**.
- Lifecycle: start (subgoal → file + index entry) → work (task knowledge goes here, not `findings/`) → resume (index → task file, one read) → complete (`status: done`, distill into curated sections, State becomes a one-paragraph recap). ~80 lines is the distill trigger, not a hard cap.
- Index: entries under `## Tasks` in `INDEX.md`, one line each, **status visible at index level**. Roll up ~10 done tasks into one archive line.
- Boundary rule: *task* = in progress, has goal + next steps · *finding* = knowledge with no active effort · *curated* = true regardless of task. Test: "will this matter outside this task?" yes → curated; no → task file.
- Deliberate choice: **no separate task index** — a second index doubles the accuracy surface and the retrieval paths. Tasks are a *kind* of entry.

**Current state:** store is populated from real project history (protocol currently prose-only, living inside `INDEX.md` — the index currently doubles as the protocol document; that separation is part of the MVP). No skill, no extension, no code enforcement yet. Example of the index as it stands:

```markdown
# Memory Index

Protocol (strict):
- READ: read this index first → pick entries from headings + one-line descriptions only → read just those paths (target headings for subsections) → no relevant entry, stop. Never bulk-read memory.
- WRITE: read this index first → read the candidate section(s) → fits: update in place (supersede, don't delete) → no fit: add section/subsection per conventions, then rewrite the touched index line(s). Index must stay ≤50 lines and describe contents accurately.
- CONVENTIONS: facts = current truths, overwrite on change · decisions = append-only, dated, what+why · pitfalls = append-only, symptom/cause/fix · findings/ = one timestamped file per research topic · tasks/ = one file per subgoal (status, State overwrites).

## Project

- [facts](facts.md) — environment, pi/tmux setup, paths, models, thinker knobs.
- [decisions](decisions.md) — dated what+why: thinker architecture, tmux pane UX, memory system, task layer.
- [pitfalls](pitfalls.md) — GGUF colon in model ID, auth inheritance, tmux mouse, pane delivery.
- [pi-interactive-subagents](findings/2026-11-04-pi-interactive-subagents.md) — how a reference repo works; what's ported and what remains.
- [memory system design](findings/2026-11-04-memory-system-design.md) — spec for this store: layout (incl. tasks/), read/write protocol, accuracy invariants, task layer.

## Tasks

- [memory-mvp](tasks/memory-mvp.md) — active. skill+extension per defined MVP; task layer spec, deferred engine work.
```

(The content areas are project-specific — tmux/thinker environment facts — and are incidental to the design review. The *shape* is what's being evaluated: a real store, ~18-line index, every entry name matching the target file's H1.)

## 3. The MVP to implement

### A. Skill: `.pi/skills/memory/SKILL.md` — discovery + protocol

- Frontmatter `name: memory`, description = what the store is + when it applies ("Consult before answering questions about prior decisions, facts, or resolved bugs; use when saving durable knowledge: decisions+rationale, resolved bugs, stable facts, user preferences.").
- Body: the strict read protocol, write protocol, task conventions, and anti-bloat criteria — **moved out of `INDEX.md`**, so the index stays a pure index (skill = protocol, index = data).
- Force-loadable via `/skill:memory`.

### B. Extension: `.pi/extensions/memory.ts` — code enforcement

1. **Always-visible index.** `before_agent_start` → inject current `INDEX.md` content as a system-prompt section (cache-safe: section patched only when the index changes). The read protocol becomes "index is already in context → read only the selected files." This kills the read-side problem: the model can't fail to *know* the store exists or what's in it.
2. **Write guard.** `tool_call` hook on `write`/`edit` targeting `.pi/memory/**`: block if the resulting index would exceed the ≤50-line budget; block creating a store file without a matching index entry (the entry must exist or be created in the same turn).
3. **Drift lint.** On `turn_end` for any turn that wrote the store: verify every index path exists, entry name == H1, no orphan store files, budget OK. Surface failures as a warning/notification — *post-hoc, warn don't block*. Plain string checks, no classifier.
4. **`/memory` command.** Manual: index status + run lint on demand.
5. **Task lint** (folded in): task entries must carry `status:`; flag/roll-up ~10 done tasks.

**Enforcement split:** code enforces the *mechanically checkable* parts — index budget, no unindexed files, drift detection, index always visible. Model discretion (via skill text) keeps the judgment calls: selecting relevant entries, in-place update vs. new subsection, supersede-don't-delete, "description = what is there now", anti-bloat criteria.

**Known limitation, accepted:** the write guard sees `write`/`edit` tool calls only; `bash`-driven writes to the store are undetectable.

### C. Out of scope for MVP (deferred, deliberately)

- **Auto-recall:** injecting relevant *entries* (not just the index) in `before_agent_start`.
- **Auto-capture:** distilling durable facts at `session_before_compact`, folding them into the compaction summary.
- **Cheap-model classification** of memory-worthy facts (small-model routing).
- **BM25/embeddings** search once grep-level retrieval stops being enough.
- **Global scope** `~/.pi/memory/` (designed, store not created).
- **Compaction nudge:** warn if an active task file wasn't updated this session.
- **Thinker integration:** subagent child seeded with "read `tasks/X.md` first" and expected to update the active task file (generalizes the existing handoff-note mechanism).

## 4. What I want from you

1. **Verdict up front:** is this sound, and what would you change before implementation? Be specific.
2. **Index-first scheme:** is a heading + one-line-description index the right retrieval layer at this scale (a handful of entries per project, maybe dozens over time)? What fails first — index bloat, index drift, description quality, or the model not following the protocol?
3. **Protocol adherence:** with the index always injected + protocol in a skill, what are the residual ways the model violates the strict read/write protocol? Is enforcement worth going further (e.g., flag/block reads of store files not selected from the index; require an index-read before first memory write), and where's the right line between code enforcement and model discretion?
4. **Accuracy invariants:** entry-name == H1 + budget + post-hoc lint — sufficient? Is semantic drift in the *descriptions* (name matches, description misleads) a real risk at this scale, and what's the cheapest reliable check?
5. **Task layer:** is mixing `tasks/` into the same index right (we chose single index deliberately)? Lifecycle risks — tasks never closed, State overwritten and lost, active task outgrowing one file?
6. **Cost/UX of the always-injected index:** what's a sensible size cap? Is "inject the whole index always" the right call vs. injecting only when memory seems relevant — and how would an extension even decide that cheaply?
7. **What's missing** from the MVP: dedup/conflict resolution, provenance, multi-agent (or multi-session) concurrent writes, session-vs-project scoping, anything else you see?
8. **Alternatives at this scale:** is there a clearly better representation than flat markdown (structured JSON, SQLite/SQLite-vec, per-file frontmatter)? What threshold or symptom should trigger graduating away from this design?

Keep the answer focused: a prioritized list of risks with concrete fixes, plus direct answers to 2–8. No need to restate the design.
