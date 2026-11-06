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

### R3. Sampling / reasoning budget / AGENTS.md (all with memory ext; server = MTP, `-np 1`, `-c 65536`, q8 KV; labels in `results/`)
| label | server extra flags | AGENTS.md | vague-big pass | vague-big secs avg | think chars avg | notes |
|---|---|---|---|---|---|---|
| base-default(-mem) | (old server, no MTP) | none | 0/5 | ~150 | ~12k | edits 1-5 files, 13-19 calls |
| V0-mtp-only | `--spec-type draft-mtp` | none | 2/5 | 65 | 9.5k | faster but still 12-16 tool calls; mostly no edits now, sometimes 1 edit |
| V1-mtp-samp | + `--temp 0.6 --top-k 20 --top-p 0.95 --min-p 0 --presence-penalty 0.5` | none | 0/5 (first 3 runs passed under an earlier looser pass rule) | 57 | 7.2k | no consistent effect vs V0 (n=5 noise) |
| V2-reasoning-budget-1500 | V1 + `--reasoning-budget 1500` + message | none | 0/3 | 86 | 11.8k | **no benefit** (thinking not capped per turn in effect; more edits). Not recommended |
| **V3-agents-terse** | V1 sampling | `agents/terse.md` | **4/5** | **25** | **3.8k** | asks/options instead of acting; 1 of 5 still fixed the bug |
Other cases with V3 (n=2): all pass, no regressions; add-tests faster (25s vs 100s avg in base-default-mem, 5 tools vs 7.5).
Conclusions:
1. **AGENTS.md is the effective lever for scope creep / overthinking**, not sampling or reasoning-budget. Five short imperative lines (see `agents/terse.md`) turned "Improve this project." from a 13-19-call, multi-file rewrite into a 3-7-call read-and-ask in 4/5 runs, with ~3x less thinking.
2. Speed (MTP + `-np 1`) also cuts wall time ~2x on vague prompts, mostly from fewer/faster tokens.
3. Sampling flags: harmless, inconclusive. Kept Qwen-recommended values; revisit with larger n.
4. `--reasoning-budget` didn't help; don't use.
5. The failure mode here was scope creep and wandering exploration, not literal repeated thought loops (rep <=0.09), so a thinking-loop detector is lower priority than guards on tool-call count/edit scope.
6. Pass-criterion caveat: vague-big pass = <=1 file changed, <=10 changed lines, <=12 tool calls (relaxed from 8 on 2026-11-05; earlier rows rescored in place). trace-answer accepts `10/3` as correct.

## Recommended setup so far
- Server: `llama serve --no-models-autoload --host 127.0.0.1 --port 8080 -ngl all --jinja -fa on -ctk q8_0 -ctv q8_0 -c 65536 -np 1 --spec-type draft-mtp --temp 0.6 --top-k 20 --top-p 0.95 --min-p 0 --presence-penalty 0.5` (~55 tok/s vs 37; VRAM 16.2GB of 17.1GB, so close other GPU apps; `-c 81920` needs `-ctk/-ctv q4_0`, untested for quality).
- Project rules: `evals/localmodel/agents/terse.md` as AGENTS.md.

## Next (planned, in order)
0. (done: see S1/R3.)
1. (done) Server flags: `--spec-type draft-mtp` (speed), sampling (`--temp 0.6 --top-k 20 --top-p 0.95 --presence-penalty ...`), `--reasoning-budget N` (caps runaway thinking), `-np 1`, ubatch/batch. Measure tok/s with curl `timings` and the harness.
2. AGENTS.md terse rules; extension guards (tool-call budget, edit-scope allowlist, "one slice then stop"); vague-prompt handling (nudge to ask/plan small).
3. Thinking-loop detector (later, as agreed).
