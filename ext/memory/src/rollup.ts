/** Rollup (spec pin 5): archive the oldest done tasks once their count passes the threshold. */
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_SLUG, ROLLUP_KEEP, ROLLUP_THRESHOLD } from "./constants.ts";
import { generateArchiveIndex, writeIndexIfChanged } from "./indexgen.ts";
import { cmp, scanArchive } from "./store.ts";
import type { StoreEntry } from "./types.ts";

/**
 * Pin 5: rollup at turn_end. When done tasks > ROLLUP_THRESHOLD, move the
 * oldest done tasks (by `updated`) to tasks/archive/ until ROLLUP_KEEP remain
 * listed. Eligible = lint-clean done tasks with description:. Artifact dirs
 * stay; target-name collision → skip + lint-warn. Regenerate
 * tasks/archive/INDEX.md; return the one-line user message, or null.
 * TODO.
 */
export function rollup(
  storeRoot: string,
  entries: StoreEntry[],
): { message: string | null; skipped: string[] } {
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const done = entries.filter((e) => e.kind === "task" && e.meta.status === "done");
  if (done.length <= ROLLUP_THRESHOLD) return { message: null, skipped: [] };
  const eligible = done
    .filter((e) => !e.malformed && e.h1 && e.meta.description && DATE_RE.test(e.meta.updated ?? ""))
    .sort((a, b) => cmp(a.meta.updated, b.meta.updated) || cmp(a.path, b.path));
  const dir = join(storeRoot, "tasks", ARCHIVE_SLUG);
  const skipped: string[] = [];
  let moved = 0;
  let remaining = done.length;
  for (const e of eligible) {
    if (remaining <= ROLLUP_KEEP) break;
    const dest = join(dir, e.path.slice("tasks/".length));
    if (existsSync(dest)) {
      skipped.push(e.path);
      continue;
    }
    mkdirSync(dir, { recursive: true });
    renameSync(join(storeRoot, e.path), dest);
    moved++;
    remaining--;
  }
  if (moved === 0) return { message: null, skipped };
  const arch = scanArchive(storeRoot);
  writeIndexIfChanged(dir, generateArchiveIndex(arch));
  return { message: `Memory rollup: archived ${moved} done tasks → tasks/archive/ (listed in tasks/archive/INDEX.md).`, skipped };
}
