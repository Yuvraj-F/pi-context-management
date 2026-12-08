/** Edit proposal flow, pure module (no ExtensionAPI imports): stage → validate → approve → apply.
 *
 * The agent never writes into .pi/graph/nodes/ (guarded). Instead:
 *   1. propose    — stageCopy() copies the editable layer to .pi/graph/staging/ (unguarded, agent-writable)
 *   2. edit       — the agent changes the staging copy with normal write/edit tools
 *   3. validate   — validateStaged() runs the graph validators + import scan over the staging copy (loadGraph)
 *   4. approve    — the user judges; applyStaged() swaps staging in atomically, records approval hashes and the EditRecord
 */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadGraph, graphDir, hashFile } from "./loader.ts";
import { appendEdit, approve } from "./records.ts";
import type { EditRecord, Issue } from "./types.ts";

export const stagingDir = (project: string) => join(project, ".pi/graph/staging");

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
 * Records approval hashes (from the loader), bumps the graph version, and appends the EditRecord (version-stamped).
 * Also derives coverage ops from the live↔staged graph.json diff (see graphDiff) — kept on the record. */
export function applyStaged(project: string, edit: EditRecord, shown?: Record<string, string>): void {
  const live = graphDir(project);
  const staged = stagingDir(project);
  if (!existsSync(staged)) throw new Error("no staging copy — call graph_edit_propose first");
  // Apply exactly what the user saw: staging is agent-writable, and the approval dialog can stay open
  // for a long time. If anything in staging differs from the snapshot taken when the dialog opened,
  // refuse rather than apply content nobody approved.
  if (shown) {
    const drift = diffHashes(shown, stagingHashes(project));
    if (drift.length) throw new Error(`staging changed after the approval dialog opened (${drift.join(", ")}) — nothing applied; resubmit`);
  }
  const r = loadGraph(staged);
  if (!r.ok) throw new Error(`staged graph invalid: ${r.error}`);
  // copy to a sibling then rename-swap: the live layer is never absent for longer than one rename
  // (delete-then-copy left a window where a failure meant no live graph at all)
  const incoming = live + ".incoming";
  const outgoing = live + ".outgoing";
  rmSync(incoming, { recursive: true, force: true });
  cpSync(staged, incoming, { recursive: true });
  if (existsSync(live)) renamable(live, outgoing);
  renamable(incoming, live);
  rmSync(outgoing, { recursive: true, force: true });
  rmSync(staged, { recursive: true, force: true });
  const version = approve(live, join(live, "..", "records"), r.graph);
  appendEdit(join(live, "..", "records"), { ...edit, version });
}

function renamable(from: string, to: string) {
  try {
    renameSync(from, to);
  } catch (e) {
    // cross-device or platform quirk: fall back to copy+rm (still safe, just not atomic)
    if (existsSync(to)) rmSync(to, { recursive: true, force: true });
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
    if (process.env.FLOW_GRAPHS_DEBUG) console.error(`[flow-graphs] rename fallback used: ${(e as Error).message}`);
  }
}

/** Coverage ops derived from the live↔staged graph diff (+ node-file hash comparison): which nodes/edges the edit
 * touches, so a run "covers" the edit if it executes a touched node or crosses an added edge. */
export function graphDiff(project: string): {
  addedNodes: string[];
  removedNodes: string[];
  changedNodes: string[];
  addedEdges: Array<{ from: string; label: string; to: string }>;
  removedEdges: Array<{ from: string; label: string; to: string }>;
} {
  const live = loadGraph(graphDir(project));
  const staged = loadGraph(stagingDir(project));
  const lg = live.ok ? live.graph : { nodes: [], edges: [] } as never;
  const sg = staged.ok ? staged.graph : { nodes: [], edges: [] } as never;
  const edgeKey = (e: { from: string; label: string; to: string }) => `${e.from}\u0000${e.label}\u0000${e.to}`;
  const liveNodes = new Map(lg.nodes.map((n) => [n.name, n]));
  const stagedNodes = new Map(sg.nodes.map((n) => [n.name, n]));
  const liveEdges = new Map(lg.edges.map((e) => [edgeKey(e), e]));
  const stagedEdges = new Map(sg.edges.map((e) => [edgeKey(e), e]));
  const changedNodes = [...stagedNodes].filter(([name, sn]) => {
    const ln = liveNodes.get(name);
    if (!ln) return false;
    if (JSON.stringify(ln) !== JSON.stringify(sn)) return true;
    // same def but different node-file content counts as changed too
    const lf = ln.file ? hashQuiet(graphDir(project), ln.file) : null;
    const sf = sn.file ? hashQuiet(stagingDir(project), sn.file) : null;
    return lf !== null && sf !== null && lf !== sf;
  }).map(([name]) => name);
  return {
    addedNodes: [...stagedNodes.keys()].filter((n) => !liveNodes.has(n)),
    removedNodes: [...liveNodes.keys()].filter((n) => !stagedNodes.has(n)),
    changedNodes,
    addedEdges: [...stagedEdges.values()].filter((e) => !liveEdges.has(edgeKey(e))),
    removedEdges: [...liveEdges.values()].filter((e) => !stagedEdges.has(edgeKey(e))),
  };
}

const hashQuiet = (dir: string, rel: string): string | null => {
  try {
    return hashFile(join(dir, rel));
  } catch {
    return null;
  }
};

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

/** Content hash of every file in the staging copy (all files, not only those graph.json references). */
export function stagingHashes(project: string): Record<string, string> {
  const dir = stagingDir(project);
  const out: Record<string, string> = {};
  for (const rel of list(dir)) out[rel] = hashFile(join(dir, rel));
  return out;
}

/** Files added, removed or modified between two hash maps. */
const diffHashes = (a: Record<string, string>, b: Record<string, string>): string[] => {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (a[k] !== b[k]) out.push(k in a ? (k in b ? `modified ${k}` : `deleted ${k}`) : `added ${k}`);
  return out.sort();
};
