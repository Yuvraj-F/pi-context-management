/** Run event log: records/events.jsonl, one JSON line per event, appended AS THINGS HAPPEN.
 * Why: everything about a run lives in one append-only event stream (a run's completion is one `run-end`
 * event carrying the full run record), but the runs that need improving are the ones
 * that were stopped, paused or abandoned. Events survive all of those. No pi imports; callers never let logging throw. */
import { join } from "node:path";
import { appendJsonl, readJsonl } from "./jsonl.ts";

export type RunEnd = "complete" | "stopped" | "abandoned" | "error";

export interface RunEvent {
  t: string;
  run: string;
  /** run-start | node-enter | node-exit | node-ask | intervention | coverage | run-paused | run-resume | run-end */
  type: string;
  [key: string]: unknown;
}

const eventsPath = (recordsDir: string) => join(recordsDir, "events.jsonl");

export function appendEvent(recordsDir: string, run: string, type: string, data: Record<string, unknown> = {}, now = new Date()) {
  appendJsonl(eventsPath(recordsDir), { t: now.toISOString(), run, type, ...data });
}

export function readEvents(recordsDir: string): RunEvent[] {
  return readJsonl<RunEvent>(eventsPath(recordsDir));
}

/** Run ids that have a run-start but no run-end, oldest first. */
export function unfinishedRuns(events: RunEvent[]): string[] {
  const open = new Set<string>();
  const order: string[] = [];
  for (const e of events) {
    if (e.type === "run-start") (open.add(e.run), order.push(e.run));
    else if (e.type === "run-resume") open.add(e.run); // a stopped run that was resumed is open again
    else if (e.type === "run-end") open.delete(e.run);
  }
  return order.filter((r) => open.has(r));
}
