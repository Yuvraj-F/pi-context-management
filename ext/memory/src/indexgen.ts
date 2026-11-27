/**
 * INDEX.md generation (spec pins 1, 3): deterministic index body, budget
 * accounting, injection truncation, and atomic write-if-changed.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_SLUG, BUDGET_BYTES, BUDGET_LINES, H2_JOIN_MAX, INDEX_COMMENT, INDEX_TITLE, INJECT_LIMIT_BYTES } from "./constants.ts";
import { cmp } from "./store.ts";
import type { StoreEntry } from "./types.ts";

/** Pin 5: tasks/archive/INDEX.md body, one line per archived task. */
export function generateArchiveIndex(archive: StoreEntry[]): string {
  const lines = [...archive].sort((a, b) => cmp(a.path, b.path)).map((e) => {
    const upd = e.meta.updated ? ` (updated ${e.meta.updated})` : "";
    const desc = e.meta.description ? ` — ${e.meta.description}` : "";
    return `- [${entryName(e)}](${e.path}) — ${e.meta.status || "unknown"}${upd}${desc}`;
  });
  return lines.length ? lines.join("\n") + "\n" : "";
}

/**
 * Pin 1: H2 join — keep the LAST titles that fit ≤ H2_JOIN_MAX chars,
 * prefix "… +K earlier · " when older titles are dropped.
 */
export function joinH2s(titles: string[]): { text: string; truncated: boolean } {
  const SEP = " · ";
  const full = titles.join(SEP);
  if (full.length <= H2_JOIN_MAX) return { text: full, truncated: false };
  const kept: string[] = [];
  let len = 0;
  for (let i = titles.length - 1; i >= 0; i--) {
    const add = titles[i].length + (kept.length ? SEP.length : 0);
    const prefix = `… +${i + 1} earlier${SEP}`.length;
    if (len + add + prefix > H2_JOIN_MAX && kept.length) break;
    kept.unshift(titles[i]);
    len += add;
  }
  const dropped = titles.length - kept.length;
  return { text: `… +${dropped} earlier${SEP}${kept.join(SEP)}`, truncated: dropped > 0 };
}

export function entryName(e: StoreEntry): string {
  const base = e.h1 ?? e.path.replace(/^.*\//, "").replace(/\.md$/, "");
  return e.malformed ? `${base} ⚠ malformed frontmatter` : base;
}

/**
 * Pin 1: generate the index body deterministically (codepoint sort, LF,
 * trailing newline, no timestamps). Line grammar:
 *   catch-all  - [H1](facts.md) — <H2 titles joined " · ">
 *   finding    - [H1](findings/x.md) — <description>
 *   task       - [H1](tasks/x.md) — <status> (updated YYYY-MM-DD)
 *   done task  appends — <description>
 * Order: `## Project` (root alphabetical, then findings/ by filename asc),
 * `## Tasks` (active before done, alphabetical by slug). Empty sections omitted.
 */
export function generateIndex(entries: StoreEntry[], archive: StoreEntry[] = []): string {
  const link = (e: StoreEntry) => `[${entryName(e)}](${e.path})`;
  const project: string[] = [];
  const root = entries.filter((e) => e.kind === "catchall").sort((a, b) => cmp(a.path, b.path));
  const finds = entries.filter((e) => e.kind === "finding").sort((a, b) => cmp(a.path, b.path));
  for (const e of root) {
    const j = joinH2s(e.h2).text;
    project.push(`- ${link(e)}${j ? ` — ${j}` : ""}`);
  }
  for (const e of finds) {
    project.push(`- ${link(e)} — ${e.meta.description || "(no description)"}`);
  }
  if (!finds.length) project.push("- findings/ — (none yet)");
  const rank = (e: StoreEntry) => (e.meta.status === "active" ? 0 : e.meta.status === "backlog" ? 1 : 2);
  const tasks = entries
    .filter((e) => e.kind === "task")
    .sort((a, b) => rank(a) - rank(b) || cmp(a.path, b.path));
  const taskLines = tasks.map((e) => {
    const status = e.meta.status || "unknown";
    const upd = e.meta.updated ? ` (updated ${e.meta.updated})` : "";
    const desc = (status === "done" || status === "backlog") && e.meta.description ? ` — ${e.meta.description}` : "";
    return `- ${link(e)} — ${status}${upd}${desc}`;
  });
  const archDone = archive.filter((e) => e.meta.status === "done");
  if (archDone.length) {
    const ds = archDone.map((e) => e.meta.updated).filter((d): d is string => !!d).sort(cmp);
    const range = ds.length ? ` (${ds[0]}–${ds[ds.length - 1]})` : "";
    taskLines.push(`- [archive](tasks/${ARCHIVE_SLUG}/INDEX.md) — ${archDone.length} done tasks${range}`);
  }
  if (!taskLines.length) taskLines.push("- (none yet)");
  const parts: string[] = [];
  if (project.length) parts.push(["## Project", "", ...project].join("\n"));
  if (taskLines.length) parts.push(["## Tasks", "", ...taskLines].join("\n"));
  return parts.length ? parts.join("\n\n") + "\n" : "";
}

/** Budget on the body: non-empty lines and bytes vs caps. */
export function indexBudget(body: string): { lines: number; bytes: number; ratio: number } {
  const lines = body.split("\n").filter((l) => l.trim() !== "").length;
  const bytes = Buffer.byteLength(body, "utf8");
  return { lines, bytes, ratio: Math.max(lines / BUDGET_LINES, bytes / BUDGET_BYTES) };
}

/** Injected-body hard truncation: drop oldest finding lines (never fail closed). */
export function truncateForInjection(body: string): string {
  if (Buffer.byteLength(body, "utf8") <= INJECT_LIMIT_BYTES) return body;
  const lines = body.split("\n");
  let dropped = 0;
  while (Buffer.byteLength(lines.join("\n"), "utf8") > INJECT_LIMIT_BYTES) {
    const i = lines.findIndex((l) => l.includes("](findings/"));
    if (i < 0) break;
    lines.splice(i, 1);
    dropped++;
  }
  const at = lines.findIndex((l) => l.startsWith("## Tasks"));
  const note = `- … +${dropped} more findings not shown`;
  if (dropped) lines.splice(at < 0 ? lines.length : Math.max(0, at - 1), 0, note);
  return lines.join("\n");
}

export function composeIndexFile(body: string): string {
  return `${INDEX_TITLE}\n\n${INDEX_COMMENT}\n\n${body}`;
}

/**
 * Pin 3: write INDEX.md only when content differs, via temp+rename.
 * Returns true if written. Callers never invoke this on scan failure.
 */
export function writeIndexIfChanged(dir: string, body: string): boolean {
  const target = join(dir, "INDEX.md");
  const text = composeIndexFile(body);
  try {
    if (existsSync(target) && readFileSync(target, "utf8") === text) return false;
  } catch {
    // fall through and rewrite
  }
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, target);
  return true;
}
