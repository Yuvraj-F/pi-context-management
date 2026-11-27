/**
 * Store model: walk the store directory, classify files by location, take
 * content-hash snapshots and diff them (spec pins 2, 3).
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_SLUG, STORE_REL } from "./constants.ts";
import { extractHeadings, parseFrontmatter } from "./frontmatter.ts";
import type { Snapshot, StoreEntry, StoreKind } from "./types.ts";


export function storeRootOf(cwd: string): string {
  return join(cwd, STORE_REL);
}

export function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/**
 * Walk the store and classify files by location (pin 2):
 *   root *.md (except INDEX.md)          → catch-all
 *   findings/*.md                         → finding
 *   tasks/<slug>.md                       → task
 * Excluded: INDEX.md, tasks/<slug>/** artifacts, <dir>/archive/** (only
 * top-level *.md files of each dir are read, so subdirs are skipped).
 * A per-file parse problem yields a `malformed` entry, never a dropped one.
 */
export function scanStore(storeRoot: string): StoreEntry[] {
  const out: StoreEntry[] = [];
  const dirs: Array<[string, StoreKind]> = [
    ["", "catchall"],
    ["findings", "finding"],
    ["tasks", "task"],
  ];
  for (const [dir, kind] of dirs) {
    const abs = dir ? join(storeRoot, dir) : storeRoot;
    if (!existsSync(abs)) continue;
    const names = readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".md") && d.name !== "INDEX.md")
      .map((d) => d.name)
      .sort(cmp);
    for (const name of names) {
      const path = dir ? `${dir}/${name}` : name;
      let text = "";
      try {
        text = readFileSync(join(abs, name), "utf8");
      } catch {
        out.push({ path, kind, h1: null, h2: [], meta: {}, malformed: true });
        continue;
      }
      const fm = parseFrontmatter(text);
      const hd = extractHeadings(fm.body);
      out.push({ path, kind, h1: hd.h1, h2: hd.h2, meta: fm.meta, malformed: fm.malformed });
    }
  }
  return out;
}

/** Entries of tasks/archive/*.md (pin 5), read like tasks. Missing dir → []. */
export function scanArchive(storeRoot: string): StoreEntry[] {
  const abs = join(storeRoot, "tasks", ARCHIVE_SLUG);
  if (!existsSync(abs)) return [];
  const out: StoreEntry[] = [];
  const names = readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(".md") && d.name !== "INDEX.md")
    .map((d) => d.name)
    .sort(cmp);
  for (const name of names) {
    const path = `tasks/${ARCHIVE_SLUG}/${name}`;
    try {
      const fm = parseFrontmatter(readFileSync(join(abs, name), "utf8"));
      const hd = extractHeadings(fm.body);
      out.push({ path, kind: "task", h1: hd.h1, h2: hd.h2, meta: fm.meta, malformed: fm.malformed });
    } catch {
      out.push({ path, kind: "task", h1: null, h2: [], meta: {}, malformed: true });
    }
  }
  return out;
}

/** Pin 3: path+mtime+size of scanned store files (generated INDEX.md excluded by scanStore's filter). */
export function snapshotStore(storeRoot: string, prev?: Snapshot): Snapshot {
  const snap: Snapshot = new Map();
  for (const dir of ["", "findings", "tasks"]) {
    const abs = dir ? join(storeRoot, dir) : storeRoot;
    if (!existsSync(abs)) continue;
    for (const d of readdirSync(abs, { withFileTypes: true })) {
      if (!d.isFile() || !d.name.endsWith(".md") || d.name === "INDEX.md") continue;
      try {
        const key = dir ? `${dir}/${d.name}` : d.name;
        const st = statSync(join(abs, d.name));
        const old = prev?.get(key);
        const hash = old && old.mtime === st.mtimeMs && old.size === st.size ? old.hash : hashFile(join(abs, d.name));
        snap.set(key, { mtime: st.mtimeMs, size: st.size, hash });
      } catch {
        // vanished mid-scan → skip
      }
    }
  }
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

export function localDate(): string {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

/** Codepoint comparison (deterministic, locale-independent). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
