/**
 * File-tied memory: the sidecar binding index (`.pi/memory/bindings.json`) and the
 * path collector shared by injection and checkpoint suggestions.
 *
 * The index is the machine-authoritative map path → note. It follows the generated-
 * index pattern (like INDEX.md): written only by code, rebuilt deterministically from
 * the store prose when corrupted, and the only non-derivable state (hit counters and
 * ID counters) is preserved across rebuilds. Updated in the same commit as the entry
 * by the ops layer.
 *
 * Binding records carry the bound file's content hash at bind/confirm time. A changed
 * hash marks the note STALE at lookup — a label on injection ("file changed; verify"),
 * never a suppression.
 *
 * Pure module (fs + node:path only), no pi imports; wired in ../index.ts. Tested in
 * ../test/bindings.test.ts.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { BINDINGS_NAME } from "./constants.ts";

export const BINDINGS_VERSION = 1;

export interface BindingRecord {
  /** Absolute normalised path (symlinks resolved when the path exists). */
  path: string;
  /** file | dir */
  type: "file" | "dir";
  /** sha256 of the file content at bind/confirm time (dirs: absent). */
  hash?: string;
}

export interface NoteRecord {
  /** Store file the note lives in, e.g. "pitfalls.md" or "tasks/x/pitfalls.md". */
  file: string;
  kind: string;
  origin: "user" | "inferred";
  created: string;
  verified: string;
  retryWhen: string | null;
  ttl: string | null;
  bindings: BindingRecord[];
  hits: { injected: number; confirmed: number; lastHit: string | null };
}

export interface BindingsData {
  version: number;
  /** Per-kind monotonic ID counters ("P", "D", "F", …). IDs are never reused. */
  nextId: Record<string, number>;
  notes: Record<string, NoteRecord>;
}

const EMPTY: BindingsData = { version: BINDINGS_VERSION, nextId: {}, notes: {} };

export function bindingsPath(root: string): string {
  return join(root, BINDINGS_NAME);
}

export function loadBindings(root: string): BindingsData {
  try {
    const d = JSON.parse(readFileSync(bindingsPath(root), "utf8"));
    if (d && d.version === BINDINGS_VERSION && typeof d.notes === "object") {
      return { version: BINDINGS_VERSION, nextId: d.nextId ?? {}, notes: d.notes };
    }
  } catch {
    // missing or corrupted → EMPTY; hits/nextId are lost only if the store prose has no markers either
  }
  return { version: BINDINGS_VERSION, nextId: {}, notes: {} };
}

// ---- entry markers (the prose side of a binding) ----

/** First line of an entry bullet: `[user] 2026-12-11: text …` (dash optional — older stores write one). */
export const ENTRY_BULLET_RE = /^-? ?\[(user|inferred)\] (\d{4}-\d{2}-\d{2}): (.*)$/;
/** Trailing machine marker: ` (P-14 | bind: /a/b.ts; /c/ | retry-when: … | verified: 2026-12-11 | predict: …)` */
const MARKER_RE = /\s*\(([A-Z])-(\d+)\s*(?:\|([^()]*))?\)\s*$/;

export interface EntryMarker {
  id: string;
  binds: string[];
  retryWhen: string | null;
  predict: string | null;
  verified: string | null;
  ttl: string | null;
}

/** Parse the trailing marker off an entry's first line (null when the entry has none — pre-phase-1 entries). */
export function parseMarker(firstLine: string): EntryMarker | null {
  const bullet = ENTRY_BULLET_RE.exec(firstLine);
  if (!bullet) return null;
  const m = MARKER_RE.exec(bullet[3]);
  if (!m) return null;
  const fields: Record<string, string> = {};
  const binds: string[] = [];
  for (const part of (m[3] ?? "").split("|")) {
    const i = part.indexOf(":");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "bind") {
      for (const b of v.split(";")) if (b.trim()) binds.push(b.trim());
    } else if (k) {
      fields[k] = v;
    }
  }
  return {
    id: `${m[1]}-${m[2]}`,
    binds,
    retryWhen: fields["retry-when"] || null,
    predict: fields["predict"] || null,
    verified: fields["verified"] || null,
    ttl: fields["ttl"] || null,
  };
}

/** Build the trailing marker for a new entry. Paths are stored as written (display form); the sidecar holds absolute keys. */
export function formatMarker(id: string, f: { binds?: string[]; retryWhen?: string | null; predict?: string | null; verified?: string }): string {
  const parts: string[] = [];
  if (f.binds?.length) parts.push(`bind: ${f.binds.join(";")}`);
  if (f.retryWhen) parts.push(`retry-when: ${f.retryWhen}`);
  if (f.predict) parts.push(`predict: ${f.predict}`);
  if (f.verified) parts.push(`verified: ${f.verified}`);
  return parts.length ? ` (${id} | ${parts.join(" | ")})` : ` (${id})`;
}

