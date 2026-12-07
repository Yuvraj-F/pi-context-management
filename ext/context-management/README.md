# context-management

One extension that combines four pieces, each usable on its own:

| Part | What it does | Commands |
|---|---|---|
| [`../memory`](../memory/README.md) | Project memory in `.pi/memory/`: short rules + generated index in the prompt, deterministic `memory_*` tools, locked direct edits. No model calls. | `/memory` (status), `init`, `on`/`off`, `lock`/`unlock`, `migrate [dry]`; `/backlog` |
| [`../flow`](../flow/README.md) | Code-driven workflow engine: stages, gates, plan tools with enforced structure, questions routed to you, approval checkpoints. Opt-in per effort. | `/flow plan <goal>`, `continue`, `off` |
| [`../think`](../think/index.ts) | After each run (once it has settled, including any end-of-run follow-up) everything except the final answer is dropped from the model's context, and so is every exchange older than the last two (`PI_THINKER_KEEP`; persisted `context_edit` entries). A bounded rolling ledger of the last 6 runs stays in context as one `custom_message` (`src/ledger.ts`), the collapsed tool results are saved verbatim under `.pi/think/snippets/<runId>/` (`src/snippets.ts`), and the read-only `recall` tool searches them — refused while the thinker is off. | `/think` (status), `on`, `off` |
| [`../workspace`](../workspace/README.md) | Sandbox (writes outside the allowlist blocked, Yes/No dialog per violating path), root README injected into the prompt, advisory README lint. No model calls. | `/workspace` (status), `allow`/`deny <path>`, `lock`/`unlock`/`allowlist` |

## Router: `/context-management` (alias `/cm`)

| Command | Effect |
|---|---|
| `/cm` or `/cm status` | Combined status of all parts |
| `/cm init` | `memory init` + `think on` (workspace needs no init: the sandbox is on by default (project dir + allowlist); add a root `README.md` to have it injected) |
| `/cm unlock` / `/cm lock` | Lift / restore the memory lock-down **and** the workspace sandbox (persisted in `.pi/workspace/` marker files, so it survives resume) |
| `/cm memory <args>` | Same as `/memory <args>` |
| `/cm think <args>` | Same as `/think <args>`, e.g. `/cm think on` |
| `/cm workspace <args>` | Same as `/workspace <args>` |
| `/cm flow <args>` | Same as `/flow <args>`, e.g. `/cm flow plan <goal>` |
| `/cm backlog` | Same as `/backlog` |

**Tab completion.** `/flow`, `/memory`, `/think`, `/workspace` and `/cm` suggest their subcommands as you type, and
`/flow open ` suggests the effort slugs (with items done/total and status). `/cm` suggests its own words first, then the
part's: `/cm flow open ` completes slugs too. Choosing a suggestion replaces all the argument text, so completers
return full argument text (`open <slug>`).

The parts' own commands keep working. The env vars `MEMORY_UNLOCK=1` and `WORKSPACE_UNLOCK=1` still lift the guards
for a whole process; only the user can run the slash commands, the agent cannot.

## How it is built

`index.ts` calls the three factories (capturing the commands they register so the router can forward to them) and adds
the router. There is no feature logic here, so the standalones stay the single source of truth and remain usable on
their own (link `ext/memory`, `ext/think` or `ext/workspace` individually instead — never together with this one).

Install: `bash ext/context-management/install.sh` (refuses while the standalone links exist). It installs a small real
folder that re-exports this `index.ts` by absolute path; a symlinked folder breaks the `../memory` imports.

Interplay: tool calls and results from `memory_*` are collapsed by the thinker like any other, so memory reads never
accumulate in the main context — only the final answer does. The durable record is memory: the index and the active
tasks' State/Next steps are in the prompt on every run, memory writes of the replacing tools are read-before-write, and
a run that changed things without writing memory is asked once at the end what to store.

Order matters: the end-of-run checkpoint (memory) and README note (workspace) are `agent_before_settle` continuations in
the same run, and the thinker collapses the run only at a settle where no earlier handler asked to continue. `index.ts`
therefore registers memory, workspace, think, flow in that order; keep think after memory and workspace.
