/** Run records + edit records + approved-content hashes, stored in .pi/graph/records/ — sibling of the editable layer.
 * Measurement design (README "Planned"): run records are facts only; the SIM "attempt" is the deferred evaluation record.
 * The v1 per-run AttemptRecord was removed before anything was deployed live, so there is no migration. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashFile } from "./loader.ts";
import type { EditRecord, GraphFile, RunRecord } from "./types.ts";

const runRecordsPath = (recordsDir: string) => join(recordsDir, "runs.jsonl");
const editsPath = (dir: string) => join(dir, "edits.jsonl");

const appendJsonl = (path: string, r: unknown) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(r)}\n`, { flag: "a" });
};

const readJsonl = <T>(path: string): T[] => {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
};

export function appendRunRecord(recordsDir: string, r: RunRecord) {
  appendJsonl(runRecordsPath(recordsDir), r);
}

export function readRunRecords(recordsDir: string): RunRecord[] {
  return readJsonl<RunRecord>(runRecordsPath(recordsDir));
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
  const files: Record<string, string> = { "graph.json": hashFile(join(graphDir, "graph.json")) };
  for (const n of graph.nodes) if (n.file) files[n.file] = hashFile(join(graphDir, n.file));
  const version = readVersion(recordsDir) + 1;
  writeFileSync(versionPath(recordsDir), `${JSON.stringify({ version }, null, 2)}\n`);
  writeFileSync(join(recordsDir, "approved-hashes.json"), `${JSON.stringify({ version, files }, null, 2)}\n`);
  return version;
}
