/**
 * flow-graphs — the workflow as a validated, agent-editable graph (replaces flow's hardcoded topology).
 *
 * Layers:
 *   framework (src/*.ts)   pure modules: types, loader, validators, scan, records — no ExtensionAPI imports, tested with fakes
 *   adapter (index.ts)     pi wiring: commands, hooks, node wrapper, dialogs
 *   editable layer         <project>/.pi/graph/nodes/  — graph file + node code; agent-writable, never auto-loaded by pi
 *   records                <project>/.pi/graph/records/ — attempt records (SIM fields) + approved-content hashes
 *
 * Safety model: everything in .pi/graph/nodes/ is agent-writable, so validation runs on LOAD (not only on edit) and the
 * loader refuses files whose content hash differs from the hashes recorded at approval time.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { advance, checkOutput, nodeOf, planNode, renderInputs, startRun, type RunState } from "./src/engine.ts";
import { graphDir, recordsDir, loadGraph, hashFile, readApprovedNode } from "./src/loader.ts";
import { runCodeNode, DEFAULT_CODE_TIMEOUT_MS } from "./src/code-worker.ts";
import { stageCopy, stagingDir, validateStaged, applyStaged, stagedChanges, graphDiff, stagingHashes } from "./src/editFlow.ts";
import { runEditValidators } from "./src/validators.ts";
import { installSeed } from "./src/init.ts";
import { appendEvent, readEvents, unfinishedRuns, type RunEnd } from "./src/events.ts";
import { GRAPH_REFERENCE } from "./src/reference.ts";
import { enterNode, missingRequiredFor, recordArtifacts, resolveInputs } from "./src/artifacts.ts";
import { entriesSince, lastTurnText, sessionRef, type EntryLike } from "./src/capture.ts";
import { readEdits, readVersion } from "./src/records.ts";
import { coveredEditsForRun } from "./src/coverage.ts";
import type { EditRecord, NodeTrace, Prediction, RunRecord } from "./src/types.ts";
import { changed, graphPathReason, guardActive, guardDirs, restore, snap, type Snap } from "./src/guard.ts";

/** Run state lives in the records dir: run-state.json. Absent or node=null → not running. */
const runStatePath = (project: string) => join(recordsDir(project), "run-state.json");
const readRunState = (project: string): RunState | null => {
  try {
    const s = JSON.parse(readFileSync(runStatePath(project), "utf8")) as RunState;
    return s.node ? s : null;
  } catch {
    return null;
  }
};
const writeRunState = (project: string, s: RunState | null) => {
  if (!existsSync(recordsDir(project))) return;
  writeFileSync(runStatePath(project), JSON.stringify(s ?? { node: null, startedAt: "", steps: 0, lastLabel: null }, null, 2));
};

/** Append a run event; logging must never break a run. */
const logEvent = (project: string, runId: string | undefined, type: string, data: Record<string, unknown> = {}) => {
  if (!runId) return;
  try {
    appendEvent(recordsDir(project), runId, type, data);
  } catch (e) {
    console.error("[flow-graphs] writing events.jsonl failed:", (e as Error).message);
  }
};
const stoppedPath = (project: string) => join(recordsDir(project), "run-state.stopped.json");

const text = (t: string, extra: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...extra });

