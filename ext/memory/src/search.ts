/**
 * memory_search: deterministic keyword search over the store (no model call, so
 * no context switch). Splits every memory file into H2 sections, scores them by
 * query-term hits (heading hits weigh more; a term also matches longer words
 * that start with it), and returns the best sections verbatim with `path:lines`.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_DIR, OVERVIEW_NAME, RESERVED_FILES, TASKS_DIR } from "./constants.ts";
import { findSections } from "./sections.ts";
import { scanStore } from "./store.ts";

interface Chunk {
  path: string;
  start: number; // 1-based first line
  end: number; // 1-based last line
  heading: string;
  text: string;
}

function terms(query: string): string[] {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length >= 2);
  return [...new Set(words)];
}

function chunksOf(path: string, text: string): Chunk[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const secs = findSections(lines);
  const out: Chunk[] = [];
  const pre = secs.length ? secs[0].start : lines.length;
  if (pre > 0) out.push({ path, start: 1, end: pre, heading: lines[0]?.replace(/^#+\s*/, "") ?? "", text: lines.slice(0, pre).join("\n") });
  for (const s of secs) out.push({ path, start: s.start + 1, end: s.end, heading: s.title, text: lines.slice(s.start, s.end).join("\n") });
  return out.filter((c) => c.text.trim() !== "");
}

/** All searchable files: scanned entries plus archived tasks' overview/catch-alls. */
function searchableFiles(root: string): string[] {
  const rels = scanStore(root).map((e) => e.path);
  const arch = join(root, TASKS_DIR, ARCHIVE_DIR);
  if (existsSync(arch)) {
    for (const d of readdirSync(arch, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of [OVERVIEW_NAME, ...RESERVED_FILES]) if (existsSync(join(arch, d.name, f))) rels.push(`${TASKS_DIR}/${ARCHIVE_DIR}/${d.name}/${f}`);
    }
  }
  return rels;
}

function score(c: Chunk, ts: string[]): { matched: number; score: number } {
  const head = c.heading.toLowerCase();
  const body = c.text.toLowerCase();
  let matched = 0;
  let total = 0;
  for (const t of ts) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gu");
    const inHead = re.test(head);
    re.lastIndex = 0;
    const hits = Math.min((body.match(re) ?? []).length, 3);
    if (inHead || hits) {
      matched++;
      total += (inHead ? 3 : 0) + hits;
    }
  }
  return { matched, score: total };
}

export function searchMemory(root: string, query: string, limit = 5, maxChars = 1200): string {
  const ts = terms(query);
  if (!ts.length) return "memory_search: give at least one word (2+ letters).";
  const need = Math.max(1, Math.ceil(ts.length / 2));
  const hits: Array<Chunk & { s: number }> = [];
  for (const rel of searchableFiles(root)) {
    let text: string;
    try {
      text = readFileSync(join(root, rel), "utf8");
    } catch {
      continue;
    }
    for (const c of chunksOf(rel, text)) {
      const r = score(c, ts);
      if (r.matched >= need) hits.push({ ...c, s: r.matched * 100 + r.score });
    }
  }
  if (!hits.length) return `NOTHING FOUND in memory for: ${query}`;
  hits.sort((a, b) => b.s - a.s || (a.path < b.path ? -1 : 1) || a.start - b.start);
  const top = hits.slice(0, limit);
  const parts = top.map((c, i) => {
    const cut = c.text.length > maxChars;
    const text = cut ? `${c.text.slice(0, maxChars)}\n… (cut; read ${c.path} lines ${c.start}-${c.end} for the rest)` : c.text;
    return `[${i + 1}] ${c.path}:${c.start}-${c.end}\n${text}`;
  });
  const more = hits.length > top.length ? `\n(${hits.length - top.length} more matching sections not shown; narrow the query)` : "";
  return `${parts.join("\n\n")}${more}`;
}
