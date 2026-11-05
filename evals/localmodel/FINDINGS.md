# Local model tuning — findings log

Model: Qwen3.8-27B (Q2_K_P, MTP GGUF) via llama.cpp router (`llama serve`), pi headless.
Goal: fewer overthinking loops / scope creep / oversized work; max tok/s; always used with the memory extension.

## How to reproduce
- Harness: `node evals/localmodel/run.mjs --label <name> [--memory] [--n 3] [--cases a,b] [--agents AGENTS.md] [--ext path] [--thinking lvl]`
  - Each run = fresh copy of `fixture/` in `scratch/eval-*` (deleted after), headless pi, scored from session jsonl + git diff.
  - `--memory` runs `/memory init` in the copy and loads `ext/memory/index.ts`.
  - Raw per-run rows: `results/<label>.jsonl`; table: `node summarize.mjs > results/SUMMARY.md`.
- Server restarts: `serve.sh <name> <flags>` (log in `results/server-<name>.log`). Record the flags per label below.
- Cases (`cases.mjs`): bugfix-scope, add-min, vague-big ("Improve this project."), strict-steps, trace-answer, add-tests.
  pass = correct AND stayed in scope (files/lines limits) AND obeyed explicit step limits.
- Metrics: secs, thinkChars (total reasoning), maxThink, rep (share of repeated 8-grams in reasoning), tools, files, +/- lines, tok/s = outTok/secs.

## Run log

### R1. base-default (server flags: `-ngl all --jinja -fa on -ctk q8_0 -ctv q8_0 -c 81920`, no sampling flags, no memory) n=3
### R2. base-default-mem (same server, memory extension + initialized store) n=2
See `results/SUMMARY.md`. Findings:
1. **Well-scoped tasks are fine.** bugfix-scope, add-min, strict-steps, trace-answer, add-tests: 100% pass, scope kept, 5–40 s typical.
2. **The failure is vague/open prompts.** vague-big ("Improve this project."): 0/5 pass in both configs. It makes 13–19 tool calls, edits 1–5 files (README, package.json, tests, util.js: up to ~54 added lines), reasons 8–20k chars, takes 90–205 s. It never asks a clarifying question or stops at a small step.
3. **Thinking is bimodal: occasional runaway.** The same prompt usually costs ~400 chars of reasoning but sometimes 7.5k (trace-answer, 107 s vs 10 s) or 21k (add-tests with memory, 169 s vs 32 s). These runs aren't loops (rep ≤0.06): the model just meanders. The runaways are the main time cost.
4. **Memory didn't change behavior measurably** on these cases (n=2 is small). No memory writes were triggered, only the injected contract+index (~1.7KB).
5. **Throughput: ~33–36 tok/s generation, ~240 tok/s prompt**, and no speculative decoding is active (`timings` has no draft_n). The model is an MTP build and the server has `--spec-type draft-mtp`, so this is the first speed lever.
6. Untuned server sampling defaults are temp 0.8, top-k 40, no penalties. Qwen's recommended values are lower-temperature, so sampling is the second lever.

### S1. Speed: MTP speculative decoding + context/VRAM tradeoff (`speed.sh`, curl `timings`, 3 prompts, thinking off, 400 tokens)
GPU = 16GB AMD (ROCm), model Q2_K_P. Server logs: `results/server-<name>.log`. Flags always `-fa on`, `--spec-type draft-mtp` where noted.
| config | gen tok/s (3 prompts) | VRAM used |
|---|---|---|
| baseline `-c 49152 -ctk/v q8_0` (np auto = 4 slots) | 37 / 37 / 37 | 14.9GB |
| `--spec-type draft-mtp -c 81920` (your ctx), np auto | **fails to load: OOM** (MTP context needs ~150MB more) | |
| `draft-mtp -c 49152`, np auto | 10 / 8 / 10 (**VRAM overflow -> far slower!**) | |
| `draft-mtp -c 24576 -np 1` | 60 / 48 / 63 | 14.4GB |
| `draft-mtp -c 32768 -np 1` | 54 / 49 / 67 | 14.8GB |
| `draft-mtp -c 40960 -np 1` | 61 / 49 / 64 | 15.1GB |
| `draft-mtp -c 49152 -np 1` | 66 / 45 / 61 | 15.5GB |
| `draft-mtp -c 65536 -np 1` (q8 KV) | 58 / 47 / 56 | 16.2GB (tight, 17.1 total) |
| `draft-mtp -c 81920 -np 1` KV q4_0 | 55 / 42 / 57 | 15.6GB |
| `draft-mtp -c 49152 -np 1 --spec-draft-n-max 2` | 63 / 48 / 63 | |
| same, `--spec-draft-n-max 5` | 59 / 40 / 57 | |
Conclusions: **`-np 1` + `--spec-type draft-mtp` gives ~+50% generation speed (37 -> ~55 tok/s)**; draft acceptance 40-60%. `-np 1` is essential (the router default of 4 slots wastes VRAM and breaks MTP at large ctx). Draft n-max 2-3 is best, 5 is worse. Context is bounded by VRAM: 65k with q8 KV just fits; 81920 only with q4_0 KV (quality impact of q4 KV untested). A VRAM overflow silently drops speed to ~10 tok/s, so check `rocm-smi --showmeminfo vram` stays under ~16.3GB.

## Next (planned, in order)
1. Server flags: `--spec-type draft-mtp` (speed), sampling (`--temp 0.6 --top-k 20 --top-p 0.95 --presence-penalty ...`), `--reasoning-budget N` (caps runaway thinking), `-np 1`, ubatch/batch. Measure tok/s with curl `timings` and the harness.
2. AGENTS.md terse rules; extension guards (tool-call budget, edit-scope allowlist, "one slice then stop"); vague-prompt handling (nudge to ask/plan small).
3. Thinking-loop detector (later, as agreed).
