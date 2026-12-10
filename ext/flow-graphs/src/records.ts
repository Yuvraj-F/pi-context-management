/** Run records + edit records + approved-content hashes, stored in .pi/graph/records/ — sibling of the editable layer.
 * Measurement design (README "Planned"): run records are facts only; the SIM "attempt" is the deferred evaluation record.
 * The v1 per-run AttemptRecord was removed before anything was deployed live, so there is no migration. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashFile, walkFiles } from "./loader.ts";
import { appendJsonl, readJsonl } from "./jsonl.ts";
import { readEvents } from "./events.ts";
import type { EditRecord, GraphFile, RunRecord } from "./types.ts";

const editsPath = (dir: string) => join(dir, "edits.jsonl");

/** Completed runs, DERIVED from events.jsonl: a run's completion is one `run-end` event and the whole
 * RunRecord rides on it as `record` (there is no separate runs.jsonl). Unfinished runs (stopped, paused,
 * abandoned) have no run-end event and are absent here — their facts live in the raw event stream. */
export function readRunRecords(recordsDir: string): RunRecord[] {
  return readEvents(recordsDir)
    .filter((e) => e.type === "run-end" && e.record && typeof e.record === "object")
    .map((e) => e.record as RunRecord);
}

/** Append an approved edit proposal; one JSON object per line. */
export function appendEdit(dir: string, e: EditRecord) {
  appendJsonl(editsPath(dir), e);
}

export function readEdits(dir: string): EditRecord[] {
  return readJsonl<EditRecord>(editsPath(dir));
}

/** Latest approved edit, or null when none exist yet (seed runs have no edit to test). */
export function latestEdit(dir: string): EditRecord | null {
  const all = readEdits(dir);
  return all.length ? all[all.length - 1] : null;
}

const versionPath = (recordsDir: string) => join(recordsDir, "version.json");

/** Current graph version. 0 = no approval recorded yet (i.e. nothing installable has happened);
 * /graph init's seed install records version 1, each approved edit bumps by one. */
export function readVersion(recordsDir: string): number {
  try {
    return (JSON.parse(readFileSync(versionPath(recordsDir), "utf8")) as { version: number }).version ?? 0;
  } catch {
    return 0;
  }
}

/** Record the approval: bumps the monotonic graph version and stores content hashes of the graph + every node file.
 * The loader refuses mismatches; runs record the returned version. */
export function approve(graphDir: string, recordsDir: string, graph: GraphFile): number {
  mkdirSync(recordsDir, { recursive: true });
  // hash EVERY file under the editable layer, not just graph.json + referenced node files: hashState()
  // treats any unreferenced file as unapproved content, so approval and checking must use the same set —
  // hashing only the referenced files let a stray sibling file permanently brick the graph after an edit
  const files: Record<string, string> = {};
  for (const rel of walkFiles(graphDir)) files[rel] = hashFile(join(graphDir, rel));
  const version = readVersion(recordsDir) + 1;
  writeFileSync(versionPath(recordsDir), `${JSON.stringify({ version }, null, 2)}\n`);
  writeFileSync(join(recordsDir, "approved-hashes.json"), `${JSON.stringify({ version, files }, null, 2)}\n`);
  return version;
}
