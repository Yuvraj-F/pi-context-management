/**
 * INDEX.md generation: deterministic index body, budget accounting, injection
 * truncation, atomic write-if-changed. One index for project and tasks; task-level
 * H2 titles are not listed (each task gets one line).
 *
 *   ## Project
 *   - [H1](facts.md) — <H2 titles joined " · ">
 *   ## Tasks
 *   - [name](tasks/<slug>/overview.md) — <status> (updated D)[ — description | goal][ — files: a, b]
 *   - [archive](tasks/archive/) — <n> done tasks (<min>–<max>)
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_DIR, BUDGET_BYTES, BUDGET_LINES, H2_JOIN_MAX, INDEX_COMMENT, INDEX_NAME, INDEX_TITLE, INJECT_LIMIT_BYTES } from "./constants.ts";
import { cmp } from "./store.ts";
import type { ArchiveEntry, StoreEntry } from "./types.ts";

/** Name for an index line: H1, else the file/slug name. */
export function entryName(e: StoreEntry): string {
  const base = e.h1 ?? (e.kind === "task-overview" ? e.path.split("/")[1] : e.path.replace(/^.*\//, "").replace(/\.md$/, ""));
  return e.malformed ? `${base} ⚠ malformed frontmatter` : base;
}

/** H2 join — keep the LAST titles that fit ≤ H2_JOIN_MAX chars, prefix "… +K earlier · ". */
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

/** Generate the index body (codepoint sort, LF, trailing newline, no timestamps). */
export function generateIndex(entries: StoreEntry[], archive: ArchiveEntry[] = []): string {
  const link = (e: StoreEntry) => `[${entryName(e)}](${e.path})`;
  const project: string[] = [];
  for (const e of entries.filter((x) => x.kind === "project").sort((a, b) => cmp(a.path, b.path))) {
    const j = joinH2s(e.h2).text;
    project.push(`- ${link(e)}${j ? ` — ${j}` : ""}`);
  }
  const filesBySlug = new Map<string, string[]>();
  for (const e of entries) {
    if (e.kind !== "task-file") continue;
    const parts = e.path.split("/");
    const arr = filesBySlug.get(parts[1]) ?? [];
    arr.push(parts[2].replace(/\.md$/, ""));
    filesBySlug.set(parts[1], arr);
  }
  const rank = (e: StoreEntry) => (e.meta.status === "active" ? 0 : e.meta.status === "backlog" ? 1 : 2);
  const taskLines = entries
    .filter((e) => e.kind === "task-overview")
    .sort((a, b) => rank(a) - rank(b) || cmp(a.path, b.path))
    .map((e) => {
      const status = e.meta.status || "unknown";
      const upd = e.meta.updated ? ` (updated ${e.meta.updated})` : "";
      const text = status === "done" || status === "backlog" ? e.meta.description : e.meta.description ?? e.goal; // active: the goal line, derived by code
      const desc = text ? ` — ${text.length > 110 ? `${text.slice(0, 107)}…` : text}` : "";
      const fl = (filesBySlug.get(e.path.split("/")[1]) ?? []).sort(cmp).join(", ");
      return `- ${link(e)} — ${status}${upd}${desc}${fl ? ` — files: ${fl}` : ""}`;
    });
  const archDone = archive.filter((a) => a.meta.status === "done");
  if (archDone.length) {
    const ds = archDone.map((a) => a.meta.updated).filter((d): d is string => !!d).sort(cmp);
    const range = ds.length ? ` (${ds[0]}–${ds[ds.length - 1]})` : "";
    taskLines.push(`- [archive](tasks/${ARCHIVE_DIR}/) — ${archDone.length} done tasks${range}`);
  }
  if (!taskLines.length) taskLines.push("- (none yet)");
  const parts: string[] = [];
  if (project.length) parts.push(["## Project", "", ...project].join("\n"));
  parts.push(["## Tasks", "", ...taskLines].join("\n"));
  return parts.join("\n\n") + "\n";
}

/** Budget on the body: non-empty lines and bytes vs caps. */
export function indexBudget(body: string): { lines: number; bytes: number; ratio: number } {
  const lines = body.split("\n").filter((l) => l.trim() !== "").length;
  const bytes = Buffer.byteLength(body, "utf8");
  return { lines, bytes, ratio: Math.max(lines / BUDGET_LINES, bytes / BUDGET_BYTES) };
}

/**
 * Hard truncation of the injected body (never fail closed): over the limit,
 * drop the LAST task lines (not the archive summary) until it fits, then note
 * how many were dropped. Project lines are never dropped.
 */
export function truncateForInjection(body: string): string {
  if (Buffer.byteLength(body, "utf8") <= INJECT_LIMIT_BYTES) return body;
  const lines = body.split("\n");
  let dropped = 0;
  let insertAt = -1;
  // reserve room for the "… +K more tasks not shown" line so the result stays within the limit
  while (Buffer.byteLength(lines.join("\n"), "utf8") > INJECT_LIMIT_BYTES - 64) {
    const t = lines.findIndex((l) => l.startsWith("## Tasks"));
    if (t < 0) break;
    let i = -1;
    for (let k = lines.length - 1; k > t; k--) {
      if (lines[k].startsWith("- [") && !lines[k].includes(`](tasks/${ARCHIVE_DIR}/)`)) {
        i = k;
        break;
      }
    }
    if (i < 0) break;
    lines.splice(i, 1);
    dropped++;
    insertAt = i;
  }
  if (!dropped) return body;
  lines.splice(insertAt, 0, `- … +${dropped} more tasks not shown`);
  return lines.join("\n");
}

export function composeIndexFile(body: string): string {
  return `${INDEX_TITLE}\n\n${INDEX_COMMENT}\n\n${body}`;
}

/** Write INDEX.md only when content differs, via temp+rename. Returns true if written. */
export function writeIndexIfChanged(dir: string, body: string): boolean {
  const target = join(dir, INDEX_NAME);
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
