/** Drive the graph: perform the current node's action; loop over non-LLM nodes, pause on LLM (waits for node_done). */
import { loadGraph, graphDir, readApprovedNode } from "../core/loader.ts";
import { advance, planNode, renderInputs, type RunState } from "../core/engine.ts";
import { runCodeNode, DEFAULT_CODE_TIMEOUT_MS } from "../core/code-worker.ts";
import { enterNode, missingRequiredFor, recordArtifacts, resolveInputs } from "../core/artifacts.ts";
import { readRunState, writeRunState, logEvent, openRun, logCoverage, finishRun } from "./runtime.ts";
import type { NodeTrace } from "../core/types.ts";

export async function drive(project: string, ctx: any): Promise<string | undefined> {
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
