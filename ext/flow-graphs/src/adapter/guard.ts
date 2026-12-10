/**
 * Effects-based guard for the editable layer: `.pi/graph/nodes/`.
 *
 * Regex guards over bash command text proved unreliable (false positives on grep/python/heredocs
 * mentioning a path; bypasses via quoting, cd, for-loops — the same lesson comfyagent learned), so
 * we do not try to judge bash at all: when a bash call starts we snapshot the guarded dir, and
 * after it finishes we restore anything it changed. Read-only commands are never blocked; any
 * mutation, however made, is rolled back and reported in the tool result.
 *
 * `.pi/graph/records/` is deliberately NOT snapshotted: it is extension-owned and appended while
 * runs are live (events.jsonl, run-state.json, pending-exit.json, edits.jsonl) — snapshot/restore
 * would revert the extension's own writes and silently lose run records. It stays in the blocked
 * set for direct write/edit (cheap path check), but bash mutations there are allowed.
 *
 * Direct write/edit into the blocked dirs IS blocked (cheap, reliable — those tools carry a path).
 * The graph layer is changed only through the graph edit tools, which validate and record
 * approval hashes. Pure module: no ExtensionAPI imports, tested with fakes.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const SNAP_CAP = 5 * 1024 * 1024; // files up to 5 MB are restored in full; larger only reported

export type Snap = Map<string, { hash: string; content: Buffer | null }>;

const walkFiles = (dir: string, base = ""): string[] => {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
};

export const snap = (dir: string): Snap | null => {
  if (!existsSync(dir)) return null;
  const m: Snap = new Map();
  for (const rel of walkFiles(dir)) {
    const buf = readFileSync(join(dir, rel));
    m.set(rel, { hash: createHash("sha256").update(buf).digest("hex"), content: buf.length <= SNAP_CAP ? buf : null });
  }
  return m;
};

export const changed = (before: Snap, after: Snap) =>
  before.size !== after.size || [...before].some(([k, v]) => after.get(k)?.hash !== v.hash);

/** restore(dir, before) reverts dir to the snapshot; returns human-readable notes. */
export const restore = (dir: string, before: Snap | null): string[] => {
  const notes: string[] = [];
  const after = snap(dir);
  if (before === null) {
    if (after !== null) {
      rmSync(dir, { recursive: true, force: true });
      notes.push(`removed created directory ${dir}`);
    }
    return notes;
  }
  if (after === null) {
    // whole dir deleted
    for (const [rel, old] of before) {
      if (old.content) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), old.content);
        notes.push(`restored deleted ${rel}`);
      } else notes.push(`NOT restored (>${SNAP_CAP} bytes, deleted): ${rel}`);
    }
    return notes;
  }
  for (const [rel, cur] of after) {
    const old = before.get(rel);
    if (!old) {
      rmSync(join(dir, rel));
      notes.push(`removed added file ${rel}`);
    } else if (old.hash !== cur.hash) {
      if (old.content) {
        writeFileSync(join(dir, rel), old.content);
        notes.push(`restored modified ${rel}`);
      } else notes.push(`NOT restored (>${SNAP_CAP} bytes, modified): ${rel}`);
    }
  }
  for (const [rel, old] of before) {
    if (!after.has(rel)) {
      if (old.content) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), old.content);
        notes.push(`restored deleted ${rel}`);
      } else notes.push(`NOT restored (>${SNAP_CAP} bytes, deleted): ${rel}`);
    }
  }
  return notes;
};

/** Snapshot/revert scope: the editable layer only — see the header on why records/ is exempt. */
export const guardDirs = (project: string) => [join(project, ".pi/graph/nodes")];

/** Direct write/edit is blocked into the editable layer AND the extension-owned records dir. */
export const blockedDirs = (project: string) => [...guardDirs(project), join(project, ".pi/graph/records")];

/** True when the guard should run at all: only once the graph layer exists. */
export const guardActive = (project: string) => existsSync(join(project, ".pi/graph/nodes"));

/** Blocks direct write/edit into the blocked dirs; reads are free. */
export const graphPathReason = (project: string, rawPath: string): string | null => {
  const p = resolve(project, String(rawPath ?? "").replace(/^@/, ""));
  return blockedDirs(project).some((g) => p === g || p.startsWith(g + "/"))
    ? "The graph layer is changed only through the graph edit tools (validated, approval hashes recorded); direct writes are blocked. Reading is fine."
    : null;
};
