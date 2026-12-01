# workspace extension

General rules for any project, enforced in code instead of agent-file prose. Standalone (link this folder into
`~/.pi/agent/extensions/workspace`) or composed by `ext/context-management`; never load both.

## What it does

| Part | Behavior | Replaces the prose rule |
|---|---|---|
| **Sandbox** (`src/sandbox.ts`) | `write`/`edit` outside the project are blocked (realpath-aware, so symlinks cannot escape); bash is checked best-effort for redirects and the targets of `mv cp rm mkdir touch tee dd ln install rsync chmod truncate`, `sed -i`, `curl -o`, `wget -O`, and for `cd <outside>` followed by a mutator. Reads are never blocked. `/tmp` counts as outside: scratch files go in `./tmp`. | "no writes outside this directory", "nothing in /tmp" |
| **README injection** (`src/readme.ts`) | The root `README.md` is appended to the system prompt, cut at 6000 bytes. Directories (depth ≤ 2) that have a `README.md` the root README never mentions get one line each (usually none). | "always refer to the README" |
| **README lint** (`src/readmelint.ts`) | When a run is about to settle (`agent_before_settle`), advisory notes (each at most twice per session, one ask per prompt; the note and one continuation are added to the run, so the agent still has its work in context): a touched directory without a README, a directory whose files changed but whose README was not modified afterwards, a root README over the cap. Top-level dirs are the unit; `tmp`, `results`, `node_modules`, dot-dirs are ignored. | "README per directory", "keep README updated" |

`/workspace` shows the status. `/workspace unlock` lifts the sandbox for the current session (a new session starts locked);
`/workspace lock` restores it; `WORKSPACE_UNLOCK=1` lifts it for a whole process. Only the user can run slash commands.
Nothing here calls a model.

## Limits

- The bash check is a parser, not a jail: a script that writes files itself (`python -c`, `node -e`, a build step) is not
  inspected, and unknown `$VARS` are allowed. It stops accidents, not a determined agent.
- Changed files are tracked from `write`/`edit` calls only (bash-made changes are not seen). A README counts as updated if it was
  edited with those tools or its mtime is later than the unit's first tracked change, so a README rewritten through bash is fine.
  The tracked set is cleared at every settle, so the note's continuation does not re-flag the earlier run's files.

## Files

`index.ts` wires the hooks; `src/sandbox.ts`, `src/readme.ts`, `src/readmelint.ts` are pure node (no pi imports) and tested
in `test/workspace.test.ts` (`node --test ext/workspace/test/`).