export default function (pi: ExtensionAPI) {
  // Effects-based guard on the editable layer (see src/guard.ts): direct write/edit blocked,
  // bash mutations snapshot-and-restored. Active only once .pi/graph/nodes/ exists.
  const pendingSnaps = new Map<string, Array<Snap | null>>(); // toolCallId -> snapshot of the guarded dirs
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (!guardActive(ctx.cwd)) return undefined;
    if (event.toolName === "write" || event.toolName === "edit") {
      const reason = graphPathReason(ctx.cwd, String(event.input.path ?? ""));
      if (reason) return { block: true, reason };
    }
    return undefined;
  });
  pi.on("tool_execution_start", async (event: any, ctx: any) => {
    if (event.toolName !== "bash" || !guardActive(ctx.cwd)) return;
    pendingSnaps.set(event.toolCallId, guardDirs(ctx.cwd).map(snap));
  });
  pi.on("tool_result", async (event: any, ctx: any) => {
    const before = pendingSnaps.get(event.toolCallId);
    if (!before || event.toolName !== "bash" || !guardActive(ctx.cwd)) return undefined;
    pendingSnaps.delete(event.toolCallId);
    const dirs = guardDirs(ctx.cwd);
    const notes: string[] = [];
    for (let i = 0; i < dirs.length; i++) {
      const b = before[i],
        now = snap(dirs[i]);
      if (b === null && now === null) continue;
      if (b !== null && now !== null && !changed(b, now)) continue;
      notes.push(...restore(dirs[i], b));
    }
    if (!notes.length) return undefined;
    return {
      content: [
        ...(event.content ?? []),
        {
          type: "text" as const,
          text: `flow-graphs: a bash command changed the graph layer outside the graph edit tools; the changes were reverted:\n- ${notes.join("\n- ")}`,
        },
      ],
      isError: true,
    };
  });
  pi.on("tool_execution_end", async (event: any) => {
    pendingSnaps.delete(event.toolCallId);
  }); // aborted calls skip tool_result
  // Interventions: what goes wrong during a run, logged against the current node. Failed or aborted runs are the ones
  // worth improving, and the user's interjections and the tool errors are where the failure shows.
  pi.on("input", async (event: any, ctx: any) => {
    if (event.source !== "interactive") return undefined;
    const s = readRunState(ctx.cwd);
    if (s) logEvent(ctx.cwd, s.runId, "intervention", { kind: "user-message", node: s.node, text: String(event.text ?? "").slice(0, 500) });
    return undefined;
  });
  pi.on("tool_result", async (event: any, ctx: any) => {
    if (!event.isError) return undefined;
    const s = readRunState(ctx.cwd);
    if (s) {
      const out = (event.content ?? []).map((c: any) => (c?.type === "text" ? c.text : "")).join(" ");
      logEvent(ctx.cwd, s.runId, "intervention", { kind: "tool-error", node: s.node, tool: event.toolName, text: out.slice(0, 300) });
    }
    return undefined;
  });
  pi.on("agent_settled", async (event: any, ctx: any) => {
    if (!event.aborted) return;
    const s = readRunState(ctx.cwd);
    if (s) logEvent(ctx.cwd, s.runId, "intervention", { kind: "aborted", node: s.node });
  });
  /** Edit proposal flow: the agent stages a copy, edits it with normal tools, then submits for user approval. */
  let stagedEdit: EditRecord | null = null;
  pi.registerTool({
    name: "graph_edit_propose",
    label: "Graph Edit Propose",
    description:
      "Propose an edit to the workflow graph. Call graph_reference FIRST: it explains what nodes can and cannot do and which other improvement methods exist (AGENTS.md, README, memory, scripts) — do not guess node fields or capabilities. Stages a copy of the graph layer at .pi/graph/staging/ — make your changes THERE with normal write/edit tools (the live layer is write-protected), then call graph_edit_submit. Provide a falsifiable prediction: what will measurably improve after the next run.",
    parameters: {
      type: "object",
      properties: {
        root_cause_id: { type: "string", description: "Stable id grouping attempts at this defect. Cite an existing root-cause id from earlier edits.jsonl, or mint a new short kebab-case id (e.g. rc-pick-item-blind)." },
        root_cause: { type: "string", description: "The node or graph defect this edit responds to." },
        change: { type: "string", description: "What you are changing, concretely." },
        rationale: { type: "string", description: "Why this change should fix it." },
        prediction: { type: "string", description: "Free-text before/after claim for the user's approval dialog." },
        predictions: {
          type: "array",
          description: "Structured, mechanically judgeable predictions — only metrics you EXPECT TO MOVE. Unmentioned metrics are implicitly predicted to stay put.",
          items: {
            type: "object",
            properties: {
              metric: { type: "string", description: "Metric id (existing from earlier edits, or new kebab-case id you introduce)." },
              direction: { type: "string", enum: ["up", "down"] },
              size: { type: "string", description: "Expected size/threshold, e.g. '>20% fewer rework exits'." },
              window: { type: "string", description: "Closing rule, e.g. '5 covering runs or 20 total runs'." },
            },
            required: ["metric", "direction", "size", "window"],
          },
        },
      },
      required: ["root_cause_id", "root_cause", "change", "rationale", "prediction"],
    },
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: { cwd: string }) {
      if (!existsSync(graphDir(ctx.cwd))) return text("No graph to edit — /graph init first.", { isError: true });
      const edit: EditRecord = {
        id: `edit-${Date.now()}`,
        date: new Date().toISOString(),
        version: 0, // stamped by applyStaged at approval
        rootCauseId: String(params.root_cause_id ?? "").trim(),
        rootCause: String(params.root_cause ?? "").trim(),
        change: String(params.change ?? "").trim(),
        rationale: String(params.rationale ?? "").trim(),
        prediction: String(params.prediction ?? "").trim(),
        // kept as given: malformed entries are reported by the edit validators, not silently dropped or coerced
        predictions: Array.isArray(params.predictions)
          ? (params.predictions as any[]).map((p) => ({
              metric: String(p?.metric ?? "").trim(),
              direction: p?.direction as Prediction["direction"],
              size: String(p?.size ?? "").trim(),
              window: String(p?.window ?? "").trim(),
            }))
          : [],
      };
      // Validate the record BEFORE staging: a re-propose re-stages (wiping staged work), so record errors
      // must surface here, while nothing has been staged yet — not at submit time.
      const recErrs = runEditValidators(edit, { dir: graphDir(ctx.cwd) }).filter((i) => i.severity === "error");
      if (recErrs.length) return text(`Proposal not staged — fix these and call graph_edit_propose again:\n- ${recErrs.map((i) => i.message).join("\n- ")}`, { isError: true });
      stagedEdit = edit;
      stageCopy(ctx.cwd);
      return text(`Staged a copy at ${stagingDir(ctx.cwd)}. Make your graph changes there (graph.json and node files), then call graph_edit_submit. The user will be asked to approve; nothing goes live without approval.`);
    },
  } as any);

  pi.registerTool({
    name: "graph_edit_submit",
    label: "Graph Edit Submit",
    description: "Submit your staged graph edit for validation and user approval. Validates the staged copy; on approval it replaces the live graph layer and records approval hashes. Do not call until your staging changes are complete.",
    parameters: { type: "object", properties: {}, required: [] },
    executionMode: "sequential",
    async execute(_id: string, _params: any, _s: unknown, _u: unknown, ctx: { cwd: string; ui: any }) {
      if (!stagedEdit) return text("No proposal in progress — call graph_edit_propose first.", { isError: true });
      if (!existsSync(stagingDir(ctx.cwd))) return text("No staging copy — call graph_edit_propose first.", { isError: true });
      // an edit applied mid-run would swap the graph under the run's feet: the current node could
      // vanish and the run record would mix two versions. Finish (or /graph stop) first.
      if (readRunState(ctx.cwd))
        return text("A graph run is in progress — edits cannot be applied mid-run. Finish or /graph stop the run, then submit.", { isError: true });
      const v = validateStaged(ctx.cwd);
      if (!v.ok) return text(`Staged graph is INVALID, not submitted: ${v.error}. Fix the staging copy and resubmit.`, { isError: true });
      const changes = stagedChanges(ctx.cwd);
      if (!changes.length) return text("Staged copy is identical to the live graph — nothing to approve. Make your changes in the staging dir first.", { isError: true });
      const e = stagedEdit;
      const recErrs = runEditValidators(e, { dir: graphDir(ctx.cwd) }).filter((i) => i.severity === "error");
      if (recErrs.length) return text(`Edit record invalid: ${recErrs.map((i) => i.message).join("; ")}`, { isError: true });
      const diff = graphDiff(ctx.cwd);
      const ops: string[] = [
        ...diff.addedNodes.map((n) => `added node ${n}`),
        ...diff.removedNodes.map((n) => `removed node ${n}`),
        ...diff.changedNodes.map((n) => `changed node ${n}`),
        ...diff.addedEdges.map((x) => `added edge ${x.from} —"${x.label}"→ ${x.to}`),
        ...diff.removedEdges.map((x) => `removed edge ${x.from} —"${x.label}"→ ${x.to}`),
      ];
      const desc = [
        `Graph edit proposal "${e.id}" (${changes.length} file change${changes.length === 1 ? "" : "s"}):`,
        ...changes.map((c) => `  - ${c}`),
        ...ops.map((c) => `  - (graph) ${c}`),
        `Root cause [${e.rootCauseId}]: ${e.rootCause}`,
        `Change: ${e.change}`,
        `Rationale: ${e.rationale}`,
        `Prediction: ${e.prediction}`,
        ...e.predictions.map((p) => `  - metric ${p.metric}: expect ${p.direction} — ${p.size} (window: ${p.window})`),
        ...(v.issues.length ? [`Warnings: ${v.issues.map((i) => i.message).join("; ")}`] : []),
      ].join("\n");
      const shown = stagingHashes(ctx.cwd); // what the dialog describes; applyStaged refuses if staging drifts from this
      const yes = await ctx.ui.confirm("Apply this graph edit?", desc);
      if (!yes) return text("User declined the edit. The staging copy remains at .pi/graph/staging/ — revise and resubmit, or graph_edit_propose again.");
      try {
        applyStaged(ctx.cwd, e, shown);
      } catch (err) {
        return text(`Edit NOT applied: ${(err as Error).message}`, { isError: true });
      }
      stagedEdit = null;
      return text(`Edit applied and approved: the live graph now matches the staged copy (${changes.length} change${changes.length === 1 ? "" : "s"}); approval hashes recorded. Run /graph run to test the prediction.`);
    },
  } as any);

  pi.registerTool({
    name: "graph_reference",
    label: "Graph Reference",
    description:
      "Capability reference for improving how you work: the workflow graph format (node types, fields, what each can and cannot do), the run records to learn from, and ALL the improvement methods (graph edit, AGENTS.md/README, memory, project scripts, harness changes) with what each does and its limits. Read it before proposing any improvement.",
    parameters: { type: "object", properties: {}, required: [] },
    executionMode: "sequential",
    async execute() {
      return text(GRAPH_REFERENCE);
    },
  } as any);

  pi.registerCommand("graph", {
    description: "Graph: `/graph` status, `/graph init` (install + approve the seed graph), `/graph run` (approved graphs only), `/graph stop`, `/graph resume` (continue a stopped run).",
    handler: async (args, ctx) => {
      const sub = args.trim();
      const project = ctx.cwd;
      if (sub === "run") return void runGraph(pi, project, ctx);
      if (sub === "init") return void initGraph(project, ctx);
      if (sub === "stop") {
        const cur = readRunState(project);
        if (!cur) return void ctx.ui.notify("graph: no run in progress.", "info");
        // keep the position so `/graph resume` can continue; the run is recorded as stopped either way
        if (existsSync(recordsDir(project))) writeFileSync(stoppedPath(project), JSON.stringify(cur, null, 2));
        logEvent(project, cur.runId, "run-end", { how: "stopped" satisfies RunEnd, node: cur.node, steps: cur.steps });
        writeRunState(project, null);
        openRuns.delete(project);
        writePending(project, null);
        return void ctx.ui.notify("graph: run stopped at \"" + cur.node + "\". `/graph resume` continues it; `/graph run` starts a new one.", "info");
      }
      if (sub === "resume") return void resumeGraph(pi, project, ctx);
      const r = loadGraph(graphDir(project));
      if (!r.ok) return void ctx.ui.notify(`graph: ${r.error}`, "warning");
      const errs = r.issues.filter((i) => i.severity === "error");
      const run = readRunState(project);
      ctx.ui.notify(
        [
          `graph: ${r.graph.name} — start=${r.graph.start}, ${r.graph.nodes.length} nodes, ${r.graph.edges.length} edges`,
          errs.length ? `INVALID (${errs.length} errors): ${errs.map((i) => i.message).join("; ")}` : "valid",
          r.hashState === "approved" ? "hashes match the approved record" : r.hashState === "unapproved" ? "CHANGES SINCE APPROVAL — nodes will not run until re-approved" : "no approval recorded yet",
          run ? `run in progress: at "${run.node}" (step ${run.steps}, last label ${run.lastLabel ?? "—"})` : "no run in progress (`/graph run`)",
          `(editable layer: ${graphDir(project)}, records: ${recordsDir(project)})`,
        ].join("\n"),
        errs.length || r.hashState !== "approved" ? "warning" : "info",
      );
    },
  });

  /** Run-record accumulation, keyed by project. Survives the settle boundary (module state); a session crash
   * mid-run loses the in-memory trace — the run record is only written on completion anyway. */
  const openRuns = new Map<string, { entry: string; rebuilt?: boolean; trace: NodeTrace[]; nodesExecuted: string[]; edgesCrossed: RunRecord["edgesCrossed"]; gitStart?: string; version: number; edits?: EditRecord[]; coverageKey?: string }>();
  const gitHash = (project: string): string | undefined => {
    try {
      return execSync("git rev-parse HEAD", { cwd: project, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch {
      return undefined;
    }
  };
  const openRun = (project: string, entry?: string) => {
    if (!openRuns.has(project)) {
      // rebuilding the accumulator while run-state shows an active run means pi reloaded mid-run:
      // the trace so far is gone, so the eventual run record must be marked partial
      const resumed = readRunState(project) != null && entry === undefined;
      openRuns.set(project, { entry: entry ?? readRunState(project)?.node ?? "?", rebuilt: resumed, trace: [], nodesExecuted: [], edgesCrossed: [], gitStart: gitHash(project), version: (readRunState(project) as (RunState & { version?: number }) | null)?.version ?? 0 });
    }
    return openRuns.get(project)!;
  };

  /** Coverage AS THE RUN GOES: every time the covered-edit set changes, append a `coverage` event.
   * Mid-run consumers (and aborted runs — which never write a run record) get the facts from events. */
  const logCoverage = (project: string, runId: string | undefined, run: (typeof openRuns extends Map<string, infer V> ? V : never)) => {
    if (!runId) return;
    try {
      run.edits ??= readEdits(recordsDir(project));
      const covered = coveredEditsForRun(run.edits, { version: run.version, nodesExecuted: run.nodesExecuted, edgesCrossed: run.edgesCrossed });
      const key = JSON.stringify(covered ?? null);
      if (key !== run.coverageKey) {
        run.coverageKey = key;
        logEvent(project, runId, "coverage", { covered: covered ?? [] });
      }
    } catch {
      // coverage logging must never break a run
    }
  };

  /** Write the run record when a run completes; clears the accumulator. Completion is ONE run-end event
   * and the whole record rides on it (no runs.jsonl); on record-building failure the event still goes out,
   * just without the record payload. */
  function finishRun(project: string, state: RunState, exit: { node: string; label: string } | null) {
    const run = openRuns.get(project);
    openRuns.delete(project);
    if (!run) {
      logEvent(project, state.runId, "run-end", { how: "complete" satisfies RunEnd, exit, steps: state.steps });
      return;
    }
    let rec: RunRecord;
    try {
      rec = {
      id: state.runId ?? `run-${Date.now()}`,
      date: state.startedAt,
      // captured at run start (run-state.json) — the run is attributed to the version it STARTED on,
      // even if an edit was approved mid-run
      version: (state as RunState & { version?: number }).version ?? readVersion(recordsDir(project)),
      graphHash: (state as RunState & { graphHash?: string }).graphHash ?? (() => {
        try {
          return hashFile(join(graphDir(project), "graph.json"));
        } catch {
          return "";
        }
      })(),
      entry: run.entry,
      // pi reloaded mid-run: the trace was rebuilt from the current node, so this record is incomplete
      partial: run.rebuilt || undefined,
      exit,
      steps: state.steps,
      nodesExecuted: run.nodesExecuted,
      edgesCrossed: run.edgesCrossed,
      // interruption counts from the event log: the user's mid-node messages (steers) and the
      // agent's ask/choose consultations (asks) — stamped here so collectors stay pure functions
      ...((): Pick<RunRecord, "steers" | "asks"> => {
        let steers = 0;
        let asks = 0;
        for (const e of readEvents(recordsDir(project))) {
          if (e.run !== state.runId) continue;
          if (e.type === "intervention" && (e.kind as string) === "user-message") steers++;
          else if (e.type === "node-ask") asks++;
        }
        return { steers, asks };
      })(),
      gitStart: run.gitStart,
      gitEnd: gitHash(project),
      trace: run.trace,
      };
      // measurement design: which earlier edits this run exercised (pure fn, computed here once per run)
      rec.coveredEdits = coveredEditsForRun(readEdits(recordsDir(project)), rec);
      logEvent(project, state.runId, "run-end", { how: "complete" satisfies RunEnd, exit, steps: state.steps, record: rec });
    } catch (e) {
      // never let record-writing break the run completion or swallow the completion notify
      logEvent(project, state.runId, "run-end", { how: "complete" satisfies RunEnd, exit, steps: state.steps });
      return void console.error("[flow-graphs] building the run record failed:", (e as Error).message);
    }
  }

  /** Drive the graph: perform the current node's action; loop over non-LLM nodes, pause on LLM (waits for node_done). */
  async function drive(project: string, ctx: any): Promise<string | undefined> {
    const loaded = loadGraph(graphDir(project));
    if (!loaded.ok || loaded.hashState !== "approved") return void ctx.ui.notify(`graph: cannot run (${loaded.ok ? "changes since approval — re-approve first" : loaded.error})`, "warning");
    const { graph } = loaded;
    let state = readRunState(project);
    if (!state) return void ctx.ui.notify("graph: no run in progress.", "info");
    // every "run paused" notification is also logged: a paused run is unfinished, and the reason is the failure
    const notify = (msg: string, level: string) => {
      if (/paused/.test(msg)) logEvent(project, state?.runId, "run-paused", { node: state?.node, reason: msg.slice(0, 300) });
      ctx.ui.notify(msg, level);
    };
    for (;;) {
      state = enterNode(state); // bump the visit count: which visit of a node produced an artifact
      logEvent(project, state.runId, "node-enter", { node: state.node, visit: state.visits?.[state.node ?? ""], step: state.steps });
      const planned = planNode(graph, state);
      if (!planned.ok) return void ctx.ui.notify(`graph: ${planned.error}`, "error");
      const a = planned.action;
      const run = openRun(project);
      const enteredAt = new Date().toISOString();
      let label: string | null = null;
      const t: NodeTrace = { node: a.node.name, type: a.node.type, enteredAt };
      let produced: Record<string, unknown> | undefined; // artifacts a non-llm node wrote this visit
      const inputsNow = resolveInputs(a.node, state);
      const seen = Object.fromEntries(Object.entries(inputsNow).filter(([, v]) => v != null));
      if (Object.keys(seen).length) t.artifactsIn = seen as NodeTrace["artifactsIn"];
      if (a.kind === "llm") {
        // entries after this leaf id are the node's span (response capture + trace session reference)
        state = { ...state, nodeStartLeaf: ctx.sessionManager?.getLeafId?.() ?? null };
        writeRunState(project, state);
        t.message = a.message;
        run.trace.push(t);
        run.nodesExecuted.push(a.node.name);
        logCoverage(project, state.runId, run);
        return a.message; // the caller delivers it: at settle as a boundary entry (see deliver), from /graph run as a message
      } else if (a.kind === "approval") {
        const shownInputs = renderInputs(a.node, state);
        label = await ctx.ui.select(shownInputs ? `${a.prompt}\n${shownInputs}` : a.prompt, a.node.outputs);
        if (label == null) return void notify("graph: paused — approval dismissed.", "warning");
        t.human = { prompt: a.prompt, chosen: label };
      } else if (a.kind === "user") {
        const reply = await ctx.ui.input(a.prompt, "");
        if (reply == null) return void notify("graph: paused — user input dismissed.", "warning");
        label = a.node.outputs.length === 1 ? a.node.outputs[0] : await ctx.ui.select(`Node "${a.node.name}" — which exit?`, a.node.outputs);
        if (label == null) return void notify("graph: paused.", "warning");
        t.human = { prompt: a.prompt, chosen: label };
        produced = { response: reply };
      } else {
        // code node: read its file once, check the bytes against the approved hash, and run() them in a
        // worker_threads Worker (see src/code-worker.ts): a hung run() is terminate()d after the node's
        // timeoutMs (default 10s) instead of freezing the whole run. Worker-per-call: no module-level
        // state survives between calls, including across "ask" re-runs. NOT a security boundary.
        const imp = readApprovedNode(graphDir(project), a.file);
        if (!imp.ok) return void notify(`graph: code node ${a.node.name} not run — ${imp.error}; run paused.`, "error");
        const timeoutMs = typeof a.node.timeoutMs === "number" && a.node.timeoutMs > 0 ? a.node.timeoutMs : DEFAULT_CODE_TIMEOUT_MS;
        try {
          const call = (userAnswer: string | undefined) =>
            runCodeNode(imp.src, a.file, { project, graph, state, userAnswer, inputs: inputsNow, node: a.node }, timeoutMs);
          // reserved "ask" escape: run() may return { output: "ask", note: <question> } — the user is
          // asked and the node re-runs with their answer in the context (max 3 asks per step visit)
          let userAnswer: string | undefined;
          let out: { output?: unknown; note?: unknown } | undefined;
          for (let asks = 0; ; asks++) {
            const r = await call(userAnswer);
            if (!r.ok) return void notify(`graph: code node ${a.node.name} failed — ${r.error}; run paused.`, "error");
            out = r.result as { output?: unknown; note?: unknown; options?: unknown; artifacts?: unknown } | undefined;
            const kind = String(out?.output ?? "");
            if ((kind !== "ask" && kind !== "choose") || asks >= 3) break;
            const q = String(out?.note ?? "(no question given)");
            let answer: string | null;
            if (kind === "choose") {
              const opts = Array.isArray(out?.options) ? (out!.options as unknown[]).map((o) => String(o)) : [];
              if (!opts.length) { userAnswer = undefined; break; }
              answer = await ctx.ui.select(`Graph "${graph.name}", code node "${a.node.name}" asks: ${q}`, opts);
            } else {
              answer = await ctx.ui.input(`Graph "${graph.name}", code node "${a.node.name}" asks: ${q}`, "");
            }
            if (answer == null) {
              userAnswer = undefined; // dismissed — tell the node, and stop it asking again this visit
              out = { output: kind, note: undefined };
              break;
            }
            userAnswer = answer;
          }
          if (String(out?.output ?? "") === "ask" || String(out?.output ?? "") === "choose") {
            t.human = { prompt: "ask (dismissed)", chosen: "(no answer)" };
            run.trace.push(t);
            return void notify(`graph: code node ${a.node.name} asked but the user dismissed it; run paused.`, "warning");
          }
          t.code = { result: out, userAnswer };
          label = String(out?.output ?? "");
          if (out?.artifacts != null) {
            if (typeof out.artifacts !== "object" || Array.isArray(out.artifacts)) return void notify(`graph: code node ${a.node.name} returned \`artifacts\` that is not an object; run paused.`, "error");
            produced = out.artifacts as Record<string, unknown>;
          }
          if (label === "ask") {
            return void notify(`graph: code node ${a.node.name} still returned "ask" after 3 asks; run paused.`, "error");
          }
          if (out?.note) ctx.ui.notify(`graph: ${a.node.name} — ${String(out.note)}`, "info");
        } catch (e) {
          return void notify(`graph: code node ${a.node.name} failed (${(e as Error).message}); run paused.`, "error");
        }
      }
      const from = state.node!;
      const rec = recordArtifacts(state, a.node, produced);
      if (!rec.ok) return void notify(`graph: ${rec.error}; run paused at "${state.node}".`, "error");
      const lacking = missingRequiredFor(graph, from, label, rec.state);
      if (lacking.length) return void notify(`graph: node "${from}" exited "${label}" but the next node needs missing artifact(s) ${lacking.join(", ")}; run paused.`, "error");
      if (Object.keys(rec.written).length) t.artifactsOut = rec.written;
      state = rec.state;
      const r = advance(graph, state, label);
      if (!r.ok) return void notify(`graph: ${r.error}; run paused at "${state.node}".`, "error");
      t.output = label;
      t.exitedAt = new Date().toISOString();
      logEvent(project, state.runId, "node-exit", { node: from, label, to: r.state.node ?? "", step: r.state.steps, note: t.code ? String((t.code.result as any)?.note ?? "").slice(0, 200) : undefined });
      run.trace.push(t);
      if (!run.nodesExecuted.includes(a.node.name) || run.nodesExecuted[run.nodesExecuted.length - 1] !== a.node.name) run.nodesExecuted.push(a.node.name);
      run.edgesCrossed.push({ from, label: label!, to: r.state.node ?? "" });
      logCoverage(project, state.runId, run);
      state = r.state;
      writeRunState(project, state);
      if (r.done) {
        finishRun(project, state, { node: from, label: label! });
        return void ctx.ui.notify(`graph: ${r.note} (${state.steps} steps).`, "info");
      }
    }
  }

  /** `/graph init`: install the seed graph and record its approval, so it can run immediately. */
  async function initGraph(project: string, ctx: any) {
    const yes = await ctx.ui.confirm(
      "Install seed graph?",
      "Writes the seed graph (plan→approval→implement loop, with a pick-item code node) into .pi/graph/nodes/ and records its approval. Refuses if a graph layer already exists.",
    );
    if (!yes) return void ctx.ui.notify("graph: init cancelled.", "info");
    const r = installSeed(project);
    if (!r.ok) return void ctx.ui.notify(`graph: ${r.error}`, "warning");
    return void ctx.ui.notify(`graph: seed graph installed and approved (${r.files.join(", ")}). /graph run to start.`, "info");
  }

  /** `/graph resume`: continue the run `/graph stop` set aside, from the node it stopped at. */
  function resumeGraph(pi: ExtensionAPI, project: string, ctx: any) {
    if (readRunState(project)) return void ctx.ui.notify("graph: a run is already in progress (`/graph stop` it first).", "warning");
    if (!existsSync(stoppedPath(project))) return void ctx.ui.notify("graph: no stopped run to resume (`/graph run` starts one).", "info");
    const loaded = loadGraph(graphDir(project));
    if (!loaded.ok) return void ctx.ui.notify(`graph: ${loaded.error}`, "warning");
    if (loaded.hashState !== "approved") return void ctx.ui.notify("graph: changes since approval — re-approve before resuming.", "warning");
    let saved: RunState;
    try {
      saved = JSON.parse(readFileSync(stoppedPath(project), "utf8")) as RunState;
    } catch {
      return void ctx.ui.notify("graph: the stopped run's state is unreadable; `/graph run` starts a new one.", "error");
    }
    // the graph may have been edited while the run was stopped (edits are only refused mid-run)
    if (!nodeOf(loaded.graph, saved.node)) return void ctx.ui.notify(`graph: node "${saved.node}" no longer exists in the graph (it was edited while the run was stopped); \`/graph run\` starts a new one.`, "warning");
    unlinkSync(stoppedPath(project));
    writePending(project, null);
    writeRunState(project, { ...saved, lastLabel: null });
    logEvent(project, saved.runId, "run-resume", { node: saved.node });
    openRun(project); // rebuilt accumulator: the run record is marked partial
    void drive(project, ctx).then((m) => m && pi.sendUserMessage(m, { deliverAs: "followUp" }));
  }

  /** `/graph run`: approved graph + fresh run state, then drive. */
  function runGraph(pi: ExtensionAPI, project: string, ctx: any) {
    const loaded = loadGraph(graphDir(project));
    if (!loaded.ok) return void ctx.ui.notify(`graph: ${loaded.error}`, "warning");
    if (loaded.hashState === "none") return void ctx.ui.notify("graph: not approved yet — approve the graph before running it.", "warning");
    if (loaded.hashState === "unapproved") return void ctx.ui.notify("graph: changes since approval — re-approve before running.", "warning");
    if (readRunState(project)) return void ctx.ui.notify("graph: a run is already in progress (`/graph` for state, `/graph stop` to cancel).", "warning");
    // capture the version + graph hash the run STARTS on — finishRun attributes the run to these,
    // so a mid-run approval can't steal attribution (edits mid-run are refused in graph_edit_submit)
    let startVersion = 0;
    try {
      startVersion = readVersion(recordsDir(project));
    } catch {}
    // runs that started but never ended (crash, pi closed mid-run) are recorded as abandoned now
    try {
      for (const r of unfinishedRuns(readEvents(recordsDir(project)))) logEvent(project, r, "run-end", { how: "abandoned" satisfies RunEnd });
    } catch {}
    const runId = `run-${Date.now()}`;
    const started: RunState = { ...startRun(loaded.graph), version: startVersion, graphHash: hashFile(join(graphDir(project), "graph.json")), runId };
    writeRunState(project, started);
    logEvent(project, runId, "run-start", { entry: loaded.graph.start, version: startVersion, graphHash: started.graphHash });
    openRun(project, loaded.graph.start);
    void drive(project, ctx).then((m) => m && pi.sendUserMessage(m, { deliverAs: "followUp" })); // idle session: no settle boundary to hook
  }

  /** LLM nodes exit through node_done: validated here, applied at the settle boundary (flow's stage_done pattern). */
  pi.registerTool({
    name: "node_done",
    label: "Node Done",
    description:
      "Report the current graph node complete. output must be one of the node's declared outputs (named in your instructions); summary is 1-3 lines on what the node produced.",
    parameters: {
      type: "object",
      properties: {
        output: { type: "string", description: "Which of the node's declared outputs you leave by (or the reserved escapes \"ask\" / \"choose\")." },
        summary: { type: "string", description: "What the node produced, 1-3 lines. For \"ask\"/\"choose\": the question." },
        options: { type: "array", items: { type: "string" }, description: "choose only: the options the user picks from." },
        artifacts: { type: "object", description: "Artifacts this node produces, by bare name (e.g. {\"items\": [...]}) — only names the node declares in `produces`, plus `response` (defaults to your last answer text). Needed when your instructions list produced artifacts." },
      },
      required: ["output", "summary"],
    },
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: { cwd: string }) {
      const loaded = loadGraph(graphDir(ctx.cwd));
      const state = readRunState(ctx.cwd);
      if (!loaded.ok || !state) return text("No graph run is in progress.", { isError: true });
      const node = nodeOf(loaded.graph, state.node);
      if (!node || node.type !== "llm") return text("node_done is only valid while an LLM node of the graph is current.", { isError: true });
      const summary = String(params?.summary ?? "").trim();
      if (!summary) return text("node_done requires a non-empty `summary`.", { isError: true });
      const output = String(params?.output ?? "");
      // "ask" is the reserved universal escape: valid from any node, intercepted at the settle
      // boundary (the user is asked; their answer is injected back into this same node)
      if (output !== "ask" && output !== "choose") {
        const bad = checkOutput(node, output);
        if (bad) return text(`Not recorded: ${bad}. Call node_done again with a declared output (or "ask"/"choose" to involve the user).`, { isError: true });
      }
      const rawArtifacts = params?.artifacts;
      if (rawArtifacts != null && (typeof rawArtifacts !== "object" || Array.isArray(rawArtifacts))) return text("Not recorded: `artifacts` must be an object of name → value.", { isError: true });
      let nextState: RunState = state;
      let written: NonNullable<NodeTrace["artifactsOut"]> = {};
      const sm = (ctx as any).sessionManager;
      const entries: EntryLike[] = output === "ask" || output === "choose" ? [] : (sm?.getEntries?.() ?? []);
      const startLeaf = state.nodeStartLeaf; // undefined = not recorded (e.g. pi reloaded mid-run): never guess a span
      if (output !== "ask" && output !== "choose") {
        const span = startLeaf === undefined ? [] : entriesSince(entries, startLeaf);
        const values: Record<string, unknown> = { response: lastTurnText(span) ?? summary, ...(rawArtifacts as Record<string, unknown> | undefined) };
        const rec = recordArtifacts(state, node, values);
        if (!rec.ok) return text(`Not recorded: ${rec.error}. Call node_done again with valid artifacts.`, { isError: true });
        const lacking = missingRequiredFor(loaded.graph, node.name, output, rec.state);
        if (lacking.length) return text(`Not recorded: exiting "${output}" leads to a node that needs missing artifact(s): ${lacking.join(", ")}. Provide them via node_done's artifacts parameter (bare names, e.g. "items" for "plan.items"), or exit another way.`, { isError: true });
        nextState = rec.state;
        written = rec.written;
      }
      const options = Array.isArray(params?.options) ? (params.options as unknown[]).map((o) => String(o)).filter((o) => o.trim()) : [];
      // stash the chosen exit; agent_before_settle applies it (the run ends after this tool call)
      const run = openRun(ctx.cwd);
      const t = run.trace.find((x) => x.node === node.name && !x.exitedAt);
      if (t) {
        t.output = String(params.output);
        t.exitedAt = new Date().toISOString();
        t.summary = summary.slice(0, 500);
        if (Object.keys(written).length) t.artifactsOut = written;
        if (output !== "ask" && output !== "choose" && startLeaf !== undefined) t.session = sessionRef(sm?.getSessionFile?.() ?? "", entries, startLeaf);
      }
      writeRunState(ctx.cwd, { ...nextState, lastLabel: `pending:${params.output}` } as RunState);
      writePending(ctx.cwd, { output: String(params.output), summary: summary.slice(0, 500), options });
      return text("Recorded. The run ends now; the graph advances on its own.", { terminate: true });
    },
  } as any);

  const pendingPath = (project: string) => join(recordsDir(project), "pending-exit.json");
  const writePending = (project: string, v: { output: string; summary: string } | null) => {
    if (!existsSync(recordsDir(project))) return;
    if (v) writeFileSync(pendingPath(project), JSON.stringify(v));
    else if (existsSync(pendingPath(project))) writeFileSync(pendingPath(project), "");
  };

  /** Hand the next node prompt to the agent from the settle boundary: appended as an entry with `continue: true`, so it IS
   * the next request. A queued sendUserMessage(followUp) is wrong here: when the thinker's ledger (a user-role entry) is
   * appended at settle, pi's continue() makes a plain request that does not drain the queue, so the agent takes a stray
   * turn on the OLD node's context first and the prompt arrives one turn late (seen live in ~/projects/improve). */
  const deliver = (event: any, content: string) => ({
    entries: [...(event.entries ?? []), { type: "custom_message" as const, customType: "graph-node", content, display: true }],
    continue: true,
  });

  pi.on("agent_before_settle", async (event: any, ctx: any) => {
    const project = ctx.cwd;
    const state = readRunState(project);
    let pending: { output: string; summary: string; options?: string[] } | null = null;
    try {
      pending = JSON.parse(readFileSync(pendingPath(project), "utf8"));
    } catch {
      pending = null;
    }
    if (!state || !pending) return;
    writePending(project, null);
    const loaded = loadGraph(graphDir(project));
    if (!loaded.ok) return void ctx.ui.notify(`graph: ${loaded.error}`, "error");
    const run = openRun(project);
    const from = state.node!;
    // reserved "ask"/"choose" escapes: involve the user, then re-enter the SAME node with their
    // answer — no edge needed, the node stays current
    if (pending.output === "ask" || pending.output === "choose") {
      logEvent(project, state.runId, "node-ask", { node: from, kind: pending.output, question: pending.summary.slice(0, 300) });
      let answer: string | null;
      if (pending.output === "choose") {
        if (!pending.options?.length) {
          logEvent(project, state.runId, "run-paused", { node: from, reason: "exited choose with no options" });
          return void ctx.ui.notify(`graph: node "${from}" exited "choose" but listed no options; run paused.`, "error");
        }
        answer = await ctx.ui.select(`Graph "${loaded.graph.name}", node "${from}" asks: ${pending.summary}`, pending.options);
      } else {
        answer = await ctx.ui.input(`Graph "${loaded.graph.name}", node "${from}" asked: ${pending.summary}`, "");
      }
      if (answer == null) {
        // dismissed: re-prompt the node as-is so the agent can decide what to do without an answer
        writeRunState(project, { ...state, lastLabel: null });
        return deliver(event, `Your node_done exit was "${pending.output}", but the user dismissed the prompt. Continue node "${from}" as best you can without an answer, or use "ask"/"choose" again.`);
      }
      const planned = planNode(loaded.graph, { ...state, lastLabel: null });
      const nodeMsg = planned.ok && planned.action.kind === "llm" ? planned.action.message : `Continue node "${from}".`;
      writeRunState(project, { ...state, lastLabel: null });
      return deliver(event, `${nodeMsg}\n\nThe user was asked "${pending.summary}" and answered: ${answer}\nIncorporate this answer and continue the node, then call node_done again.`);
    }
    const r = advance(loaded.graph, { ...state, lastLabel: null }, pending.output);
    if (!r.ok) {
      logEvent(project, state.runId, "run-paused", { node: state.node, reason: r.error.slice(0, 300) });
      return void ctx.ui.notify(`graph: ${r.error}; run paused at "${state.node}".`, "error");
    }
    logEvent(project, state.runId, "node-exit", { node: from, label: pending.output, to: r.state.node ?? "", step: r.state.steps, summary: pending.summary.slice(0, 300) });
    // close the LLM trace entry (exitedAt/output set in node_done); record the crossed edge
    if (!run.nodesExecuted.includes(from)) run.nodesExecuted.push(from);
    run.edgesCrossed.push({ from, label: pending.output, to: r.state.node ?? "" });
    logCoverage(project, state.runId, run);
    writeRunState(project, r.state);
    if (r.done) {
      finishRun(project, r.state, { node: from, label: pending.output });
      return void ctx.ui.notify(`graph: ${r.note} (${r.state.steps} steps).`, "info");
    }
    const next = await drive(project, ctx);
    if (next) return deliver(event, next);
  });
}
