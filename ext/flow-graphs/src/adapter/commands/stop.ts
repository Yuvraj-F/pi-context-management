/** `/graph stop`: park the current run at its node (`/graph resume` continues it); the run is recorded as stopped. */
import { existsSync, writeFileSync } from "node:fs";
import { recordsDir } from "../../core/loader.ts";
import { readRunState, writeRunState, logEvent, stoppedPath, openRuns, writePending } from "../runtime.ts";
import type { RunEnd } from "../../core/events.ts";

export function stopCommand(_pi: unknown, project: string, ctx: any) {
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
