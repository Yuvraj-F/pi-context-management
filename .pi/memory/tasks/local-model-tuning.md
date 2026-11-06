---
status: active
updated: 2026-11-05
---
# local-model-tuning

Goal: find server flags, AGENTS.md rules, skills and extension guards that keep the local Qwen 27B fast, small-scoped and non-rambling, always with the memory extension loaded.

## State
- Branch `evals`; harness + results in `evals/localmodel/` (`FINDINGS.md` is the full log, `results/SUMMARY.md` the table).
- Speed: `-np 1 --spec-type draft-mtp` gives ~55 tok/s vs 37 baseline; max ctx 65536 with q8 KV (16.2GB VRAM). np auto (4 slots) + MTP overflows VRAM and drops to ~10 tok/s.
- Behavior: vague prompts caused scope creep (0/18 pass). A 5-line terse AGENTS.md (`evals/localmodel/agents/terse.md`) fixed it (4/5 pass, ~3x less thinking, no regressions). Sampling flags inconclusive; `--reasoning-budget` no benefit.
- Server on :8080 is currently the eval server started by `evals/localmodel/serve.sh` with the recommended flags (pid in /tmp/llama-eval.pid).

## Next steps
- Try extension guards (tool-call budget, edit-scope allowlist, "one slice then stop") and a skill-based planning approach; compare against terse AGENTS.md on more vague/ambiguous cases and larger n.
- Test q4_0 KV at -c 81920 for quality; test more tasks (multi-file refactor, debugging with failing tests).
- Thinking-loop detector later (low priority: repetition ratio was <=0.09).
