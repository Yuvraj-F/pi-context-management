/**
 * Lint: rules over the scanned store. Findings are advisory at turn_end; tool
 * writes (src/txn.ts) refuse only failures that the write itself introduces.
 * Messages carry the violated rule and the exact fix.
 */
import { ARCHIVE_DIR, BUDGET_BYTES, BUDGET_LINES, BUDGET_WARN_RATIO, DATE_RE, OVERVIEW_NAME, STALE_TASK_DAYS, TASK_SLUG_RE } from "./constants.ts";
import { indexBudget, joinH2s } from "./indexgen.ts";
import { cmp } from "./store.ts";
import type { ArchiveEntry, LintFailure, StoreEntry } from "./types.ts";

/**
 * `changed` = store paths added/modified since the last snapshot; a task counts
 * as changed when any `.md` under tasks/<slug>/ is in it. `skipped` = rollup
 * collisions (archive slugs that could not be moved).
 */
export function lintStore(
  entries: StoreEntry[],
  indexBody: string,
  today: string,
  changed: Set<string>,
  archive: ArchiveEntry[] = [],
  skipped: string[] = [],
): LintFailure[] {
  const out: LintFailure[] = [];
  const fail = (code: string, path: string, message: string) => out.push({ code, path, message });

  const b = indexBudget(indexBody);
  if (b.ratio >= 1) {
    fail("budget-error", "", `Index is over budget (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes). Split catch-alls, then archive done tasks.`);
  } else if (b.ratio >= BUDGET_WARN_RATIO) {
    fail("budget-warn", "", `Index is at ${Math.round(b.ratio * 100)}% of budget (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes). Distill and archive old tasks soon.`);
  }

  const overviewSlugs = new Set<string>();
  for (const e of entries) if (e.kind === "task-overview") overviewSlugs.add(e.path.split("/")[1]);
  const missingOverview = new Set<string>();
  for (const e of entries) {
    if (e.kind !== "task-file") continue;
    const slug = e.path.split("/")[1];
    if (!overviewSlugs.has(slug)) missingOverview.add(slug);
  }

  for (const e of entries) {
    const p = e.path;
    if (e.malformed) {
      fail("malformed", p, `${p}: frontmatter is malformed. Fix it: a leading \`---\` block of single-line \`key: value\` pairs, closed by \`---\`.`);
      continue; // other checks would be noise
    }
    if (!e.h1) fail("no-h1", p, `${p}: missing H1. Add a first line \`# <specific title>\` — it is the entry's name in the index.`);
    if (e.kind === "project" && joinH2s(e.h2).truncated) {
      fail("h2-overflow", p, `${p}: too many H2 sections to list in the index. Split this file by topic into separate root *.md files.`);
    }
    if (e.kind === "project" || e.kind === "task-file") {
      if (Object.keys(e.meta).length) fail("catchall-frontmatter", p, `${p}: catch-all files take no frontmatter. Remove the leading \`---\` block.`);
      continue;
    }
    const slug = p.split("/")[1];
    if (!TASK_SLUG_RE.test(slug)) fail("invalid-slug", p, `${p}: invalid task slug "${slug}". Use lowercase letters, digits and hyphens.`);
    const st = e.meta.status;
    const up = e.meta.updated;
    const changedTask = [...changed].some((k) => k.startsWith(`tasks/${slug}/`) && k.endsWith(".md"));
    if (st !== "backlog" && st !== "active" && st !== "done") fail("task-status", p, `${p}: set frontmatter \`status: backlog\`, \`status: active\` or \`status: done\`.`);
    if (!up || !DATE_RE.test(up)) fail("task-updated", p, `${p}: set frontmatter \`updated: ${today}\` (YYYY-MM-DD).`);
    else if (changedTask && up !== today) fail("task-updated", p, `${p}: this task changed; set \`updated: ${today}\`.`);
    if ((st === "done" || st === "backlog") && !e.meta.description) fail("task-description", p, `${p}: ${st} tasks need \`description: <one line>\` in frontmatter (backlog: what and why; done: the outcome).`);
    if (st === "active" && up && DATE_RE.test(up)) {
      const days = Math.floor((Date.parse(today) - Date.parse(up)) / 86400000);
      if (days >= STALE_TASK_DAYS) fail("task-stale", p, `${p}: active but untouched for ${days} days. Mark it done (memory_task status=done, with a description) or update its State.`);
    }
  }

  for (const slug of [...missingOverview].sort(cmp)) {
    const p = `tasks/${slug}/${OVERVIEW_NAME}`;
    fail("missing-overview", p, `${p} is missing. Every task dir needs an overview.md (create it with memory_task).`);
  }
  for (const a of archive) {
    const p = `tasks/${ARCHIVE_DIR}/${a.slug}/${OVERVIEW_NAME}`;
    if (a.malformed) fail("malformed", p, `${p}: frontmatter is malformed or the overview is missing.`);
    else if (a.meta.status === "active") fail("archive-active", p, `${p}: active task inside tasks/archive/. Ask the user to move it back.`);
    else if (a.meta.status !== "done") fail("archive-status", p, `${p}: archived tasks need \`status: done\` in frontmatter.`);
    else if (!a.meta.description) fail("archive-description", p, `${p}: archived tasks need \`description: <one-line outcome>\` in frontmatter.`);
  }
  for (const s of skipped) fail("rollup-collision", s, `${s}: cannot archive, tasks/archive/ already has a task dir with that name. Rename one of them.`);
  return out;
}
