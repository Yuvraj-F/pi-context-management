# Project rules

Global rules (tell me the plan and wait for approval, commit as you go, scratch files in `./tmp`) apply here too. The
context-management extension enforces the sandbox (no writes outside this project) and the memory lock-down; project memory
is read and changed through the memory tools.

- Be direct and concise: answer the exact question, no meta-commentary.
- When a decision or assumption is needed, ask; don't choose silently.
- `main` is the clean baseline: work on a branch and never merge to `main` without explicit permission.
- For big files use `head`, `tail`, `grep` and `wc` to check structure before reading them whole.
- After changing an extension, run its tests (see README.md) and reload pi.
