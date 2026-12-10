/** The settle-boundary handler: applies the exit node_done stashed, then hands the next node prompt to
 * the agent. Also implements the reserved "ask"/"choose" escapes (involve the user, re-enter the node). */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { graphDir, loadGraph } from "../core/loader.ts";
import { advance, planNode } from "../core/engine.ts";
import { readRunState, writeRunState, logEvent, pendingPath, openRun, logCoverage, finishRun, writePending } from "./runtime.ts";
import { drive } from "./drive.ts";

/** Hand the next node prompt to the agent from the settle boundary: appended as an entry with `continue: true`, so it IS
 * the next request. A queued sendUserMessage(followUp) is wrong here: when the thinker's ledger (a user-role entry) is
 * appended at settle, pi's continue() makes a plain request that does not drain the queue, so the agent takes a stray
 * turn on the OLD node's context first and the prompt arrives one turn late (seen live in ~/projects/improve). */
const deliver = (event: any, content: string) => ({
  entries: [...(event.entries ?? []), { type: "custom_message" as const, customType: "graph-node", content, display: true }],
  continue: true,
});

export function registerSettle(pi: ExtensionAPI) {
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

