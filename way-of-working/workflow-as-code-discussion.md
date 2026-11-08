# Workflow-as-code: prompt & response

## Prompt (user)

> Ooh I think this is a perfect example to help improve the workflow. You have explored the api and found issues with it. This is not stored anywhere (especially because this directory doesnt have memory setup). So he next time you use the api you would likely make the same mistakes. Even if we had memory setup, the memory system itself is non deterministic as an llm agent looks at the reuest nd finds relevant memories. So the ideal would be, whenever an agent discovers such a thing, following the idea of maximising programatic enforcement, the agent would creat a tool or just a script and update the workflow so in the future, all use of the api happens through the script or tool. This is jsut project level self improvement for the agent. But the problem is that it still relies on the agent in the future being able to reliably call the tool or script every time which might be ok for small prpject nd few of such tools but if there are many of them the chance of agent missing it is high. I wonder if it is a good idea to have something where, when an agent is working, they are strictly working in a controlled workflow which is programattic and calls for llm based agent work when the flow asks for it. Then we have a flow/path which is a self improvement path and that path allows the agent to update its own workflow and reload it.

## Response (agent)

Yes — it's a good idea, and it's the logical extension of a principle you already have: your way-of-working doc splits everything into *agent lane* (LLM judgment) vs *code lane* (deterministic enforcement). The missing step is applying that split to **the workflow itself**: the flow becomes data, a deterministic runner executes it, and the LLM is invoked as a function at defined points. Your instinct about the discovery problem is the key insight, so let me address that first.

### The discovery problem: don't rely on memory, remove the choice

The diagnosis is right on both counts — scripts are forgotten, and even a perfect memory system is non-deterministic lookup. The fix is the same principle as the guards: **make the tool the only path, not the preferred path.**

Three mechanisms, strongest last:

1. **Manifest injection, not recall.** A `tools/` directory with a one-line-per-tool manifest. The runner (or AGENTS.md) injects the manifest into the agent's context every round. Discovery becomes guaranteed — it works even with zero memory. This directly solves "many tools → chance of missing one is high": you don't scale memory, you scale an always-present list.

2. **Guard the bypass.** A bash hook that blocks direct `curl`/`wget` to known external endpoints (or, more generally, any command that isn't a registered tool call). The agent *can't* hit the FreeFlowCharts API raw — it gets an error telling it to use `tools/ffc.sh`. Same pattern as the sandbox guard.

3. **Tools own their secrets/config.** If the script holds the endpoint details, rate-limit tracking, and retry logic, a raw curl isn't just discouraged — it's strictly worse. Rate limits specifically (the 30/hour limit) are exactly the kind of state a tool should own: the tool tracks usage, refuses when over budget, retries on the "All nodes must have an 'id' field" class of errors. That class of bug — discovered by trial, relearned every session — is what tools are *for*.

### The controlled workflow

Concretely, the shape is:

- **Workflow = data** (`workflow.yaml`: ordered steps, each with `type: llm | code | checkpoint`, the prompt or command, exit criteria). Not code — that's what makes it safely editable by the agent.
- **Runner = deterministic code.** Holds state (current step, active WI, artifacts), validates transitions, calls the LLM at `llm` steps, runs tests at `code` steps, pauses at `checkpoint` steps for the user.
- **Self-improvement path:** the agent's write access extends to workflow data and `tools/`. Reload is natural if the runner re-reads the workflow at every step boundary (never mid-step) — that's the safe point. Safety comes from what's already designed: git versioning + lint + a human checkpoint on workflow changes (the spec-confirmation gate, applied to the workflow itself). That gate is what makes self-modification trustworthy — without it, the agent's workflow edits drift silently.

### Caveats (the honest ones)

- **Value scales with repeatability.** Phases that repeat across efforts (the WI loop) justify runner steps; one-off exploration doesn't. Wrap the repeatable skeleton, leave exploratory work loose.
- **Self-modification needs the same discipline as code.** Workflow changes should carry provenance (the R/F/D IDs) or you lose the ability to answer "why does the workflow do this?" later.
- **Keep the tool layer small and generic.** A registry of well-tested scripts beats many bespoke ones — each tool is a surface the manifest must describe and the guard must cover.

### Suggested incremental path (decisive)

1. **Now, cheap:** `tools/` + manifest + AGENTS.md rule ("all external API calls go through `tools/`; register a new tool when you discover an API") + bash guard on direct curl. Port FreeFlowCharts to `tools/ffc.sh` as the first citizen — it's the discovered case sitting in front of you.
2. **Next:** the runner for the way-of-working phases, with the flow map (View 1) as the source of truth for step ordering.
3. **Last:** the self-improvement path (agent-editable workflow + reload + checkpoint gate), because it's only safe once 1 and 2 exist.

Open question: should this be recorded as a backlog task in the memory system ("workflow-as-code with tool registry and self-improvement path"), and should step 1 be built on the `way-of-working` branch or a new one?
