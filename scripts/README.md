# scripts — repo and machine maintenance

Small bash scripts. Run them from the repo root (`build-updates.sh` changes into the repo root itself, so it works from
anywhere). Each script starts with a header comment stating its usage; this file is the overview.

| Script | Use | Needs |
|---|---|---|
| [`build-updates.sh`](build-updates.sh) | `bash scripts/build-updates.sh [output-path]` — rebuild the reviewer package's code file | bash only |
| [`uninstall-librarian.sh`](uninstall-librarian.sh) | `sudo bash scripts/uninstall-librarian.sh` — stop and disable the old memory-librarian daemon | root, systemd |

## build-updates.sh

`updates/` is the folder handed to the second reviewing agent, which has no repo access and a hard limit of 20 files for
the whole folder. The script concatenates the verbatim `ext/flow-graphs` source into **one** file, each original file
introduced by a `/* ===== FILE: <path> ===== */` header:

1. `src/*.ts` modules in dependency order (types, loader, engine, artifacts, capture, records, scan, guard, editFlow,
   init, seed, validators),
2. the pi adapter `index.ts`,
3. `src/validators/*` (`util.ts` first, `index.ts` last).

- **Output:** `updates/code-all.ts.txt` by default, or the path you pass (parent directories are created). Nothing else is
  written, and the script is safe to rerun. It prints the output path and line count.
- **When to run:** after a material change to `ext/flow-graphs`, together with refreshing the hand-written docs in
  `updates/` (`README.md`, `implementation.md`, `decisions.md`, `open-questions.md`), which the script does not touch.
- **It fails on purpose** (exit 1, message `build-updates: <file> is not in src_order`) if a `src/*.ts` file exists that the
  script does not list. Fix: add the module's name to the `src_order` array at the top of the script, in dependency
  position. This is what stops a new module from being silently left out of the package. New validator files need no
  change; they are picked up automatically.
- To test without touching `updates/`: `bash scripts/build-updates.sh tmp/code-all-test.txt`.

## uninstall-librarian.sh

Retires the memory-librarian daemon. The librarian (a model-backed memory service) was dropped on 2026-11-27 because it
cost a model context switch on the single llama slot, and was superseded by memory v2 in `ext/memory`, which makes no
model calls. Run once, as root:

```
sudo bash scripts/uninstall-librarian.sh
```

It stops and disables `pi-memory.service`, removes the unit file, reloads systemd and resets the failed state. It
**keeps** `/opt/pi-memory` (the stores and daemon files), the `memory_agent` user and the `pi-memory` group, so old stores
stay readable for migration. It refuses to run without root (`run with sudo`). Full removal is a separate manual step,
for after every store is migrated:

```
sudo userdel memory_agent; sudo groupdel pi-memory; sudo rm -rf /opt/pi-memory
```

## Adding a script

Start with `#!/usr/bin/env bash`, a header comment giving purpose and usage, and `set -euo pipefail`; make it fail with a
clear message rather than half-succeed; add a row to the table above.
