# context-management

One extension that combines the two ways this setup keeps the model's context small:

| Part | What it does | Toggle |
|---|---|---|
| [`../memory`](../memory/README.md) | Project memory in `.pi/memory/`: short rules + generated index in the prompt, deterministic `memory_*` tools, locked direct edits. No model calls. | `/memory`, `/memory off` |
| [`../think`](../think/index.ts) | After each run everything except the final answer is dropped from the model's context (persisted `context_edit` entries). | `/think on` / `/think off` |

`index.ts` only calls both factories; there is no logic here, so the standalones stay the single source of truth and
remain usable on their own (link `ext/memory` or `ext/think` individually instead — never together with this one).

Install: `bash ext/context-management/install.sh` (refuses while the standalone links exist).

Interplay: tool calls and results from `memory_*` are collapsed by the thinker like any other, so memory reads never
accumulate in the main context — only the final answer does.
