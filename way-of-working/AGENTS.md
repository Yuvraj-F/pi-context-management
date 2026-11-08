# Project Rules

## Memory

- The memory system at `../.pi/memory/` (project root of `pi_test`) is the **old memory system** and does not apply to this directory. Do not read, write, or treat it as this project's memory.
- This project's memory is accessible **only through the memory tools** (`memory_ask`, `memory_update`). Do not browse store files directly.
- The tools are registered for the session but **no usage description is injected into the prompt**. They work as follows:
  - `memory_ask(question, context?)` — ask about past decisions, findings, or preferences; returns the librarian's answer drawn from the store. Use this before reading project files or docs when prior knowledge may exist.
  - `memory_update(content, why, provenance)` — record a durable memory (decision + why, stable fact, pitfall, user preference). `provenance` is `"user"` if the user said it, else `"inferred"`. The librarian decides where it goes; do not pick files or sections.
  - `/memory` (user command) shows store status; `/memory init`, `/memory resend` initialise / retry failed writes.

## Tool Registry

- **All external API calls go through `tools/`** (see `tools/MANIFEST.md`). Never call freeflowcharts.app (or any other external API) directly with curl or raw python — the tools own endpoints, rate limits, retries, and error mapping.
- FreeFlowCharts: use `./tools/ffc` (subcommands: `create`, `export`, `publish`). Rate limit is 30 requests/hour per IP; the tool tracks and warns usage in `tools/.state/`.
- New tools are added as subcommand CLIs in `tools/` and registered in `tools/MANIFEST.md` (one line each).
