/** Shared runtime state for the graph extension: everything the commands, tools and event handlers
 * need that is not a pure graph operation (src/loader, src/engine). One module so the per-command
 * files stay single-purpose like the validators (see src/commands.ts / src/commands/). */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunState } from "../core/engine.ts";
import { recordsDir, graphDir, hashFile } from "../core/loader.ts";
import { appendEvent, readEvents, type RunEnd } from "../core/events.ts";
import { readEdits, readVersion } from "../core/records.ts";
import { coveredEditsForRun } from "../core/coverage.ts";
import type { EditRecord, NodeTrace, RunRecord } from "../core/types.ts";

/** Run state lives in the records dir: run-state.json. Absent or node=null → not running. */
const runStatePath = (project: string) => join(recordsDir(project), "run-state.json");
export const readRunState = (project: string): RunState | null => {
  try {
    const s = JSON.parse(readFileSync(runStatePath(project), "utf8")) as RunState;
    return s.node ? s : null;
  } catch {
    return null;
  }
};
export const writeRunState = (project: string, s: RunState | null) => {
  if (!existsSync(recordsDir(project))) return;
  writeFileSync(runStatePath(project), JSON.stringify(s ?? { node: null, startedAt: "", steps: 0, lastLabel: null }, null, 2));
};

/** Append a run event; logging must never break a run. */
export const logEvent = (project: string, runId: string | undefined, type: string, data: Record<string, unknown> = {}) => {
  if (!runId) return;
  try {
    appendEvent(recordsDir(project), runId, type, data);
  } catch (e) {
    console.error("[flow-graphs] writing events.jsonl failed:", (e as Error).message);
  }
};
export const stoppedPath = (project: string) => join(recordsDir(project), "run-state.stopped.json");
export const pendingPath = (project: string) => join(recordsDir(project), "pending-exit.json");
export const writePending = (project: string, v: { output: string; summary: string } | null) => {
  if (!existsSync(recordsDir(project))) return;
  if (v) writeFileSync(pendingPath(project), JSON.stringify(v));
  else if (existsSync(pendingPath(project))) writeFileSync(pendingPath(project), "");
};

/** Uniform tool/command result shape. */
export const text = (t: string, extra: Record<string, unknown> = {}) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...extra });

/** Run-record accumulation, keyed by project. Survives the settle boundary (module state); a session crash
 * mid-run loses the in-memory trace — the run record is only written on completion anyway. */
export type OpenRun = { entry: string; rebuilt?: boolean; trace: NodeTrace[]; nodesExecuted: string[]; edgesCrossed: RunRecord["edgesCrossed"]; gitStart?: string; version: number; edits?: EditRecord[]; coverageKey?: string };
export const openRuns = new Map<string, OpenRun>();

const gitHash = (project: string): string | undefined => {
  try {
    return execSync("git rev-parse HEAD", { cwd: project, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return undefined;
  }
};

export const openRun = (project: string, entry?: string): OpenRun => {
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
export const logCoverage = (project: string, runId: string | undefined, run: OpenRun) => {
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

/** Interruption counts for the record, from the event log: the user's mid-node messages (steers) and
 * the agent's ask/choose consultations (asks) — collected here so the collectors stay pure functions. */
const countInterventions = (project: string, runId: string | undefined): Pick<RunRecord, "steers" | "asks"> => {
  let steers = 0;
  let asks = 0;
  for (const e of readEvents(recordsDir(project))) {
    if (e.run !== runId) continue;
    if (e.type === "intervention" && (e.kind as string) === "user-message") steers++;
    else if (e.type === "node-ask") asks++;
  }
  return { steers, asks };
};

/** Write the run record when a run completes; clears the accumulator. Completion is ONE run-end event
 * and the whole record rides on it (no runs.jsonl); on record-building failure the event still goes out,
 * just without the record payload. */
export function finishRun(project: string, state: RunState, exit: { node: string; label: string } | null) {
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
      ...countInterventions(project, state.runId),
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

