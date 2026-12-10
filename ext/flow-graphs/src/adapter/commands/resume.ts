/** `/graph resume`: continue the run `/graph stop` set aside, from the node it stopped at. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { graphDir, loadGraph } from "../../core/loader.ts";
import { nodeOf, type RunState } from "../../core/engine.ts";
import { readRunState, writeRunState, logEvent, stoppedPath, writePending, openRun } from "../runtime.ts";
import { drive } from "../drive.ts";

export function resumeCommand(pi: ExtensionAPI, project: string, ctx: any) {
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
