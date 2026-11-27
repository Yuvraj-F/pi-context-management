/**
 * Store model: walk the store directory, classify files by location, take
 * content-hash snapshots and diff them, resolve refs safely inside the store.
 * All functions take the store root (`<project>/.pi/memory`), never a project id.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { ARCHIVE_DIR, INDEX_NAME, OVERVIEW_NAME, RESERVED_FILES, STORE_REL, TASKS_DIR } from "./constants.ts";
import { extractHeadings, parseFrontmatter } from "./frontmatter.ts";
import type { ArchiveEntry, Snapshot, StoreEntry, StoreKind } from "./types.ts";

export function storeRootOf(cwd: string): string {
  return join(cwd, STORE_REL);
}

/** Codepoint comparison (deterministic, locale-independent). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function localDate(): string {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

export function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function entryFor(kind: StoreKind, rel: string, abs: string): StoreEntry {
  let text = "";
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    return { path: rel, kind, h1: null, h2: [], meta: {}, malformed: true };
  }
  const fm = parseFrontmatter(text);
  const hd = extractHeadings(fm.body);
  const e: StoreEntry = { path: rel, kind, h1: hd.h1, h2: hd.h2, meta: fm.meta, malformed: fm.malformed };
  if (kind === "task-overview") {
    const g = /^Goal:[ \t]*(.+?)[ \t]*$/m.exec(fm.body);
    if (g) e.goal = g[1];
  }
  return e;
}

function dirs(abs: string): string[] {
  try {
    return readdirSync(abs, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(cmp);
  } catch {
    return [];
  }
}
function files(abs: string): string[] {
  try {
    return readdirSync(abs, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name).sort(cmp);
  } catch {
    return [];
  }
}

/**
 * Classify entries by location:
 *   root *.md (except INDEX.md)                    → project
 *   tasks/<slug>/overview.md                        → task-overview
 *   tasks/<slug>/{decisions,facts,pitfalls,findings}.md → task-file
 * Excluded: INDEX.md, non-.md files (audit.jsonl, .off), task artifacts, tasks/archive/**.
 * A per-file read problem yields a `malformed` entry, never a dropped one.
 */
export function scanStore(root: string): StoreEntry[] {
  const out: StoreEntry[] = [];
  if (!existsSync(root)) return out;
  for (const name of files(root)) {
    if (name.endsWith(".md") && name !== INDEX_NAME) out.push(entryFor("project", name, join(root, name)));
  }
  const tasks = join(root, TASKS_DIR);
  for (const slug of dirs(tasks)) {
    if (slug === ARCHIVE_DIR) continue;
    for (const name of files(join(tasks, slug))) {
      let kind: StoreKind;
      if (name === OVERVIEW_NAME) kind = "task-overview";
      else if ((RESERVED_FILES as readonly string[]).includes(name)) kind = "task-file";
      else continue; // artifact
      out.push(entryFor(kind, `${TASKS_DIR}/${slug}/${name}`, join(tasks, slug, name)));
    }
  }
  return out;
}

/** Archived tasks are whole dirs under tasks/archive/<slug>/; one entry per slug. */
export function scanArchive(root: string): ArchiveEntry[] {
  const dir = join(root, TASKS_DIR, ARCHIVE_DIR);
  const out: ArchiveEntry[] = [];
  for (const slug of dirs(dir)) {
    let meta: Record<string, string> = {};
    let malformed = false;
    try {
      const fm = parseFrontmatter(readFileSync(join(dir, slug, OVERVIEW_NAME), "utf8"));
      meta = fm.meta;
      malformed = fm.malformed;
    } catch {
      malformed = true;
    }
    out.push({ slug, meta, malformed });
  }
  return out;
}

/** Content-hash snapshot of every scanned .md file (INDEX.md excluded). Reuses hashes when mtime+size are unchanged. */
export function snapshotStore(root: string, prev?: Snapshot): Snapshot {
  const snap: Snapshot = new Map();
  const add = (rel: string) => {
    try {
      const abs = join(root, rel);
      const st = statSync(abs);
      const old = prev?.get(rel);
      const hash = old && old.mtime === st.mtimeMs && old.size === st.size ? old.hash : hashFile(abs);
      snap.set(rel, { mtime: st.mtimeMs, size: st.size, hash });
    } catch {
      // vanished mid-scan → skip
    }
  };
  for (const e of scanStore(root)) add(e.path);
  return snap;
}

/** Paths added or modified between two snapshots. */
export function diffSnapshots(prev: Snapshot, cur: Snapshot): Set<string> {
  const ch = new Set<string>();
  for (const [p, v] of cur) {
    const o = prev.get(p);
    if (!o || o.hash !== v.hash) ch.add(p);
  }
  return ch;
}

/**
 * Resolve a store-relative ref to an absolute path inside the store. Rejects
 * empty/absolute refs and ".." components, then resolves symlinks up to the
 * deepest existing ancestor so a link cannot point outside. Throws on escape.
 */
export function resolveInside(root: string, ref: string): string {
  if (ref === "") throw new Error("empty path");
  if (isAbsolute(ref)) throw new Error(`absolute paths are not allowed: ${ref}`);
  const parts = ref.split(/[\\/]+/).filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === "..")) throw new Error(`".." is not allowed: ${ref}`);
  const rootReal = realpathSync(root);
  let anchor = root;
  let i = 0;
  for (; i < parts.length; i++) {
    const next = join(anchor, parts[i]);
    if (existsSync(next)) anchor = next;
    else break;
  }
  const anchorReal = realpathSync(anchor);
  if (anchorReal !== rootReal && !anchorReal.startsWith(rootReal + sep)) throw new Error(`path escapes the store: ${ref}`);
  return join(anchorReal, ...parts.slice(i));
}

/** True when the store still has the pre-v2 layout (findings/ dir, tasks/<slug>.md or tasks/archive/<slug>.md files). */
export function isLegacyLayout(root: string): boolean {
  if (existsSync(join(root, "findings"))) return true;
  const legacy = (dir: string) => files(dir).some((n) => n.endsWith(".md") && n !== INDEX_NAME);
  return legacy(join(root, TASKS_DIR)) || legacy(join(root, TASKS_DIR, ARCHIVE_DIR));
}
