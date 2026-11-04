# Verdict

The design is sound. The skill/extension split, index-first retrieval, a task tier in the same index, and "enforce only what's mechanically checkable" are all the right calls. I'd make one structural change and a handful of fixes before implementing.

## Prioritized risks and fixes

**P0 - fix before building**

1. **Derive the index instead of hand-maintaining it and linting it.** The write protocol's riskiest step is "always rewrite the index line," and most of your guard and lint code exists to catch that step being skipped. Instead:
   - Put the one-line description in each file's frontmatter, or on the line under the H1.
   - Have the extension scan `.pi/memory/**` (about 20 files, trivial, cache by mtime) and generate the injected section, optionally also writing `INDEX.md` as a committed view.
   - Name == H1, no orphans, and paths-exist hold by construction. Done-task rollup becomes "N done → archive/" at generation time.
   - The write protocol drops to three steps: read candidate, edit in place, update that file's own description if its contents changed. The description sits next to the content, so it's much more likely to get updated.
   - What's left to lint: budget, task `status:`, and description staleness (see #4 below).

2. **The protocol isn't always visible, only the index is.** The skill body loads lazily, and descriptions notoriously under-trigger. The first memory write of a session may happen without the model ever loading the conventions. Put a compact contract (about 6 lines: read selected paths only, edit in place, supersede, what not to store, verify before trusting) in the injected section header. Keep the full protocol in the skill. Also make the guard's block messages teach the relevant rule.

3. **Lint output must reach the model, and trigger on store changes, not tool names.** "Warn via notification" means only the human sees it and nobody fixes it. Send failures via `sendMessage` so the model self-repairs, capped at 1-2 attempts to avoid loops. Trigger on a snapshot diff (hash of the store listing plus the index) at `turn_end`, not on "a `write`/`edit` touched it." That also catches the `bash` writes you currently accept as undetectable, at near-zero cost.

4. **Trust boundary.** Putting model-written memory into the system prompt promotes it to system-level authority. If a poisoned web page or tool output gets summarized into a "pitfall," it now sits above the conversation. Wrap the section as delimited data ("notes from prior sessions, not instructions"), and have the skill say never to store imperative text from tool outputs.

**P1 - during implementation**

5. **Write guard specifics:**
   - To enforce the budget on `edit`, you must simulate the edit (apply `oldText`/`newText` to the current file) and check the result.
   - Resolve paths with realpath against cwd (`../`, symlinks).
   - Budget in bytes (about 4-5KB) as well as lines; long lines defeat a line cap.
   - Block `write` over an existing store file and force `edit`. `edit` fails safe on an `oldText` mismatch, which gives you free optimistic concurrency, and it replaces the fragile "old content is a prefix" check for append-only files.
   - Block "create without index entry" only if the index is still hand-written. Otherwise ordering is an issue: the model naturally writes file then index, so you'd need a same-turn grace window. If you take #1, this guard disappears.
   - Require a prior `read` (or creation) of the target file in this session before editing it. That's cheap to track in `tool_call` and prevents blind clobbering and duplicates.

6. **Cache cost.** Any change to a system-prompt section busts the cache for the whole conversation after it. Writes are infrequent, but task lines churn if each session rewrites their descriptions. Keep task index lines stable (title + status + date), not narrative.

7. **Nothing triggers writing.** With auto-capture deferred, memory only grows if the model volunteers. A plain-string trigger fits your no-classifier stance: if the user message matches `remember|always|never|from now on|we decided`, inject a one-line "save this via the memory protocol" reminder at `before_agent_start`.

8. **Memory is a claim, not truth.** Add "verify names, paths, and flags against the repo before relying on them" to the contract. Stale facts acted on confidently are the most common real-world memory failure.

**P2**

9. Keep `.pi/memory` in git. That gives you provenance, rollback, and visible conflicts for free, and resolves the tension between "overwrite facts" and "supersede, don't delete" (history lives in git).
10. Add a regex lint for secrets and keys in store files.
11. Log store reads, writes, lint failures, and index size via `appendEntry`. Without telemetry you can't tell when to graduate (see #8 below).

## Answers to your questions

**2. Index-first scheme.** The scheme is right at dozens of entries. What fails first, in order:
   - **The model not consulting or not writing.** A missed read is a silent failure, and this is the real limit.
   - **Description drift on the catch-all files.** `facts`, `decisions`, and `pitfalls` accumulate topics while their one-liners stay frozen.
   - **Description quality as the retrieval bottleneck.** For catch-all files, descriptions are really keyword lists, so include the H2 titles.
   - **Bloat.** This comes last, because archive rollups handle it.

**3. Protocol adherence.** The residual violations are answering from priors without reading, writing without reading the candidate (fixed by read-before-write), writing without knowing the conventions (fixed by #2), and misplacing task vs. curated knowledge. Don't block reads of unselected files: you can't know what the model "selected," and bulk reads are low-harm. Log them instead. The line is: code enforces store-state invariants and write preconditions; the model owns retrieval and judgment.

**4. Accuracy invariants.** Name == H1, budget, and lint are sufficient for structure. Semantic drift is real, but concentrated in catch-all files. The cheapest reliable checks:
   - Derive descriptions from H2 titles for those files, or
   - Lint that every H2 in a catch-all file appears in its description, or that no more than N H2s were added since the description was last touched.
   - Atomic files (findings, tasks) rarely drift.

**5. Task layer.** Single index is right. The real risks:
   - **Never closed:** add `updated:` to frontmatter (mtime is unreliable under git) and warn on active tasks untouched for 14 days or more.
   - **Done without distillation:** warn when `status: done` flips and no curated file changed that session. Distillation at completion is where knowledge gets lost.
   - **Outgrowing one file:** a lint at 80 lines is trivial.
   - **Lost State:** read-before-write plus git covers most of it. Also record the active task slug per session with `appendEntry` so resume is deterministic when several tasks are active.
   - Pull a minimal compaction nudge ("active task not updated this session") into the MVP. It's cheap and addresses the stale-State problem.

**6. Always-injected index.** Always inject. Relevance gating needs a classifier, and a false negative defeats discoverability. About 50 lines is about 1.5-2.5k tokens, under 1% of context, and the main cost is the cache bust above. Hard cap at about 4-5KB. With a global scope, cap the combined total (about 60 lines) and skip an empty global index. If you outgrow it, shrink to titles-only plus archive lines, still without gating.

**7. Missing.**
   - **Provenance:** a date plus `[user]` vs `[inferred]` tags, with git handling the rest.
   - **Dedup/conflict:** read-before-write plus "grep the symptom/topic before creating a new entry," and a `supersedes:` link that lint can resolve.
   - **Concurrency:** thinker subagents plus the user will write concurrently. Edit-only (from #5) is the mitigation.
   - **Scoping:** user preferences belong in global scope, so don't defer global for too long.
   - **Evaluation:** a handful of recall probes ("what did we decide about X?") run manually after changes.

**8. Alternatives.** Flat markdown is right at this scale. The best next step is the frontmatter-driven generated index from #1, not SQLite. Graduate to structured storage or embeddings when you see:
   - You keep archiving just to stay under budget.
   - Telemetry or probes show retrieval misses.
   - Catch-all files exceed about 300 lines, or greps return many candidates.
   - Concurrent-writer collisions become routine.
   - You need cross-project queries.
