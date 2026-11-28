# flow extension

A code-driven workflow engine. **Code owns the state and the routing; the agent does the work inside a stage and ends
it with a tool call that code validates.** Composed by `ext/context-management` (it imports `../memory` to register
efforts as memory tasks); `/cm flow ...` forwards here. No model calls of its own.

## Use

| Command | Effect |
|---|---|
| `/flow plan <goal>` | Start an effort: creates `work/<slug>/` with a README, registers a memory task (if memory is on), runs `git init` if the project has no repo, creates the branch `effort/<slug>`, starts the **plan stage**. After you approve the plan, the **implement loop** starts by itself |
| `/flow` | Status |
| `/flow continue` | Resume a paused flow (in the implement stage: resumes the active item, or picks the next one) |
| `/flow list` | The efforts in this project (`work/*`): items done/total, stage, active / parked / idle |
| `/flow open <slug>` | Switch to an effort. The running one is **parked** (item, round and branch are kept in `state.json`); a parked one resumes where it stopped; one with no state (e.g. started before slice 2a) is **adopted**: you confirm its plan counts as approved (else it reopens in the plan stage), are asked for each missing `verify:` check (blank = `review`), and its `effort/<slug>` branch is created or checked out (`git init` first if there is no repo). Needs a clean git tree (commit or stash first) |
| `/flow done` | Complete a finished effort (every item done): memory task set to done, state cleared, a prompt offers to merge `effort/<slug>` into the branch it started from (nothing is merged unless you say yes) |
| `/flow off` | Stop the flow (files in `work/`, the effort branch and the memory task are untouched) |

Opt-in: nothing happens until `/flow plan`. Small asks never go through it. `FLOW_UNLOCK=1` lifts the lock-down.

## How a stage runs

```
/flow plan <goal> ─▶ plan stage (agent: write spec.md, plan_add ... )
                       │ stage_done(needs_user_input, question) ─▶ code posts the question, the run ends, you are free;
                       │                                           your next normal message is the answer ─▶ back into the stage
                       │ stage_done(done, summary) ─ code validates ─▶ you approve (confirm dialog) ─▶ approved
                       │                                                └ no: code posts "what should change?"; your next
                       │                                                  normal message is the feedback ─▶ back into the stage
                       └ run ends without stage_done ─▶ code re-prompts (max 3), then pauses
```

After the plan is approved, the implement loop runs one work item at a time. Code owns every step except the coding:

```
pick item (code: the active one, else the first todo whose deps are done)
  ├ working tree must be clean (else paused: commit or stash)
  ├ baseline: run the item's check once. It should FAIL before the work. If it already passes, YOU are asked
  │   whether that is legitimate (keep it) or the check must change (you type a new one)
  ├ item → active ─▶ agent implements, then stage_done(done)
  └ verify (code):
       command ─ run it; the exit code decides:   pass ─▶ item done ─▶ commit "WI-n: title (verify ok)" ─▶ next item
                                                  fail ─▶ the output goes back to the agent (3 failed rounds, then the flow waits for your typed guidance)
       review  ─ you see the diff (confirm dialog) and approve, or type feedback (your rejections do not count toward the 3)
all items done ─▶ phase complete ─▶ `/flow done`
```

- **The agent's claim never counts.** "Tests pass" is decided by running the command, "committed" by code running git.
  The plan tools are refused in the implement stage, and `plan.md` is locked, so the agent cannot mark an item done or change its check.
- **Git.** Flow needs a repo, so it makes one: a project with none gets `git init` (at `/flow plan`, or when `/flow open` adopts an
  older effort), a first commit of the existing files (not `node_modules/`, `.env`, `*.log`, `.pi/`, `tmp/`: written to a new
  `.gitignore`, or to `.git/info/exclude` when a `.gitignore` exists), and a repo-local identity `pi-flow` if none is configured.
  A project nested inside another repo is left alone: no branches, no commits, no diffs (the notice says so; review items then
  say "no diff to show"). Then `/flow plan` refuses a dirty tree or a detached HEAD, creates `effort/<slug>`, commits the approved
  plan, then one commit per verified item. Local only: no remotes, no forge issues. `main`/the base branch is untouched until you
  answer yes at `/flow done`.
- **Stage ≠ turn.** A stage is one or more runs; it ends only when `stage_done` passes validation *and* you approve.
- **Conversation inside a stage:** a message you type during a stage goes to that stage (the engine stops forcing
  continuation until you `/flow continue`). Stage context (instructions, README, spec, plan, your answers) is rebuilt
  from files on every run, so no chat history is needed; the thinker collapses each run to its final answer.
- **Dialogs only where a quick choice fits.** Yes/no choices block with a dialog: plan approval, a review item, the baseline
  "is this legitimate?", the adopt and merge prompts. Anything you must *type* never blocks the editor: an agent question,
  feedback after a rejection, guidance after 3 failed rounds. The flow posts the prompt as a message and waits
  (`phase: awaiting_reply`, or `pendingQuestion` set); you can run slash commands, unlock the sandbox or do other work, and your
  next normal message (multi-line is fine) is the reply and restarts the stage with it. Slash commands and extension-sent
  messages are never taken as the reply. `/flow continue` (or `/flow open`) re-shows an open prompt; `/flow off` drops it.
  Still single-line dialogs: a replacement or missing `verify` command (a command is one line by nature).
