/**
 * Rollup: when done tasks exceed the threshold, move the oldest done task dirs
 * (whole dirs, by `updated`) into tasks/archive/ until ROLLUP_KEEP remain listed.
 * Eligible = lint-clean done overviews (description set, valid date). A name
 * collision skips the slug (reported as `rollup-collision` by lint).
 */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_DIR, DATE_RE, ROLLUP_KEEP, ROLLUP_THRESHOLD, TASKS_DIR } from "./constants.ts";
import { cmp } from "./store.ts";
import type { StoreEntry } from "./types.ts";

export interface RollupResult {
  message: string | null; // one-line note, or null when nothing was moved
  moved: string[];
  skipped: string[];
}

export function rollup(root: string, entries: StoreEntry[]): RollupResult {
  const done = entries.filter((e) => e.kind === "task-overview" && e.meta.status === "done");
  if (done.length <= ROLLUP_THRESHOLD) return { message: null, moved: [], skipped: [] };
  const eligible = done
    .filter((e) => !e.malformed && e.h1 !== null && e.meta.description && DATE_RE.test(e.meta.updated ?? ""))
    .sort((a, b) => cmp(a.meta.updated ?? "", b.meta.updated ?? "") || cmp(a.path, b.path));
  const dir = join(root, TASKS_DIR, ARCHIVE_DIR);
  const moved: string[] = [];
  const skipped: string[] = [];
  let remaining = done.length;
  for (const e of eligible) {
    if (remaining <= ROLLUP_KEEP) break;
    const slug = e.path.split("/")[1];
    if (existsSync(join(dir, slug))) {
      skipped.push(slug);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    renameSync(join(root, TASKS_DIR, slug), join(dir, slug));
    moved.push(slug);
    remaining--;
  }
  if (!moved.length) return { message: null, moved, skipped };
  return { message: `Memory rollup: archived ${moved.length} done tasks → tasks/${ARCHIVE_DIR}/.`, moved, skipped };
}
