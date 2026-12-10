/** `/graph run`: approved graph + fresh run state, then drive. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { startRun, type RunState } from "../../core/engine.ts";
import { graphDir, recordsDir, loadGraph, hashFile } from "../../core/loader.ts";
import { readEvents, unfinishedRuns, type RunEnd } from "../../core/events.ts";
import { readVersion } from "../../core/records.ts";
import { readRunState, writeRunState, logEvent, openRun } from "../runtime.ts";
import { drive } from "../drive.ts";

export function runCommand(pi: ExtensionAPI, project: string, ctx: any) {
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
