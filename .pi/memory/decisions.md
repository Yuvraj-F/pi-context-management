# decisions

Append-only. One entry per decision: date — what — why. Never delete; supersede by appending.

## 2026-11-04 (thinker tmux rewrite)

- **Interactive tmux pane mode is the default** (when pi runs inside tmux; headless `pi --mode json -p` is the fallback). Ported from amosblomqvist/pi-config. Why: user can watch and steer subagent thinking live.
- **Dynamic model inheritance:** child uses `ctx.model` provider+model from the calling session; hardcoded llama.cpp fallback only when the session model is `unknown`. Why: works across provider switches without code edits.
- **Delivery on `report`, not on pane close.** Old behavior required closing the pane to deliver the result. Pane now stays open after report for reading (close with C-b &).
- **Focus + mouse UX:** focus moves to the child pane on spawn (user can type to steer), returns to main pane on completion; tmux mouse enabled per-window (not global) so clicking a pane focuses it; opt out via `PI_THINKER_TMUX_MOUSE=0`. Previous thinker pane is auto-killed on the next prompt.
- **Launch via split-window, not send-keys:** the pane is split with `split-window -d -v` running a launch script (`bash cmd-<stamp>.sh`), avoiding a race with pane shell startup. Script self-deletes and keeps the pane open on non-zero exit so launch errors stay readable. `-e builtin:llama.cpp` is passed only when the provider is llama.cpp (guarded in both interactive and headless paths).
- **Headless failure/timeout behavior kept:** hard time limit (default 60 s) emits captured progress instead of waiting; failures surface as a `thinker failed` error notification, never as "(thinker ended without a report)"; up to 6 rounds with handoff carry-over. — superseded 2026-11-05 (deadline protocol, below).
- **Keep rollback snapshot** `.pi/extensions/backups/think-working.ts`. Don't delete.
- **Thinking level left as-is:** `--thinking off` was researched and is safe to add anytime (standalone flag, not the `modelId:level` shorthand); user said "leave it for now". Optional variant: pass through `ctx.thinkingLevel`.

## 2026-11-05 (memory system)

- **This store implements the index-first design** — see findings/2026-11-04-memory-system-design.md. Project scope = `.pi/memory/` (this store); global scope `~/.pi/memory/` designed but not created. First population came from conversation context, not code.

## 2026-11-05 (task layer)

- **Task layer adopted inside the same store** — `tasks/<slug>.md`, one file per subgoal, entries listed under `## Tasks` in INDEX.md with visible status. Why: gives the agent per-task working memory (resume without re-exploration) without a second index/protocol surface. State/Next steps overwrite; Findings/Decisions append, dated; distilled into curated sections at completion.

## 2026-11-05 (git workflow)

- **Git repo initialised: `main` = project-directory state, memory implementation on `memory` branch.** `main` is committed as the pre-implementation baseline; all memory-system implementation commits go to `memory`. Never merge to `main` without explicit user permission — if there is a reason to merge, ask first. Why: keeps `main` a clean baseline so the memory work can be reviewed/reverted as a unit, and prevents unreviewed work landing on the baseline. Rule mirrored in AGENTS.md (always visible); `.pi/thinker/` (runtime session state) is git-ignored.

## 2026-11-05 (limits raised)

- **Index/rollup limits raised ~2.4x: body ≤120 lines AND ≤12288 bytes (was 50/5120), injection hard-truncate 16KB (was 7KB), rollup >15 done tasks → keep 8 (was 10 → 5).** Why: 5KB filled at ~20 findings, forcing manual archiving too early; 12KB ≈ 3k tokens per turn is still negligible vs context, and the 80% warn / 100% error scheme is unchanged. Constants in `ext/memory/index.ts`; spec pins and design finding updated to match. Stale-task 14d and H2-join 360 unchanged.

## 2026-11-06 (portable memory)

- **Memory extension moved to `ext/memory/` (index.ts + SKILL.md template + install.sh); installed globally by symlink; per-project via `/memory init`.** `install.sh` symlinks `ext/memory` into `~/.pi/agent/extensions/memory` (once per machine). `/memory init` in any project creates `.pi/memory/` (facts/decisions/pitfalls, findings/, tasks/, INDEX.md) and copies the skill to `.pi/skills/memory/SKILL.md`; idempotent, never overwrites. Extension is inert (no injection, no guards) in projects without `.pi/memory/`. Why: one code copy, no drift; project-relative paths keep contract/skill gate unchanged. Per-project only — no global store (user choice).

