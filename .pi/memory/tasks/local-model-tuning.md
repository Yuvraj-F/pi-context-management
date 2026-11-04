---
status: active
updated: 2026-11-05
---
# local-model-tuning

Goal: find server flags, AGENTS.md rules, skills and extension guards that keep the local Qwen 27B fast, small-scoped and non-rambling, always with the memory extension loaded.

## State
- Branch `evals`; harness + results in `evals/localmodel/` (see `FINDINGS.md`, `results/SUMMARY.md`).
- Baseline done (default server, with/without memory): scoped tasks pass 100%; vague prompt ("Improve this project.") fails 5/5 by scope creep and 8–20k chars of reasoning; occasional 7–21k-char thinking runaways; ~34 tok/s, no speculative decoding.
- Next: restart the server with `--spec-type draft-mtp`, sampling flags and `--reasoning-budget`, then re-run; then AGENTS.md/guards.

## Next steps
- Needs the user to stop the server on :8080 so `evals/localmodel/serve.sh` can restart it with other flags.
