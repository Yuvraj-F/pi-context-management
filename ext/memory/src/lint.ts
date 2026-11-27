/** Lint (spec pin 3): rules over the scanned store. All findings are advisory; none block. */
import { BUDGET_BYTES, BUDGET_LINES, BUDGET_WARN_RATIO, FINDING_NAME_RE, STALE_TASK_DAYS } from "./constants.ts";
import { indexBudget, joinH2s } from "./indexgen.ts";
import type { LintFailure, StoreEntry } from "./types.ts";

/**
 * Lint checklist (all warn, none block; message = rule + exact fix):
 *   budget (80% warn / 100% error) · frontmatter per kind · finding description
 *   (present, 15–110 chars, non-placeholder, ≠ H1) · task status/updated
 *   (file changed since baseline but updated ≠ today → "set `updated: <today>`")
 *   · done-task description · active inside archive/ · malformed frontmatter
 *   · H2-join overflow → "split this file" · stale active task ≥14 days.
 * TODO.
 */
export function lintStore(
  entries: StoreEntry[],
  indexBody: string,
  today: string,
  changed: Set<string>,
  archive: StoreEntry[] = [],
  skipped: string[] = [],
): LintFailure[] {
  const out: LintFailure[] = [];
  const fail = (code: string, path: string, message: string) => out.push({ code, path, message });
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const PLACEHOLDER_RE = /^(various|misc|miscellaneous|etc\.?|todo|tbd|n\/a|notes?|stuff)$/i;

  const b = indexBudget(indexBody);
  if (b.ratio >= 1) {
    fail("budget-error", "", `Index is over budget (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes). Distill findings into curated files, then move them to findings/archive/.`);
  } else if (b.ratio >= BUDGET_WARN_RATIO) {
    fail("budget-warn", "", `Index is at ${Math.round(b.ratio * 100)}% of budget (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes). Distill and archive old findings soon.`);
  }

  for (const e of entries) {
    const p = e.path;
    if (e.malformed) {
      fail("malformed", p, `${p}: frontmatter is malformed. Fix it: a leading \`---\` block of single-line \`key: value\` pairs, closed by \`---\`.`);
      continue; // other checks would be noise
    }
    if (!e.h1) fail("no-h1", p, `${p}: missing H1. Add a first line \`# <specific title>\` — it is the entry's name in the index.`);
    if (joinH2s(e.h2).truncated) {
      fail("h2-overflow", p, `${p}: too many H2 sections to list in the index. Split this file by topic into separate root *.md files.`);
    }
    if (e.kind === "catchall") {
      if (Object.keys(e.meta).length) fail("catchall-frontmatter", p, `${p}: catch-all files take no frontmatter. Remove the leading \`---\` block.`);
    } else if (e.kind === "finding") {
      const d = e.meta.description;
      if (!d) fail("finding-description", p, `${p}: missing \`description:\`. Add frontmatter \`description: <one specific line, 15–110 chars>\`.`);
      else if (d.length < 15 || d.length > 110 || PLACEHOLDER_RE.test(d) || d === e.h1) {
        fail("finding-description", p, `${p}: \`description:\` must be one specific line of 15–110 chars, not a placeholder, different from the H1 (now ${d.length} chars).`);
      }
      if (!FINDING_NAME_RE.test(p.split("/").pop() ?? "")) fail("finding-name", p, `${p}: rename to findings/YYYY-MM-DD-slug.md (lowercase, hyphens).`);
    } else {
      const st = e.meta.status;
      const up = e.meta.updated;
      if (st !== "backlog" && st !== "active" && st !== "done") fail("task-status", p, `${p}: set frontmatter \`status: backlog\`, \`status: active\` or \`status: done\`.`);
      if (!up || !DATE_RE.test(up)) fail("task-updated", p, `${p}: set frontmatter \`updated: ${today}\` (YYYY-MM-DD).`);
      else if (changed.has(p) && up !== today) fail("task-updated", p, `${p}: you changed this task; set \`updated: ${today}\`.`);
      if ((st === "done" || st === "backlog") && !e.meta.description) fail("task-description", p, `${p}: ${st} tasks need \`description: <one line>\` in frontmatter (backlog: what and why; done: the outcome).`);
      if (st === "active" && up && DATE_RE.test(up)) {
        const days = Math.floor((Date.parse(today) - Date.parse(up)) / 86400000);
        if (days >= STALE_TASK_DAYS) fail("task-stale", p, `${p}: active but untouched for ${days} days. Mark it \`status: done\` (with description) or update its State and \`updated: ${today}\`.`);
      }
    }
  }
  for (const e of archive) {
    const p = e.path;
    if (e.malformed) fail("malformed", p, `${p}: frontmatter is malformed. Fix it: a leading \`---\` block of single-line \`key: value\` pairs, closed by \`---\`.`);
    else if (e.meta.status === "active") fail("archive-active", p, `${p}: active task inside tasks/archive/. Move it back: mv .pi/memory/${p} .pi/memory/tasks/`);
    else if (e.meta.status !== "done") fail("archive-status", p, `${p}: archived tasks need \`status: done\` in frontmatter.`);
    else if (!e.meta.description) fail("archive-description", p, `${p}: archived tasks need \`description: <one-line outcome>\` in frontmatter.`);
  }
  for (const p of skipped) {
    fail("rollup-collision", p, `${p}: cannot archive, tasks/archive/ already has a file with that name. Rename one of them.`);
  }
  return out;
}
