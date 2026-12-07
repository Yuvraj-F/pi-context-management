# ext — pi extensions

Extensions for the [pi](https://github.com/earendil-works/pi) coding agent. Each folder is one extension with an `index.ts`
entry point (a default-exported function that receives pi's extension API). You normally install **one** thing,
`context-management`, which loads all the others.

| Folder | What it does | Commands | Standalone install |
|---|---|---|---|
| [`context-management/`](context-management/README.md) | The bundle. Calls the four extensions below and adds the `/cm` router (combined status, `init`, `lock`/`unlock`, forwarding) | `/cm`, `/context-management` | `bash ext/context-management/install.sh` |
| [`memory/`](memory/README.md) | Project memory in `.pi/memory/`: injected index, deterministic `memory_*` tools, locked direct edits, atomic validated writes | `/memory`, `/backlog` | `ext/memory/install.sh` |
| `think/` | After each run only the final answer stays in the model's context (collapsed once the run has settled), and only the last 2 exchanges (`PI_THINKER_KEEP`); compaction without a model call; cleanup of interrupted runs (docs: header comment of `think/index.ts`) | `/think` | `ext/think/install.sh` |
| [`workspace/`](workspace/README.md) | Sandbox (writes outside the allowlist blocked; a blocked write opens a Yes/No dialog that allowlists the path on Yes), root README injected into the prompt, README lint | `/workspace` (status, `allow`/`deny <path>`, `lock`/`unlock`/`allowlist`) | none (use the bundle) |
| [`flow/`](flow/README.md) | Code-driven workflow engine: plan stage, then a per-item implement loop (code-run checks, a commit per item on `effort/<slug>`; creates the repo when the project has none), questions you answer in the normal input (never a blocking dialog), switching between efforts. Lives on the `flow` branch until merged | `/flow` (plan, list, open, continue, done, off) | none (use the bundle: it imports `../memory`) |

None of them calls a model. They hook pi's events (prompt building, tool calls, run boundaries, compaction) and register
tools and slash commands.

## Use

1. Once per machine: `bash ext/context-management/install.sh`, then restart pi. It writes a small real folder in
   `~/.pi/agent/extensions/context-management/` that re-exports `ext/context-management/index.ts` by absolute path (a
   symlinked folder breaks the `../memory` imports). The extension runs from this working tree, so the checked-out branch
   decides what pi loads.
2. Per project: `/cm init` (creates `.pi/memory/` and turns the thinker on). The sandbox needs no setup: the project dir is writable, everything else is allowlisted on demand via the Yes/No dialog.
3. Never load an extension twice: the bundle and a standalone link of one of its parts would register everything twice
   (the installer refuses while standalone links exist).

## Conventions (so a new extension fits)

- `index.ts` only wires pi hooks. Logic lives in `src/*.ts`, which import only `node:*` and each other with explicit
  `.ts` extensions (never pi packages), so it runs under plain `node --test`. Only `index.ts` has a type-only pi import.
- Add to the system prompt by setting `event.systemPromptOptions.sections.<name>` in `before_agent_start`. **Never return
  `systemPrompt`**: it replaces the whole prompt and discards the sections later extensions add.
- Tool parameters are plain JSON-schema objects; results are plain text. State-changing tools validate first and change
  nothing when they reject.
- Each folder has a README (what, commands, files, limits). Behavior changes need a test.
- Compose a new extension by calling its factory from `context-management/index.ts` and adding it to the `/cm` router's
  forward list; keep the standalone usable.

## Tests

`node --test ext/memory/test/*.test.ts ext/workspace/test/*.test.ts ext/think/test/*.test.ts ext/context-management/test/*.test.ts`
(add `ext/flow/test/*.test.ts` on the `flow` branch). Test projects are created under `ext/memory/test/.tmp` (gitignored).
A real end-to-end check of the workflow engine against the local model: `node ext/flow/test/e2e-rpc.mjs "<goal>"` (needs
the llama server; it creates a throwaway project in `tmp/smoke-flow-rpc/`, recreated on every run).
After changing an extension, reload pi: a running session keeps the old code.
