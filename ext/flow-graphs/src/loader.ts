/** Loader: parse + validate + hash-check the editable layer (.pi/graph-nodes/). Runs on every load, not only on edit. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runGraphValidators } from "./validators/index.ts";
import { scanNodeFile } from "./scan.ts";
import type { GraphFile, Issue } from "./types.ts";

export const graphDir = (project: string) => join(project, ".pi/graph-nodes");
export const recordsDir = (project: string) => join(project, ".pi/graph-records");
export const hashFile = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

export interface Hashes {
  /** "graph.json" → sha256, node files likewise; recorded when the user approves */
  files: Record<string, string>;
}

export const hashesPath = (dir: string) => join(recordsDir_of(dir), "approved-hashes.json");
// recordsDir() takes the project root; the loader works from the graph dir, so derive it
const recordsDir_of = (graphDirPath: string) => join(graphDirPath, "..", "graph-records");

export type LoadResult =
  | { ok: false; error: string }
  | { ok: true; graph: GraphFile; issues: Issue[]; hashState: "approved" | "unapproved" | "none" };

/** Parse graph.json + run all graph validators (structure) and the node import scan. */
export function loadGraph(dir: string): LoadResult {
  const file = join(dir, "graph.json");
  if (!existsSync(file)) return { ok: false, error: `no graph at ${file} (/graph init or copy the seed graph)` };
  let graph: GraphFile;
  try {
    graph = JSON.parse(readFileSync(file, "utf8")) as GraphFile;
  } catch (e) {
    return { ok: false, error: `graph.json is not valid JSON (${(e as Error).message})` };
  }
  const issues = runGraphValidators(graph, { dir });
  for (const n of graph.nodes) {
    if (n.type === "code") {
      if (!n.file) issues.push({ validator: "node-file", severity: "error", message: `code node ${n.name} has no file` });
      else for (const i of scanNodeFile(join(dir, n.file))) issues.push({ validator: "import-scan", severity: "error", message: `${n.file}: ${i}` });
    }
  }
  const errs = issues.filter((i) => i.severity === "error");
  if (errs.length) return { ok: false, error: `graph invalid: ${errs.map((i) => i.message).join("; ")}` };
  return { ok: true, graph, issues, hashState: hashState(dir) };
}

/** Compare current file hashes against the approval record. */
export function hashState(dir: string): "approved" | "unapproved" | "none" {
  const hp = hashesPath(dir);
  if (!existsSync(hp)) return "none";
  let recorded: Hashes;
  try {
    recorded = JSON.parse(readFileSync(hp, "utf8")) as Hashes;
  } catch {
    return "unapproved";
  }
  const want: Record<string, true> = { "graph.json": true };
  const graph = JSON.parse(readFileSync(join(dir, "graph.json"), "utf8")) as GraphFile;
  for (const n of graph.nodes) if (n.file) want[n.file] = true;
  for (const rel of Object.keys(want)) {
    const p = join(dir, rel);
    if (!existsSync(p) || recorded.files[rel] !== hashFile(p)) return "unapproved";
  }
  return "approved";
}
