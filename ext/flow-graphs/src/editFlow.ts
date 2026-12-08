/** Edit proposal flow, pure module (no ExtensionAPI imports): stage → validate → approve → apply.
 *
 * The agent never writes into .pi/graph-nodes/ (guarded). Instead:
 *   1. propose    — stageCopy() copies the editable layer to .pi/graph-nodes-staging/ (unguarded, agent-writable)
 *   2. edit       — the agent changes the staging copy with normal write/edit tools
 *   3. validate   — validateStaged() runs the graph validators + import scan over the staging copy (loadGraph)
 *   4. approve    — the user judges; applyStaged() swaps staging in atomically, records approval hashes and the EditRecord
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadGraph, graphDir, hashFile } from "./loader.ts";
import { appendEdit, approve } from "./records.ts";
import type { EditRecord, Issue } from "./types.ts";

export const stagingDir = (project: string) => join(project, ".pi/graph-nodes-staging");

/** Stage 1: replace the staging copy with a fresh copy of the editable layer. */
export function stageCopy(project: string): void {
  const src = graphDir(project);
  const dst = stagingDir(project);
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(join(dst, ".."), { recursive: true });
  cpSync(src, dst, { recursive: true });
}

/** Stage 3: validate the staging copy. Errors block approval; warnings pass through. */
export function validateStaged(project: string): { ok: boolean; error?: string; issues: Issue[] } {
  const r = loadGraph(stagingDir(project));
  if (!r.ok) return { ok: false, error: r.error, issues: [] };
  const errs = r.issues.filter((i) => i.severity === "error");
  if (errs.length) return { ok: false, error: errs.map((i) => i.message).join("; "), issues: r.issues };
  return { ok: true, issues: r.issues };
}

/** Stage 4: swap the validated staging copy in. Caller must have validated and gotten user approval.
 * Records approval hashes (from the loader) and appends the EditRecord to .pi/graph-records/edits.jsonl. */
export function applyStaged(project: string, edit: EditRecord): void {
  const live = graphDir(project);
  const staged = stagingDir(project);
  if (!existsSync(staged)) throw new Error("no staging copy — call graph_edit_propose first");
  const r = loadGraph(staged);
  if (!r.ok) throw new Error(`staged graph invalid: ${r.error}`);
  rmSync(live, { recursive: true, force: true });
  cpSync(staged, live, { recursive: true });
  rmSync(staged, { recursive: true, force: true });
  approve(live, join(live, "..", "graph-records"), r.graph);
  appendEdit(join(live, "..", "graph-records"), edit);
}

/** Diff helper for the approval dialog: files that differ (or exist on one side only), by content hash. */
export function stagedChanges(project: string): string[] {
  const live = graphDir(project);
  const staged = stagingDir(project);
  const names = new Set([...list(live), ...list(staged)]);
  const out: string[] = [];
  for (const rel of [...names].sort()) {
    const a = existsSync(join(live, rel)) ? hashFile(join(live, rel)) : null;
    const b = existsSync(join(staged, rel)) ? hashFile(join(staged, rel)) : null;
    if (a !== b) out.push(a === null ? `added ${rel}` : b === null ? `deleted ${rel}` : `modified ${rel}`);
  }
  return out;
}

const list = (dir: string): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string, base: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else out.push(rel);
    }
  };
  walk(dir, "");
  return out;
};