## 2026-11-05 (thinker deadline protocol)

- **Child is deadline-aware; timeouts checkpoint instead of being lost.** The budget is stated in the child's system prompt; a child-side timer injects a strict TIME WARNING at `PI_THINKER_WARN_AT` of the budget (default 75%) and TIME IS UP at 100%. The child must then call `report`: done=true with conclusions, or done=false with condensed findings + a `handoff` (verified / remaining / next steps). done=false starts a fresh round seeded with the handoff, up to `PI_THINKER_MAX_ROUNDS`. Why: previously the timeout path was a hard kill that only saved tool traces + a 300-char tail, so a timed-out round was effectively wasted and the next round re-thought from scratch.
- **Defaults raised: budget 60 s → 180 s (3 min), grace 60 s → 120 s.** 60 s was too tight for a slow local model; with 60 s grace the pane was killed before the model replied after long file reads (it spent >80 s just processing the large context).
- **Headless mode is legacy: disabled unless `PI_THINKER_HEADLESS=1`; without tmux the extension errors.** Why: the deadline protocol steers a live pane, so interactive tmux is the only supported path.
- **Timer guard:** once the child starts streaming a `report` tool call, the deadline timers are cleared so a duplicate warning can't queue behind it and trigger a second report.

## 2026-11-06 (portable thinker)

- **Thinker moved to `ext/think/` (index.ts, AGENTS.template.md, install.sh); global by symlink, opt-in per project via `/think init`** (creates `.pi/thinker/` + self-ignoring `.gitignore`; creates a terse `AGENTS.md` only if the project has none). `/think off|on` pauses/resumes (`.pi/thinker/disabled`). Inert without `.pi/thinker/`, so it never hijacks input in other projects. Child now loads the project's AGENTS.md (dropped `-nc`) and the memory extension when `.pi/memory/` exists. Why: project rules + memory must bind the sub-agent; evals showed the AGENTS.md rules are the effective lever vs scope creep (a system-prompt append was ignored). History: stable prefix with hysteresis (drop oldest to 60% of a 24k-char budget) so llama.cpp prompt cache keeps hitting; child sessions pruned to newest 20.

## 2026-11-06 (prod/dev split and knowledge cache hierarchy)

- **[user] Prod = `~/.pi/agent` (source of truth); `pi_test` and other projects are clones (dev).** Supersedes the symlink setup where `pi_test/ext/` is the source. Why: keeping pi_test as the source makes it an exception and complicates things. Promote = push from a clone to prod, only when the user manually permits it. Agents may still edit global pi files directly with explicit permission (commit them). "Verified" = works in the local clone; regression tests/CI are a later feature. AGENTS.md sandbox rule needs an exception for promote. Layout/push/clone-placement choices still pending (proposed: repo at `~/.pi/agent/extensions`, promote via `git pull` in prod, clone as gitignored nested repo in pi_test).
- **[user] Extensions auto-create their local dirs (`.pi/memory/`, `.pi/thinker/`) when missing**; no init commands needed.
- **[user] Work order: prod/dev split first**, then the memory cache hierarchy.
- **[user] Knowledge cache hierarchy (design direction):** levels L1 file, L2 directory, L3 project, L4 global. Lookups escalate upward only when needed. Writes go only to the level that started the lookup. A manual project librarian promotes useful lower-level knowledge upward and builds a project export store; a global librarian pulls from those stores (global initiates, project never pushes) through a defined interface. Pipeline: global memory seeds a new project, which researches and plans, skeletonises src, then a build agent works under the hierarchy rules. Librarians start as user-invoked slash commands; automate once patterns emerge. Ideas: git hash in cache entries for staleness; extension injects L1/L2 entries on file open.

## 2026-11-06 (backlog and git tracking of memory)

- **[user] Backlog lives in `findings/2026-11-06-backlog.md`** for now: one H2 per item with state, recommendations, open questions. Asking the agent "what is in the backlog" is the interface; a `/backlog` command and a `backlog` task status are deferred (item B3). Why: the task lint only allows `active|done`, and implementing it belongs on the `memory` branch.
- **[user] `think` and `memory` branches merged to main; `.pi/memory/` is then untracked (gitignored) on main.** Why: tracking memory adds complexity; whether/how to track it is a separate task (backlog B6). The route-2 think rewrite is deferred and recorded in findings (B5).
