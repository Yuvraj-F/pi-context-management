# context-management

One extension that combines three small pieces, each usable on its own:

| Part | What it does | Toggle |
|---|---|---|
| [`../memory`](../memory/README.md) | Project memory in `.pi/memory/`: short rules + generated index in the prompt, deterministic `memory_*` tools, locked direct edits. No model calls. | `/memory`, `/memory off` |
| [`../workspace`](../workspace/README.md) | Sandbox (writes outside the project blocked, reads allowed), root README injected into the prompt, advisory README lint. No model calls. | `/workspace` (status), `WORKSPACE_UNLOCK=1` |
| [`../think`](../think/index.ts) | After each run everything except the final answer is dropped from the model's context (persisted `context_edit` entries). | `/think on` / `/think off` |

`index.ts` only calls the factories; there is no logic here, so the standalones stay the single source of truth and
remain usable on their own (link `ext/memory`, `ext/think` or `ext/workspace` individually instead — never together with this one).

Install: `bash ext/context-management/install.sh` (refuses while the standalone links exist).

Interplay: tool calls and results from `memory_*` are collapsed by the thinker like any other, so memory reads never
accumulate in the main context — only the final answer does.
