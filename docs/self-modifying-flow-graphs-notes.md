# Self-Modifying Flow Graphs: Notes and Ideas

These notes collect ideas from a discussion about a system that can develop over time by editing its own workflow graph. Nothing here is a settled design. The document records the core idea, related work, design options, known pitfalls, and open questions.

## Index

1. [The core idea](#1-the-core-idea)
2. [Related work](#2-related-work)
3. [Offline search vs. online self-modification](#3-offline-search-vs-online-self-modification)
4. [Known pitfalls](#4-known-pitfalls)
5. [Code nodes, LLM nodes, and the graph format](#5-code-nodes-llm-nodes-and-the-graph-format)
6. [The boundary between framework and editable graph](#6-the-boundary-between-framework-and-editable-graph)
7. [Fitting this into the pi harness](#7-fitting-this-into-the-pi-harness)
8. [LLM nodes, context, and local models](#8-llm-nodes-context-and-local-models)
9. [The Self-Improvement Memory paper](#9-the-self-improvement-memory-paper)
10. [Relation to the existing pi memory system](#10-relation-to-the-existing-pi-memory-system)
11. [Memory caps and eviction](#11-memory-caps-and-eviction)
12. [Open questions](#12-open-questions)
13. [References](#13-references)

---

## 1. The core idea

A workflow is represented as a graph: nodes are stages, edges are paths between them.

The simplest possible graph is a single LLM node whose input is the user prompt and whose output is the response, looping back to the user:

```
user -> llm -> (loop) user
```

A slightly richer default might be:

```
triage -> llm -> (loop) triage
```

plus a universal edge that always exists: the user approval flow.

Over time, the system is allowed to edit this graph by adding and removing nodes and edges as it learns. Edits may require approval. The starting point is minimal, and structure accumulates only when it proves useful.

Two further properties came up:

- **Nodes can be code or LLM calls.** Not every node needs a model. A node might be a switch/case or an if/else on its input. Both kinds can be added through graph edits.
- **Nodes are defined by files.** The graph description refers to each node by the file that implements it (most likely code or a prompt template). The graph description and the node files are managed by a framework that is itself not editable through the self-modification mechanism.

## 2. Related work

This area is usually called *automated agentic workflow design* or *self-evolving agents*. Most work is close to, but not the same as, the idea above.

- **GPTSwarm** (Zhuge et al., 2024). Workflows as graphs of operations; optimizes edges and node prompts with reinforcement learning. Closest to the "nodes and edges" picture.
- **Flow** (2025). Updates its workflow during execution using AOV (activity-on-vertex) graphs, rather than in a separate offline phase.
- **ADAS** (Hu, Lu & Clune, 2024). A meta agent writes new agent designs as code and keeps an archive of what worked.
- **AFlow** (MetaGPT team). Monte Carlo Tree Search over workflows represented as code built from reusable operators (ensemble, review, revise, etc.).
- **SEW** (2025). Evolves both multi-agent topology and prompts.
- **Polymath** (2025). Task flow graphs plus code-based workflows, refined by a self-reflection-guided evolutionary algorithm without labeled data.
- **Gödel Agent** and **Darwin Gödel Machine**. Agents that rewrite their own code. Useful mainly for their failure modes, including agents gaming their own evaluation.
- **Voyager**. Does not rewire itself, but grows a library of verified, reusable skills. Often the more practical form of "developing over time".
- **DSPy**, **TextGrad**. Keep the graph fixed and optimize prompts inside nodes. A possible lower layer beneath structural edits.
- **LangGraph**. A runtime for cyclic graphs with mixed code and LLM nodes. Graphs are defined in Python; editing the graph definition itself is not a built-in concept.

## 3. Offline search vs. online self-modification

Almost all of the work above is **offline search**: a benchmark with a score, many candidate workflows generated and evaluated, the best one kept.

The idea in section 1 is **online self-modification**: one lineage, real use, no ground-truth score. The main safeguard in the literature, "only keep changes that measurably improve the score", is not available by default. Some form of evaluation has to be constructed, for example from user ratings, task success, or a set of saved sessions that can be replayed against a new graph version.

## 4. Known pitfalls

- **No fitness signal.** Without evaluation, edits are drift. This is arguably more important than the graph format.
- **Graph bloat.** Nodes are added far more readily than removed. Every lesson becomes another check, and latency and cost grow. Possible counters: a complexity budget, or pressure to prune nodes that rarely fire or don't change outcomes.
- **Overfitting to recent interactions.** A node added because of one unusual conversation runs on every future request. Requiring evidence across several episodes before structural changes is one mitigation.
- **Self-breakage.** Edits can create loops with no exit, unreachable nodes, or routing that sends everything to the wrong place. Mechanical validation before applying an edit catches much of this.
- **Undermining the core.** The approval edge, and the modification mechanism itself, need protection, or edits can eventually route around approval or weaken evaluation.
- **Reversibility.** Versioning every graph state (git-style) allows diffs, rollbacks, and tracing which edit caused a regression.
- **Credit assignment.** When an outcome is bad, it is unclear which node caused it. Per-node traces help.
- **Hidden latency.** With local models on one GPU, an edit that introduces a different model into the graph can add 20 seconds or more per pass through a model swap (section 8).

A recurring pattern in practice is two layers: a small, mostly frozen core (triage, act, respond, approval) on top of a growing library of subgraphs or skills that triage routes to. Most change happens in the library, and core topology changes are rare.

## 5. Code nodes, LLM nodes, and the graph format

### Existing formats

- **Microsoft Prompt Flow.** Very close in shape: `flow.dag.yaml` describes inputs, outputs, and nodes; nodes reference source files (`.py` for Python logic, `.jinja2` for prompts); nodes can have conditional activation. However, it only supports DAGs (no loops), and it is being retired: feature development ended April 20, 2026, with full retirement April 20, 2027. Useful as a design reference only.
- **Dify**, **Langflow**. Export graphs (YAML/JSON) with LLM, code, and if/else nodes, but are whole platforms and usually embed code inline instead of referencing files.
- **AWS Step Functions (Amazon States Language)**, **CNCF Serverless Workflow spec**. Mature declarative state machine formats. Step Functions' Choice state is a switch/if-else node.
- **Graphviz DOT**, **GraphML**, **JSON Graph Format**. Describe structure only, no execution semantics. Useful for visualization.
- **LangGraph**. Runtime rather than format; a loader can read a YAML description and construct a `StateGraph` from it.

No existing option combines file-referenced nodes, loops, and a protected framework, so a small custom schema is the likely route, either compiled to an existing runtime or executed by a custom one.

### A uniform node contract

One idea is to give every node, code or LLM, the same contract: state in, updated state plus a **branch label** out. Edges attach to labels. A switch node and an LLM triage node then look identical to the runtime; only how they choose the label differs.

Example sketch:

```yaml
version: 7
entry: triage
state_schema: schemas/state.json

nodes:
  triage:
    type: llm
    prompt: nodes/triage.jinja2
    outputs: [chat, code_task, needs_info]

  route_by_lang:
    type: code
    file: nodes/route_by_lang.py      # exports run(state) -> (state, label)
    outputs: [python, other]

  respond:
    type: llm
    prompt: nodes/respond.jinja2
    outputs: [done]

  user:
    type: builtin
    protected: true
    outputs: [next]

edges:
  - {from: triage, on: chat, to: respond}
  - {from: triage, on: code_task, to: route_by_lang}
  - {from: triage, on: needs_info, to: user}
  - {from: route_by_lang, on: python, to: respond}
  - {from: route_by_lang, on: other, to: respond}
  - {from: respond, on: done, to: user}
  - {from: user, on: next, to: triage}
```

Declared `outputs` make mechanical checks possible: every label has an edge, every node is reachable, every loop passes through `user`.

## 6. The boundary between framework and editable graph

The framework (runtime, validator, approval flow, built-in nodes) is meant to be outside the reach of self-modification. Ideas for making that boundary structural rather than conventional:

- **Separate locations.** Framework files live apart from the editable graph description and node files.
- **Edits through operations, not file writes.** Graph changes arrive as operations such as `add_node`, `add_edge`, `remove_node`, `update_node_file`. The framework validates them, routes them through approval, writes them, and versions the result. Nodes and edges marked `protected` are rejected regardless of the request.
- **Sandboxed code nodes.** Code nodes amount to arbitrary code execution, so running them in a subprocess or container with a timeout, no network by default, and only the passed state is one way to contain them. The framework also checks that the returned label is among the node's declared outputs.
- **Replay before switching versions.** A new graph version can be tested against saved past sessions before it goes live.

## 7. Fitting this into the pi harness

### What pi extensions are

Pi extensions are TypeScript modules that add executable behavior: tools, commands, event handlers, model providers, session state, terminal UI. They are discovered globally from `~/.pi/agent/extensions/` and per project from `.pi/extensions/`. Project-local extensions load only after the project is trusted.

### Nodes as project-local extensions?

The question was whether graph nodes should be project-local pi extensions in `.pi/extensions/`. Considerations against it:

- Extensions run in pi's process with the same access as any other extension. A node implemented as an extension could hook the same events as the framework, register conflicting tools, or alter shared state. The framework boundary would become a convention.
- The trust gate is per project, so once a project is trusted, anything later written to `.pi/extensions/` is trusted too.

### An alternative split

- **One global extension as the framework.** Lives in `~/.pi/agent/extensions/`. Loads and runs the graph, owns the default nodes, approval flow, validator, and improvement records, and registers the graph-editing operations.
- **Nodes as data and scripts.** For example `.pi/flow/graph.yaml` and `.pi/flow/nodes/`. LLM nodes are prompt templates; code nodes are scripts run out of process with a stdin/stdout contract.
- **A separate, human-reviewed tier for real extensions.** When something genuinely needs a pi capability (such as a new tool for the main loop), it is proposed as an extension and installed manually after review. Graph edits can be routine; changes to pi itself stay deliberate.

### Direct writes

Graph-editing operations don't by themselves prevent direct writes to the flow directory through pi's built-in write, edit, or bash tools. Extensions can intercept tool calls, so write and edit calls targeting protected paths can be blocked. Bash is harder, since arbitrary shell commands can't be reliably parsed. A real guarantee would need something like a container with the framework and flow files mounted read-only, with writes routed through the framework's process. Short of that, interception is a guardrail rather than a security boundary.

### Depth of integration

One framing: integrate the runtime deeply, the nodes shallowly. The framework hooks pi's events and uses pi's libraries to run nodes, while node files stay independent of pi's API, so they remain portable and the self-improvement logic doesn't depend on pi internals.

Another framing describes three levels:

| Level | Meaning | Assessment |
|---|---|---|
| External | Graph runs independently; pi is only an interface | Too disconnected |
| Extension | A pi extension runs the graph and exposes tools | A reasonable starting level |
| Deep | Graph replaces or controls pi's internal agent loop | Likely premature |

### What stays a genuine pi extension

Things that really are pi integrations: graph inspection tools, commands such as `/graph` and `/evolve`, displaying the current architecture, approval dialogs in pi's UI, and connecting graph execution to pi's session lifecycle.

### Flow UI

Pi exposes ways to build custom terminal UI, so the extension can show the flow running inside the pi session: every node's output, whether code or LLM, is visible as it runs. Model switches made through pi's normal model selection also show up in pi's standard UI automatically, with no custom code. The flow UI is a natural place to show which model each LLM node ran on and how long any swap took, and the same per-node data can feed traces and the provenance in improvement records, so the costs shown on screen are the same costs the improvement process sees.

### The evolution process is not a node

The process that proposes, evaluates, and selects graph changes can run separately from the graph it modifies, with its own context, rather than being one more node inside it. This mirrors the paper's split between the optimizer and the task-solving policy (section 9), and avoids a graph that can rewire the part of itself that decides how it gets rewired. Execution history (what happened while doing tasks) and improvement history (what happened when the architecture changed) stay separate for the same reason.

## 8. LLM nodes, context, and local models

### Context is the node's input

An LLM node's input is not just the user prompt. It is the entire context the model receives. A node definition can therefore act as a *context recipe*: system prompt template, which state fields are included, how much conversation history (none, last N turns, a summary), which memory sections, which tools are available, and which model runs it. Controlling the context completely is the main reason to treat an LLM node as its own run.

```yaml
nodes:
  plan:
    type: llm
    model: qwen3-32b            # optional override; omitted means the session's model
    system: prompts/plan.jinja2
    context:
      history: last_3
      state: [task, constraints]
      memory: [decisions, pitfalls]
    tools: [read, grep]
    outputs: [ready, needs_info]
```

### A run is not a new pi session

Pi is layered: `pi-ai` is the unified LLM API, `pi-agent-core` adds the agent loop with tool calling, and `pi-coding-agent` is the CLI with sessions and extensions. `pi-agent-core` is an in-process library with an `Agent` class, and it applies an optional `transformContext` step to the messages just before each provider request.

This suggests LLM nodes can run inside the already-running pi process instead of starting new pi sessions:

- **Single-shot nodes** (classification, extraction, a yes/no decision) as a plain `pi-ai` call with a constructed message list.
- **Tool-using nodes** as a fresh in-process `Agent` instance with its own message list and tool set.
- **The main conversational node** as pi's own loop, possibly shaped through context hooks.

None of these start a process. Which of these APIs are reachable from inside an extension, and how stable they are across pi versions, is unverified. The package scope also moved from `@mariozechner` to `@earendil-works` at some point.

With this, the remaining startup cost is not pi but the model server.

### Local model setup

- A single GPU (Radeon RX 9070 XT, 16 GB VRAM).
- A custom extension, `pi-local-router`, manages local model servers so local models are selectable like API models. It lists available local models; selecting one starts the right server and loads the model; switching models stops and starts servers as needed. It is extensible and currently supports llama.cpp (Vulkan and ROCm builds) and Strata.
- One server at a time, one model at a time, no parallel users.
- A lease system: a server stays up only while actively leased. Closing a session releases the lease and stops the server, so a new session picking the same model waits for a cold start (about 20 seconds).

### Consequences for graph execution

**Model swaps are the dominant cost.** Each node using a different model than the previous one triggers a swap of 20 seconds or more. A loop alternating between two models pays that twice per pass. Some ways to think about it:

- Code nodes for decisions that don't need a model at all, which costs nothing.
- Counting model switches as a cost, both in validation (a warning when an edit introduces a switch) and in evaluation (latency as part of the outcome), so the improvement process sees the trade-off. Recording the models involved in each attempt's provenance fits here too.

**Strictly sequential execution.** With one server and no parallelism, parallel branches in the graph gain nothing for LLM nodes. The runtime can treat LLM nodes as serialized; code nodes can still run alongside.

**Prompt cache churn.** Even with the same model, different nodes send different contexts. llama.cpp's server reuses a cached prompt prefix, so switching between very different contexts means re-processing the prompt each time. Ideas worth checking against llama.cpp's actual options: keeping stable content (system prompt, tool definitions) at the start of each context and variable content at the end; multiple server slots so several node contexts stay cached at once, at the cost of splitting the context memory between them; and llama.cpp's slot save/restore feature for parking a context on disk.

**Context window per model.** A context recipe has to fit the model that runs it, which on 16 GB VRAM constrains model size and context length together.

### The session model as the default

Because the graph runs inside a pi session, the model selected for that session is the natural default. LLM nodes have no model attribute by default and simply use it. Most graph runs then never swap, and the server stays up because the session already holds its lease. A node names its own model only when that is genuinely beneficial, and the override has to justify its swap cost.

This also keeps graphs model-agnostic: the same graph works when a different session model is picked. The paper's finding still applies, though (section 9): a graph evolved under one model can perform worse than the seed graph under another, so the session model each improvement attempt ran under belongs in its provenance.

### Overrides through pi's normal model selection

Overrides switch models through pi's existing model selection API rather than through separate machinery. That path already works and is tested, and the local router already handles a model switch as stopping, starting, and swapping while keeping the lease with the session. Separate machinery doing the same thing didn't seem worth it.

### Base model and loaded model

During a graph run, the runtime tracks two things:

- **Base model:** the session's model, recorded once when the run starts. The scope is the graph run, not the individual node.
- **Loaded model:** whatever is currently on the server.

A node without a model attribute means "the base model", not "whatever is loaded". Before each LLM node the target is the node's override if it has one, otherwise the base model, and a switch happens only if the target differs from what is loaded. At the end of the run, the base model is restored if needed.

```
on run start:     base = current session model
before LLM node:  target = node.model ?? base
                  if target != loaded: select(target)
on run end / error / abort:
                  if loaded != base: select(base)
```

Restoring lazily like this, instead of switching back right after every override node, avoids wasted swaps when consecutive override nodes use the same model, or when an override node is followed only by code nodes. Without the base/loaded distinction, a no-model node after an override would silently run on the override model.

The restore also runs when a run errors out or is interrupted, so the session never stays on an override model.

An open detail: if the session model is changed by hand while a run is in progress, the runtime could either treat that as the new base (manual intent wins) or ignore it and restore the original base at the end. Treating it as the new base seems more natural; either works if consistent.

### Leases between sessions

The lease system still means that closing one session stops the server, so a new session picking the same model waits for a cold start. An idle grace period before shutdown (linger instead of immediate stop) would cover that case. This is a router concern, separate from graph execution.

## 9. The Self-Improvement Memory paper

**Paper:** Yu et al., "Self-Improvement Memory Enables Continual Recursive Self-Improvement", arXiv:2611.18856 (November 2026).

### Setting

Harness optimization is usually studied with a fixed model and benchmark. The paper studies **continuing** optimization after the model or benchmark changes (Continual Recursive Self-Improvement, CRSI). The core observation: an evolved harness alone doesn't explain why earlier edits were made or how they performed, so the optimizer can't tell which parts to keep or revise.

### The loop

Each round, an evaluator runs the current harness on a set of tasks and collects scores, traces, and errors. A **proposer** generates several candidate harnesses. A **selector** screens candidates before running them and chooses among the evaluated ones, weighing performance, complexity, domain specificity, and regression risk. If nothing is accepted, the harness stays as it was.

### Self-Improvement Memory (SIM)

SIM is memory for the optimizer, not for the task-solving agent.

- Each entry is a **root-cause hypothesis** (e.g., premature completion) with an ordered list of **attempts**.
- Each attempt stores the change and its rationale, **predicted and observed outcomes**, and **provenance** (domain, benchmark, policy model, round).
- Predictions of which tasks an edit will fix are recorded **before** evaluation and checked afterward.
- Every proposal must cite an existing root cause or name a new one.
- Only the accepted candidate is recorded, including its measured results even when it regressed or failed to fix what it predicted. Earlier attempts are never removed. Entries with identical root-cause text are merged without losing history.
- The proposer receives the complete memory in its system prompt, and the selector reads the same record. No retrieval or truncation.

### Findings relevant here

- **Full history beats diagnoses alone.** Keeping only root causes had mixed effects (from 1.82 points below to 2.40 above no memory), while the full record finished highest in all six cross-dataset settings.
- **Model changes can make an evolved harness worse than the seed.** An Opus-evolved harness scored below Gemini's unmodified seed harness in every domain when first run with Gemini. Keeping the seed graph as a permanent baseline, and recording the model in provenance, follow from this.
- **Requirements transfer; implementations need revision.** In one case, memory let the optimizer keep an inherited completion check's purpose while adding new checks. Without memory, the run kept tightening the check, repeatedly repaired deadlocks it caused, and misattributed the inherited check to itself. Recording why a node exists, separately from how it is implemented, mirrors this.
- **Evaluator gaming.** The authors note that a self-modifying harness could satisfy the evaluator without solving the task, and kept held-out feedback away from the optimizers.
- **Coding result.** Across ten paired runs, continuing with SIM beat continuing without it in 9 of 10, by 2.36 points on average.

### Differences from the setting in section 1

- The paper uses benchmarks with frozen verifiers and a clean evolve/held-out split. Online use has neither by default; something equivalent would need to be built, for instance from saved sessions split into a visible part and a held-out part.
- The paper studied compatible harness interfaces and fixed optimizer procedures.
- Full memory in every prompt works for ten rounds but won't scale to months of use. Summarization or retrieval would eventually be needed; the paper doesn't test either.

### Example record shape

```yaml
- id: rc-004
  root_cause: "Triage sends multi-step coding requests to plain chat"
  attempts:
    - round: 12
      change: "add node classify_complexity (code) before triage"
      rationale: "keyword + length heuristics catch most misroutes cheaply"
      predicted: [session-0318, session-0402]
      observed: {fixed: [session-0318], regressed: [session-0511]}
      provenance: {model: qwen3-32b, graph_version: 12, date: 2026-12-08}
      accepted: true
```

In this shape, `change`, `rationale`, and `predicted` come from the proposer, while `observed` and `provenance` are filled in by the framework after replay, so performance isn't self-reported.

### Related references from the paper

Closer to an online, during-use setting (not read in detail):

- Karten et al., "Continual Harness: Online Adaptation for Self-Improving Foundation Agents", arXiv:2605.09998.
- Liu et al., "Adaptive Auto-Harness: Sustained Self-Improvement for Agentic System Deployment on Open-Ended Task Streams", arXiv:2606.01770.
- Shi et al., "PluginRSI: Recursive Improvement of Agent Harnesses with Reusable Plugins", arXiv:2609.32423. Relevant to the nodes-as-plugins question.

## 10. Relation to the existing pi memory system

### The existing system

- Lives in the project's `.pi/memory/`, with `overview`, `findings`, `pitfalls`, `decisions`, and `index` markdown files.
- Structure and limits are enforced; files are only edited through tools.
- A tasks feature: each task under `.pi/memory/task/` has the same file set as the top level.
- A forced memory checkpoint after any edit, write, or bash call, prompting a memory record if the turn had none.
- Stale information is mostly caught during normal work, with occasional explicit sweeps.

The idea is to fold SIM's ideas into this system rather than layer a separate framework on top.

### Natural fit

The task structure maps onto a SIM entry:

| SIM concept | Memory file |
|---|---|
| Root-cause hypothesis | overview |
| Attempts with rationale | decisions |
| Observed outcomes | findings |
| Regressions, failed fixes | pitfalls |

This suggests a third scope beside the top level and tasks, such as `.pi/memory/harness/<root-cause-id>/`, using the same files and tools. One difference: tasks get finished, while root causes recur and should stay open or be easy to reopen, so later attempts land next to earlier history.

### Tensions

- **Bounded size vs. history.** Compressing old entries into conclusions resembles the paper's "root causes only" condition, which showed mixed results. Options: compact one-line attempt records, archiving instead of deleting, or no cap for this scope. Loading a summary first and the full entry on demand is a reasonable adaptation but untested by the paper.
- **Stale sweeps vs. append-only.** Updating stale facts is right for current project state. In harness memory, a reverted edit or failed fix is evidence, not staleness. One option is splitting each entry into a current-state part (updatable) and a history part (append-only).
- **Outcome authorship.** Project memory is written entirely through agent-facing tools. Observed outcomes in harness memory are better written by the framework from replay results, so edits aren't graded by whoever proposed them.

### Existing hooks that fit

- **Checkpoints.** The paper's "predict before evaluating" step resembles the forced checkpoint: a graph-edit operation could require a root-cause id and predictions as parameters, so no graph edit happens without its record.
- **Approval.** In the paper the selector reads the same memory as the proposer. At approval time, showing the cited root cause's history beside the diff serves the same purpose.

### Optimizer memory vs. task memory

The paper keeps these separate. Project memory describes the project; harness memory describes how the system itself works. Sharing files and tools is compatible with keeping them in separate scopes, and with loading harness memory only when graph changes are being proposed or reviewed.

## 11. Memory caps and eviction

What is known about the current limits:

- Caps on the length of headings and task names. These seem compatible with SIM; short, consistent root-cause names help, since the paper merges entries with identical root-cause text.
- Fairly lenient overall character limits.
- Entries can be marked stale or superseded. When a file reaches a line or character limit, old, stale, and superseded entries are removed first.

The eviction rule is the main point of friction. For project memory it is the right priority. For harness memory it is backwards: a superseded attempt is precisely what SIM keeps. Removing the cap for the self-improvement scope was considered acceptable. "Superseded" and "reverted" can remain useful statuses without triggering deletion, and archiving is an alternative to deletion.

The exact details of the caps and eviction weren't recalled, so a closer look at the implementation would be needed. Points that determine how much would change:

- Whether eviction is decided in one shared place or repeated per file type.
- Whether limits are per file or per scope.
- Whether a superseded entry links to its replacement (which would already resemble an attempt chain).
- Whether anything marks entries stale automatically.
- Whether tools can distinguish framework calls from other calls, so outcome fields can be framework-only.

## 12. Open questions

- What evaluation signal is available in everyday use, and how is a set of replayable sessions built and split?
- How strict should structural changes be: single-episode evidence, or repeated evidence across sessions?
- How much of the core topology, if any, should ever be editable?
- How is harness memory kept useful as it grows beyond what fits in a prompt?
- How are code nodes sandboxed in practice on the local machine?
- How does an evolved graph behave when the local model is swapped, and how is it compared against the seed graph?
- Where do graph-level edits end and pi-extension-level changes begin?
- Which pi libraries (`pi-ai`, `pi-agent-core`) can be called from inside an extension, and how stable are those APIs?
- How long should a model server linger after the last lease ends?
- If the session model is changed by hand mid-run, does it become the new base model?
- How should the cost of model swaps weigh against the benefit of using a specialized model for one node?

## 13. References

- Hu, Lu & Clune (2024). *Automated Design of Agentic Systems.* arXiv:2408.08435.
- Zhuge et al. (2024). *GPTSwarm: Language Agents as Optimizable Graphs.*
- Zhang et al. (2024). *AFlow: Automating Agentic Workflow Generation.*
- *Flow: Modularized Agentic Workflow Automation* (2025). arXiv:2501.07834.
- Liu et al. (2025). *SEW: Self-Evolving Agentic Workflows for Automated Code Generation.* arXiv:2505.18646.
- Ho et al. (2025). *Polymath: A Self-Optimizing Agent with Dynamic Hierarchical Workflow.* arXiv:2508.02959.
- Wang et al. *Voyager: An Open-Ended Embodied Agent with Large Language Models.*
- Zhang et al. *Darwin Gödel Machine: Open-Ended Evolution of Self-Improving Agents.*
- Yu et al. (2026). *Self-Improvement Memory Enables Continual Recursive Self-Improvement.* arXiv:2611.18856.
- Microsoft Prompt Flow documentation (flow.dag.yaml, retirement notice).
- Pi extensions documentation: https://pi.dev/docs/latest/extensions
- Pi agent core documentation (`pi-agent-core`, `Agent` class, `transformContext`).
