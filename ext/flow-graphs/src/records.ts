/** Edit records + approved-content hashes, stored in .pi/graph/records/ — sibling of the editable layer.
 * NOTE: the per-run AttemptRecord below (recordForEdit) is the superseded v1 shape; the planned run/edit/evaluation
 * record design (README "Planned: measurement design") replaces it — nothing is deployed live, migration is free. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashFile } from "./loader.ts";
import type { AttemptRecord, EditRecord, GraphFile } from "./types.ts";

export function recordsPath(recordsDir: string) {
  return join(recordsDir, "records.jsonl");
}

export function appendRecord(recordsDir: string, r: AttemptRecord) {
  mkdirSync(recordsDir, { recursive: true });
  writeFileSync(recordsPath(recordsDir), `${JSON.stringify(r)}\n`, { flag: "a" });
}

export function readRecords(recordsDir: string): AttemptRecord[] {
  const p = recordsPath(recordsDir);
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as AttemptRecord);
}

/** From an approved edit to its attempt record: carries the SIM fields across so the outcome lands beside the prediction. */
export const recordForEdit = (e: EditRecord, id: string, date: string, observed: string, provenance: AttemptRecord["provenance"]): AttemptRecord => ({
  id,
  date,
  editId: e.id,
  rootCause: e.rootCause,
  change: e.change,
  rationale: e.rationale,
  prediction: e.prediction,
  observed,
  provenance,
});

const editsPath = (dir: string) => join(dir, "edits.jsonl");

/** Append an approved edit proposal; one JSON object per line (same format as records.jsonl). */
export function appendEdit(dir: string, e: EditRecord) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(editsPath(dir), `${JSON.stringify(e)}\n`, { flag: "a" });
}

export function readEdits(dir: string): EditRecord[] {
  if (!existsSync(editsPath(dir))) return [];
  return readFileSync(editsPath(dir), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditRecord);
}

/** Record the approval: content hashes of the graph + every node file. The loader refuses mismatches. */
export function approve(graphDir: string, recordsDir: string, graph: GraphFile) {
  mkdirSync(recordsDir, { recursive: true });
  const files: Record<string, string> = { "graph.json": hashFile(join(graphDir, "graph.json")) };
  for (const n of graph.nodes) if (n.file) files[n.file] = hashFile(join(graphDir, n.file));
  writeFileSync(join(recordsDir, "approved-hashes.json"), `${JSON.stringify({ files }, null, 2)}\n`);
}
