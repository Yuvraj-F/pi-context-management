# pi_test — pi extensions and agent workflow

Workspace for building and testing extensions for the [pi](https://github.com/earendil-works/pi) coding agent, tuned for a
local-model setup (one GPU, one llama.cpp model). The aim: keep the agent's context small and enforce its behavior in code,
not in prose.

## Extensions (`ext/`)

| Folder | What it does |
|---|---|
| [`context-management/`](ext/context-management/README.md) | The bundle you install: composes the four below and adds the `/cm` router |
| [`memory/`](ext/memory/README.md) | Project memory in `.pi/memory/`: injected index, deterministic `memory_*` tools, locked direct edits, atomic validated writes |
| [`workspace/`](ext/workspace/README.md) | Sandbox (no writes outside the project), root README injected into the prompt, README lint |
| [`flow/`](ext/flow/README.md) | Code-driven workflow engine: stages, gates, an enforced plan, questions routed to you (branch `flow`, not merged) |
| `think/` | After each run only the final answer stays in context; compaction without a model call (see the header of `think/index.ts`) |

## Install and use

- Once per machine: `bash ext/context-management/install.sh`, then restart pi.
- In a project: `/cm init` (creates the memory store, switches the thinker on), `/cm` for status. All commands are in the
  [context-management README](ext/context-management/README.md).
- After changing an extension, run its tests and reload pi: a running session keeps the old code.

## Test

```
node --test ext/memory/test/*.test.ts ext/workspace/test/*.test.ts ext/think/test/*.test.ts ext/context-management/test/*.test.ts
node --test ext/flow/test/*.test.ts                      # on branch flow
node ext/flow/test/e2e-rpc.mjs "<goal>"                  # real pi + local llama server, plays the user over RPC
```

## Other directories

`evals/localmodel/` local-model evals and findings · `research/` notes and papers · `out/` old test artifacts ·
`scripts/` machine maintenance (`uninstall-librarian.sh`) · [`scratch/`](scratch/README.md) legacy throwaway files ·
`tmp/` gitignored scratch (new scratch files go here) · `.pi/` project-local pi state (memory store, flow and think state).

## Memory and git

- Project memory is `.pi/memory/` (gitignored). Read and change it through the memory tools; current work is tracked as
  memory tasks (`flow`, `context-management`). Details: [`ext/memory/README.md`](ext/memory/README.md).
- `main` is the clean baseline; merge only with explicit permission. `flow` holds the unmerged workflow engine;
  `self-improving-workflow` holds the earlier way-of-working docs (they predate memory v2).
