/** Plain-text views for the `/memory` status and `/backlog` commands. */
import { existsSync } from "node:fs";
import { BUDGET_BYTES, BUDGET_LINES, ROLLUP_KEEP, ROLLUP_THRESHOLD } from "./constants.ts";
import { generateIndex, indexBudget, entryName } from "./indexgen.ts";
import { lintStore } from "./lint.ts";
import { scanArchive, scanStore } from "./store.ts";

/** Plain-text status for `/memory`: budget, done vs rollup threshold, fresh lint. */
export function memoryStatus(root: string, today: string): string {
  if (!existsSync(root)) return "memory: no store at .pi/memory/ — run `/memory-old init` to create it.";
  const entries = scanStore(root);
  const archive = scanArchive(root);
  const body = generateIndex(entries, archive);
  const b = indexBudget(body);
  const done = entries.filter((e) => !e.malformed && e.meta.status === "done").length;
  const backlog = entries.filter((e) => !e.malformed && e.meta.status === "backlog").length;
  const archived = archive.filter((e) => e.meta.status === "done").length;
  const failures = lintStore(entries, body, today, new Set<string>(), archive, []);
  const out = [
    `Memory store (${entries.length} entries, ${archived} archived)`,
    `Budget: ${Math.round(b.ratio * 100)}% (${b.lines}/${BUDGET_LINES} lines, ${b.bytes}/${BUDGET_BYTES} bytes)`,
    `Backlog: ${backlog} · Done tasks: ${done} (rollup when >${ROLLUP_THRESHOLD}, keeps ${ROLLUP_KEEP})`,
    failures.length ? `Lint: ${failures.length} issue(s)` : "Lint: clean",
    ...failures.map((f) => `- ${f.message}`),
  ];
  return out.join("\n");
}

/** Plain-text list of backlog tasks for `/backlog`. */
export function backlogList(root: string): string {
  if (!existsSync(root)) return "backlog: no store at .pi/memory/ — run `/memory-old init` to create it.";
  const items = scanStore(root).filter((e) => e.kind === "task" && e.meta.status === "backlog");
  if (!items.length) return "Backlog is empty.";
  return [
    `Backlog (${items.length}) — ask the agent to start one by name:`,
    ...items.map((e) => `- ${entryName(e)} (${e.path.replace(/^tasks\//, "").replace(/\.md$/, "")}, updated ${e.meta.updated ?? "?"}) — ${e.meta.description ?? "(no description)"}`),
  ].join("\n");
}
