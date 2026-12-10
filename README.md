# pi_test — pi extensions and agent workflow

Workspace for building and testing extensions for the [pi](https://github.com/earendil-works/pi) coding agent, tuned for a
local-model setup (one GPU, one llama.cpp model). The aim: keep the agent's context small and enforce its behavior in code,
not in prose.

## Extensions (`ext/`)

| Folder | What it does |
|---|---|
| [`context-management/`](ext/context-management/README.md) | The bundle you install: composes the four below and adds the `/cm` router |
| [`shared/`](ext/shared/README.md) | Plumbing shared by the extensions: torn-line-tolerant JSONL, content hashing, path normalization, text clipping. Plain modules, no pi imports, own tests. |
| [`memory/`](ext/memory/README.md) | Project memory in `.pi/memory/`: injected index, deterministic `memory_*` tools (replacing writes are read-before-write), active task state in the prompt, end-of-run memory checkpoint, locked direct edits, atomic validated writes. **File-tied memory:** notes can bind to files/directories (`memory_add paths`) and are injected automatically when a tool call touches them — edit/write is blocked once with the note attached, reads inject non-blocking; sidecar `bindings.json`, isolated `injection-log.jsonl` |
| [`workspace/`](ext/workspace/README.md) | Sandbox (writes outside the allowlist blocked; a Yes/No dialog allowlists a path on demand), root README injected into the prompt, README lint |
| [`flow/`](ext/flow/README.md) | Code-driven workflow engine: plan stage, then a per-item implement loop with free-text verification the user judges and user-approved plan changes mid-loop, a commit per item (effort management `list`/`open`/`done` moved to flow-graphs) |
| [`flow-graphs/`](ext/flow-graphs/README.md) | The workflow as a validated, agent-editable graph (successor to flow): hash-gated editable layer in `.pi/graph/nodes/`, walk engine with reserved `ask`/`choose` escapes, agent edit proposals the user approves (versioned), run records, `/graph init\|run\|stop\|resume`, a `graph_reference` capability reference for the agent, append-only run events (also unfinished runs; coverage logged as the run goes, so aborted runs keep theirs), coverage ops on edit records (which nodes/edges an edit touched, which edits each run covered); node data (artifacts passed between nodes, response capture, session refs in run traces) |
| [`think/`](ext/think/README.md) | After each run only the final answer stays in context (collapsed at settle, after the memory/README follow-ups), and only the last 2 exchanges (older ones are dropped); collapsed tool results are saved verbatim to `.pi/think/snippets/<runId>/`. The run ledger and `recall` tool are parked (default off, `PI_THINKER_LEDGER=1` re-enables; modules own their prompt notes); threshold compaction is cancelled and re-done with context_edits — no model call, and the UI transcript is kept (see the header of `think/index.ts`) |

## Install and use

- Once per machine: `bash ext/context-management/install.sh`, then restart pi.
- In a project: `/cm init` (creates the memory store, switches the thinker on), `/cm` for status. All commands are in the
  [context-management README](ext/context-management/README.md).
- After changing an extension, run its tests and reload pi: a running session keeps the old code.

## Test

```
node --test ext/shared/test/*.test.ts ext/memory/test/*.test.ts ext/workspace/test/*.test.ts ext/think/test/*.test.ts ext/context-management/test/*.test.ts
node --test ext/flow/test/*.test.ts ext/flow-graphs/test/*.test.ts
node ext/flow/test/e2e-rpc.mjs "<goal>"                  # real pi + local llama server, plays the user over RPC
node ext/memory/test/e2e-rpc.mjs                         # real pi over RPC: file-tied memory loop (store → inject → block)
```

## Other directories

`scripts/` machine maintenance (`uninstall-librarian.sh`) and `build-updates.sh` (rebuilds `updates/code-all.ts.txt`, the reviewer package's single-file code snapshot; fails if a flow-graphs source file is not listed) ·
`tmp/` gitignored scratch (throwaway files go here) · `.pi/` project-local pi state (memory store, think and flow state).

## Memory and git

- Project memory is `.pi/memory/` (gitignored). Read and change it through the memory tools; current work is tracked as
  memory tasks (`flow`, `context-management`). Details: [`ext/memory/README.md`](ext/memory/README.md).
- `main` is the clean baseline; merge only with explicit permission. `flow` holds the unmerged workflow engine;
  `self-improving-workflow` holds the earlier way-of-working docs (they predate memory v2).
