# shared

Plumbing used by several extensions — one implementation instead of several that grow apart. Plain
modules, `node:*` imports only, tested with `node --test ext/shared/test/`. No pi imports; extensions
import these files directly (`../../shared/x.ts` from an extension's `src/`).

| File | What it does |
|---|---|
| `jsonl.ts` | Append-only JSON-lines writes; reads that tolerate a torn last line (crash mid-append must not hide earlier lines). Moved verbatim from flow-graphs; memory's audit and injection logs now use it too. |
| `hash.ts` | sha256 (string/bytes) and `hashFileAt` (file content hash, `undefined` when missing/not a file). Memory's store snapshots and binding staleness both key on it. |
| `path.ts` | `normalizePath` (cwd-relative → absolute, symlinks resolved when the path exists, file/dir detection), `underCwd`, `displayPath`. |
| `text.ts` | `clip` (whitespace-collapsed one-liner) and `clipTail` (trailing trim, structure kept) for prompts and packets. |

Rules for the code: same as the extensions — a behavior change needs a test; a module here must be
used by at least two extensions before it earns its place (don't grow a generic toolbox).
