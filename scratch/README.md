# scratch

Throwaway space: one-off scripts, probes and disposable test projects. **Nothing in `ext/` imports from here and nothing
here is part of the product.** Durable tests live in `ext/*/test/` (`node --test ext/<name>/test/*.test.ts`); the real
end-to-end flow check is `ext/flow/test/e2e-rpc.mjs`.

Run any script from the project root with `node scratch/<file>.ts` (Node 22 type stripping, no build step). Scripts assume
the current directory is the project root.

## What is here

| Path | What it is | Tracked |
|---|---|---|
| `smoke/` | Small fixture project from the old thinker smoke tests (has its own README) | yes |
| `lint-real.ts` | Prints the lint result of this project's real memory store (`lint clean` when fine). Reusable | no |
| `record-*.ts`, `split-decisions*.ts`, `migrate-real.ts` | One-off maintenance of this project's memory store through the memory code paths (add entries, split a file, migrate). **Already applied; do not re-run** (adds are not idempotent) | no |
| `patch-*.py` | One-off source patches, already applied | no |
| `mig-run.ts`, `mig/` | Dry run of the old→new layout migration on a copy of the real store | no |
| `jiti-check.cjs`, `jiti-global.cjs` | Check that pi's loader (jiti) can import the extension from the repo path / from the installed global path | no |
| `sb.ts`, `probe-ext.ts` | Probes: which bash commands the sandbox blocks; which pi API calls work in print mode | no |
| `smoke-ctx.ts`, `smoke-ctx/`, `smoke-flow/`, `smoke-flow-rpc/` | Disposable projects for real-pi smoke tests. `smoke-flow-rpc/` is recreated on every run of the e2e driver | no |
| `diff-harness.ts`, `memory-index.orig.ts`, `memory-index.exported.ts`, `index-header.ts`, `think-fixed.ts` | Leftovers of the memory monolith → modules refactor (equivalence check). Obsolete | no |

Everything untracked in here can be deleted at any time; only `smoke/` is in git. Keep scratch files here, never in `/tmp`.
