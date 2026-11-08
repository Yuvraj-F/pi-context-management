# Way of Working — Views

This directory explains the effort workflow in partial views. Each view answers one question in under a minute; **[reference.md](reference.md)** is the authoritative full document. Views are derived from the reference — when the reference changes, views get regenerated or patched, never edited by hand as source.

## How to read this

| View | Answers | File |
|---|---|---|
| 1. Flow map | What happens, end to end | [diagram](01-flow-map.svg) · [hosted](https://freeflowcharts.app/view/5I3ucelW_GIehJo5) |
| 2. Roles | What does *I* do? (you / agent / code) | [02-roles.md](02-roles.md) |
| 3. Phases | One card per phase: input, output, exit criteria | [03-phases.md](03-phases.md) |
| 4. Anatomy | What a workspace looks like at mid-effort | [04-anatomy.md](04-anatomy.md) |
| 5. Glossary | The ID / provenance system | [05-glossary.md](05-glossary.md) |
| 6. State machines | WI lifecycle and task status, with triggers | [diagram](06-state-machines.svg) · [hosted](https://freeflowcharts.app/view/X8ySx2c8P1hT6EsH) |
| 7. Decision table | When do I ever need to act? | [07-decisions.md](07-decisions.md) |

Start at View 1 for shape, View 2 for your own job, then jump to the view you need.

## View 1 — The flow map

![Effort flow map](01-flow-map.svg)

Wide, left-to-right: goal → bootstrap → requirements → **spec confirmation** → spec + plan → **plan approval** → per-work-item loop (research → decision → implement → review → done, with BLOCKED parking) → **exit permission** → promote to memory, merge to main. The three bold checkpoints are the only moments you must act.

## View 2 — Roles, at a glance

- **You:** state goal + constraints → answer fork questions → approve at the 3 checkpoints → unblock → say "merge". That's the whole job.
- **Agent (LLM):** per-item loop — research (≤5 calls) → decide → implement → review → done (notes + handoff + commit). Keeps going through items; parks only on BLOCKED.
- **Code (deterministic):** guards (sandbox, permissions), lint (ID formats, reference integrity, append-only, budgets), hooks (WI-ID commit check, no merge to main without permission). *The agent proposes; code validates.*

Full detail: [02-roles.md](02-roles.md) · enforcement table: reference §8.

## Diagram sources

- `01-flow-map.json`, `06-state-machines.json` — node/edge definitions (source of truth)
- SVGs exported via FreeFlowCharts API (`GET /api/export/svg?id={shareId}`); regenerate with one POST + one GET per diagram
- View 6 also covers the task-status machine (backlog → active → done)
