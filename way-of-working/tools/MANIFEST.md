# Tool Manifest

One line per tool. This manifest is injected into agent context via AGENTS.md; it is the discovery mechanism.

| tool | usage | owns |
|---|---|---|
| `ffc` | `./tools/ffc create <diagram.json>` / `export <shareId> [--format svg\|png\|json\|mermaid] [--out F]` / `publish <diagram.json> [--format svg] [--out F]` | FreeFlowCharts API: endpoints, request shape, node/edge validation quirks, rate-limit tracking (30/hr, warns at 25), retries with backoff on 429/5xx. |

## Conventions

- New tools go in `tools/` as a single CLI with subcommands (no scattered per-endpoint scripts).
- Every tool owns its API's quirks, limits, and error mapping — raw calls are strictly worse.
- Tool state lives in `tools/.state/`.
