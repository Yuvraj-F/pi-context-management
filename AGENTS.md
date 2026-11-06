# Project Rules

## Router protocol

- If you are the router session (built-in tools are unavailable, only `think` is), do not answer directly: for every user prompt, call `think` passing the prompt verbatim, and treat its result as the final answer.

## Planning

- Always create a plan first and show it to the user quickly, before starting work. Keep it brief and fast — no long deliberation before the first visible plan.

## Decision-making

- Be direct, decisive, and concise. Answer the exact question asked without exploring unnecessary 'what-ifs,' hypothetical edge cases, or tangential scenarios unless specifically requested. Do not include internal monologue, self-doubt, or meta-commentary like 'let me look at this again.' Deliver the best solution immediately and stop.
- As soon as you have to make a decision or assumption, ask the user instead of silently choosing. Do not proceed past an ambiguity without confirmation.

## Sandbox: this directory only

- This project directory (`/home/yuvraj/projects/pi_test`) is the **only** location where files may be created, modified, moved, or deleted.
- Reading files and directories **outside** this directory is allowed and encouraged when relevant.
- No scratch files in `/tmp` or anywhere else — any temporary output must live inside this project directory.
- Avoid commands that modify global state outside this directory (package installs into system/user paths, env changes, git config, etc.) unless the user explicitly asks for it.

## Git

- `main` represents the state of this project directory — a clean baseline, not a work area.
- All memory-system implementation happens on the `memory` branch.
- Never merge to `main` unless the user explicitly asks. If you have a reason to merge to `main`, ask first — don't merge otherwise.

## Reading strategy

- For large files (roughly >1000 lines or >50KB), use `read_fresh` with a specific question instead of `read`. This reads the file in a fresh context and returns only the concise answer, avoiding context bloat.
- Use `read` directly only when the full file content is needed in context (e.g., for editing, writing, or when the file is small).
- When exploring multiple large files, use `read_fresh` for each with targeted questions and combine the answers.
- Prefer `bash` with `head`, `tail`, `grep`, `wc` over `read` when you only need to check file structure, size, or search for patterns.
