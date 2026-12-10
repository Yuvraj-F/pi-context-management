/** Run event log: records/events.jsonl, one JSON line per event, appended AS THINGS HAPPEN.
 * Why: the run record (runs.jsonl) is written only when a run completes, but the runs that need improving are the ones
 * that were stopped, paused or abandoned. Events survive all of those. No pi imports; callers never let logging throw. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type RunEnd = "complete" | "stopped" | "abandoned" | "error";

export interface RunEvent {
  t: string;
  run: string;
  /** run-start | node-enter | node-exit | node-ask | intervention | run-paused | run-resume | run-end */
  type: string;
  [key: string]: unknown;
}

const eventsPath = (recordsDir: string) => join(recordsDir, "events.jsonl");

export function appendEvent(recordsDir: string, run: string, type: string, data: Record<string, unknown> = {}, now = new Date()) {
  mkdirSync(recordsDir, { recursive: true });
  appendFileSync(eventsPath(recordsDir), `${JSON.stringify({ t: now.toISOString(), run, type, ...data })}\n`);
}

export function readEvents(recordsDir: string): RunEvent[] {
  if (!existsSync(eventsPath(recordsDir))) return [];
  return readFileSync(eventsPath(recordsDir), "utf8").split("\n").filter(Boolean).flatMap((l) => {
    try {
      return [JSON.parse(l) as RunEvent];
    } catch {
      return []; // a torn last line (crash mid-write) must not hide the rest
    }
  });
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