export function saveBindings(root: string, data: BindingsData): void {
  mkdirSync(root, { recursive: true });
  writeFileSync(bindingsPath(root), `${JSON.stringify(data, null, 2)}\n`);
}

/** Allocate the next ID of a kind (single letter, e.g. "P"). Burns on failure too — IDs are never reused. */
export function allocId(data: BindingsData, kind: string): string {
  const letter = kind[0]?.toUpperCase() ?? "N";
  const n = (data.nextId[letter] ?? 0) + 1;
  data.nextId[letter] = n;
  return `${letter}-${n}`;
}

export function hashContent(content: string): string {
  return `sha256:${createHash("sha256").update(content).digest("hex")}`;
}

export function hashFileAt(path: string): string | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
  } catch {
    return undefined;
  }
}

/**
 * Normalise a path as written by the agent into an absolute binding key: relative
 * paths resolve against cwd; existing paths resolve symlinks (the logical path is
 * what tool calls mention, the real path is what the fs serves — key on real, keep
 * logical for display).
 */
export function normalizePath(cwd: string, p: string): { path: string; type: "file" | "dir" } | null {
  if (typeof p !== "string" || !p.trim()) return null;
  const abs = resolve(cwd, p.trim());
  try {
    const real = realpathSync(abs);
    const st = statSync(real);
    return { path: real, type: st.isDirectory() ? "dir" : "file" };
  } catch {
    // not present (yet): still bindable, no hash
    return { path: abs, type: p.replace(/\\/g, "/").endsWith("/") || !/\.[A-Za-z0-9]+$/.test(abs) ? "dir" : "file" };
  }
}

/** Lookup one path: exact match, then parent directories (dir bindings). Returns [noteId, record, stale]. */
export function lookupPath(
  data: BindingsData,
  cwd: string,
  touchedAbs: string,
): Array<{ id: string; note: NoteRecord; stale: boolean }> {
  const out: Array<{ id: string; note: NoteRecord; stale: boolean }> = [];
  for (const [id, note] of Object.entries(data.notes)) {
    if (expired(note)) continue;
    for (const b of note.bindings) {
      let hit = false;
      let stale = false;
      if (b.path === touchedAbs) {
        hit = true;
        if (b.hash) stale = hashFileAt(b.path) !== b.hash;
      } else if (b.type === "dir") {
        const rel = relative(b.path, touchedAbs);
        if (rel && !rel.startsWith("..") && !isAbsolute(rel)) hit = true; // touched path is under the dir
      }
      if (hit) {
        out.push({ id, note, stale });
        break; // one line per note even when several bindings match
      }
    }
  }
  return out;
}

function expired(note: NoteRecord): boolean {
  if (!note.ttl) return false;
  return note.ttl <= new Date().toISOString().slice(0, 10); // local-date compare is fine for day granularity
}

/**
 * Paths mentioned in tool calls, extracted the same way for injection, dedup and
 * checkpoint suggestions. Declared path parameters first, then path-shaped strings
 * in any string argument (bash commands included). Only strings that resolve to
 * something bound in the index matter for injection, so false positives here cost
 * one map lookup.
 */
const PATH_PARAM_KEYS = ["path", "file_path", "file", "dir", "directory", "notebook"];

/** Tokenise a bash command; anything containing "/" or starting with "~" is a path candidate. False positives cost one normalise + one map lookup. */
function bashCandidates(command: string): string[] {
  return command.split(/[\s;|&'"()`]+/).filter((t) => t.includes("/") || t.startsWith("~"));
}
/** Rough path shape: /x, ./x, ../x, ~ /x, drive letters (C:\x). Not proven to exist. */

export function collectPaths(name: string, args: any, cwd: string): string[] {
  const out = new Set<string>();
  const a = args ?? {};
  for (const k of PATH_PARAM_KEYS) {
    const v = a[k];
    if (typeof v === "string" && v.trim()) {
      const n = normalizePath(cwd, v);
      if (n) out.add(n.path);
    }
  }
  if (typeof a.command === "string") {
    for (const tok of bashCandidates(a.command)) {
      const cand = tok.replace(/^~\//, (process.env.HOME ?? "") + "/");
      const n = normalizePath(cwd, cand);
      if (n) out.add(n.path);
    }
  }
  // Non-bash, non-path-param tools: path-shaped strings in any argument (best effort).
  if (name !== "bash") {
    for (const v of Object.values(a)) {
      if (typeof v !== "string" || v.length > 500) continue;
      const n = normalizePath(cwd, v);
      if (n) out.add(n.path);
    }
  }
  return [...out];
}

/** Under-cwd display form of an absolute path (for packets and the checkpoint). */
export function displayPath(cwd: string, abs: string): string {
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : abs;
}

/** True when abs is cwd or under it. */
export function underCwd(cwd: string, abs: string): boolean {
  const rel = relative(cwd, abs);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