- **Two gates, deliberately separate:** *needs user input* is agent-driven (it asks, you answer in the normal input, the stage resumes);
  *approval* is a mandatory checkpoint defined by the graph.

## Where information lives (one home per fact; copies are generated by code, never written twice)

| Fact | Home |
|---|---|
| What the effort is, goal, navigation | `work/<slug>/README.md` (injected and linted by `ext/workspace`) |
| Spec | `work/<slug>/spec.md` |
| Work-item status, order, dependencies | `work/<slug>/plan.md` only (structured; changed only by the `plan_*` tools) |
| Why (decisions), facts, pitfalls | Memory, task-level files (`memory_*` tools); the README links to them |
| Effort lifecycle (active/done) | Memory task overview (set by code); no progress is mirrored there |
| Flow position, pending question, answers; parked efforts' positions | `.pi/flow/state.json` (state only, no content) |

Reading order for a continuing effort: the memory index shows the task → its README is the entry point → `plan.md` says what is next. While a flow is active, code injects README, spec excerpt and plan into the prompt, so the agent does not choose what to read.

## plan.md format (`src/plan.ts`)

```
# Plan: <title from the README>

## WI-1 <item title>
status: todo            todo | active | done | blocked
deps: WI-0, WI-2        or "-"
spec: spec.md#anchor    or "-"
verify: <shell command> or "review"

<what to do, acceptance criteria>
```

`verify` is how the item is checked. A **command** (one line, chain with `&&`) must be able to fail: empty and no-op commands
(`ls`, `echo`, `true`, `exit 0`, `|| true`) are rejected. `review` is for work no command can check (docs, design choices):
the user judges the diff. Every item needs one before the plan stage can end, and the approval prompt lists them all.
It cannot be proven that a command is meaningful; the guards are your approval, the lint, and the baseline run.

List order is build order. Enforced on every change (atomic, audited in `plan-audit.jsonl`, rejected calls change nothing):
unique `WI-n` ids, dependencies must exist and come **earlier**, no cycles (`src/graph.ts`, no library: it is ~30 lines),
spec references must point to a real heading in `spec.md`, at most **one active item**, an item can only be
active/done after its dependencies are done, `done` is final.

## Tools (visible to the model only while a flow is in progress)

`stage_done(done, needs_user_input, question?, summary?)` · `plan_add` · `plan_update` (incl. status) · `plan_remove`.
Direct `write`/`edit`/bash on `plan.md`, `plan-audit.jsonl` and `.pi/flow/` are blocked (`src/lockdown.ts`).

## Files

`index.ts` hooks (input, before_agent_start, tool_call, agent_before_settle, `/flow`) · `src/engine.ts` pure state
transitions · `src/loop.ts` the implement loop (item picking, baseline, verify, commit; user I/O through an interface) ·
`src/verify.ts` runs a check command · `src/git.ts` repo creation, effort branch, commits, clean-tree check · `src/done.ts` `/flow done` · `src/efforts.ts` `/flow list` / `open` (park, resume, adopt) ·
`src/stages.ts` stage prompts + context + completion checks · `src/plan.ts` / `graph.ts` / `planfile.ts` plan
model, graph checks, validated file I/O · `src/state.ts` · `src/task.ts` (creates `work/<slug>/`, registers the memory task) ·
`src/tools.ts` · `src/lockdown.ts` · `src/complete.ts` argument completion for `/flow` (subcommands, `open` slugs).

## Tests

`node --test ext/flow/test/*.test.ts` (fake pi). Real end-to-end check against the local model, over RPC (plays the user:
replies to questions and feedback prompts with normal messages, approves or rejects):
`node ext/flow/test/e2e-rpc.mjs "<goal>" "answer1|answer2"` (`MEMORY=1`, `REJECT_FIRST=1`, `FEEDBACK=...`, `PRELUDE=...`,
`PI_THINKER=1`). Needs the llama server; it runs in a throwaway project, `tmp/smoke-flow-rpc/` (gitignored, recreated on every run),
and prints the timeline plus the resulting state and files.

## Roadmap (the engine is generic; stages are data-shaped)

1. **Done:** plan stage, question gate, approval checkpoint.
2. **Done (slice 2a):** per-item implement loop: verify command or review, rounds, baseline, effort branch, commit per item, `/flow done`.
   Next in this slice: a research step before implementing, a research stage that saves what it learns (see memory task `flow`).
3. Requirements stages (R-IDs with provenance, domain model, user stories, NFRs, as-is/to-be), backlog.
4. Self-improvement: workflow definitions as data the agent edits only through a controlled stage with a human checkpoint.
The original rough draft of these stages is recorded in project memory (finding "workflow rough draft"); the `self-improving-workflow` branch has the earlier way-of-working docs.
