/** Plain-text views for the `/memory` status and `/backlog` commands. */
import { existsSync } from "node:fs";
import { BUDGET_BYTES, BUDGET_LINES, ROLLUP_KEEP, ROLLUP_THRESHOLD, STORE_REL } from "./constants.ts";
import { entryName, generateIndex, indexBudget } from "./indexgen.ts";
import { lintStore } from "./lint.ts";
import { isLegacyLayout, scanArchive, scanStore } from "./store.ts";

/** Why memory is not active, or null when it is. */
export type Inactive = "no-store" | "off" | "legacy";

export function memoryStatus(root: string, today: string, inactive: Inactive | null): string {
  if (inactive === "no-store") return `memory: no store at ${STORE_REL}/ — run \`/memory init\` to create it.`;
  if (inactive === "legacy") return `memory: ${STORE_REL}/ uses the old layout and is paused — run \`/memory migrate\` (add \`dry\` to preview).`;
  const entries = scanStore(root);
  const archive = scanArchive(root);
  const body = generateIndex(entries, archive);
  const b = indexBudget(body);
  const tasks = entries.filter((e) => e.kind === "task-overview" && !e.malformed);
  const count = (s: string) => tasks.filter((e) => e.meta.status === s).length;
  const failures = lintStore(entries, body, today, new Set<string>(), archive, []);
  return [
    `Memory ${inactive === "off" ? "OFF (paused — `/memory on` to resume)" : "ON"}: ${entries.length} files, ${archive.length} archived tasks`,
    `Budget: ${Math.round(b.ratio * 100)}% (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes)`,
    `Tasks: ${count("active")} active · ${count("backlog")} backlog · ${count("done")} done (rollup when >${ROLLUP_THRESHOLD}, keeps ${ROLLUP_KEEP})`,
    failures.length ? `Lint: ${failures.length} issue(s)` : "Lint: clean",
    ...failures.map((f) => `- ${f.message}`),
  ].join("\n");
}

export function backlogList(root: string): string {
  if (!existsSync(root)) return `backlog: no store at ${STORE_REL}/ — run \`/memory init\` to create it.`;
  if (isLegacyLayout(root)) return `backlog: ${STORE_REL}/ uses the old layout — run \`/memory migrate\` first.`;
  const items = scanStore(root).filter((e) => e.kind === "task-overview" && e.meta.status === "backlog");
  if (!items.length) return "Backlog is empty.";
  return [
    `Backlog (${items.length}) — ask the agent to start one by name:`,
    ...items.map((e) => `- ${entryName(e)} (${e.path.split("/")[1]}, updated ${e.meta.updated ?? "?"}) — ${e.meta.description ?? "(no description)"}`),
  ].join("\n");
}
