/**
 * Lock-down of flow-managed files: `work/<slug>/plan.md`, its audit log, and `.pi/flow/`. The agent changes
 * them only through the stage_done / plan_* tools. Reads are free; the human can always edit by hand.
 * `FLOW_UNLOCK=1` (checked by the caller) lifts it. Same limits as any regex guard for bash.
 */
import { isAbsolute, relative, resolve, sep } from "node:path";

const REASON = "This file is managed by the flow tools (plan_add, plan_update, plan_remove, stage_done); direct edits are blocked. Reading is fine.";

export function isFlowManaged(cwd: string, rawPath: string): boolean {
  const rel = relative(resolve(cwd), resolve(cwd, rawPath.replace(/^@/, "")));
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  const p = rel.split(sep);
  if (p[0] === ".pi" && p[1] === "flow") return true;
  return p[0] === "work" && p.length === 3 && (p[2] === "plan.md" || p[2] === "plan-audit.jsonl");
}

export function flowPathReason(cwd: string, tool: string, rawPath: string): string | null {
  if (tool !== "write" && tool !== "edit") return null;
  return isFlowManaged(cwd, rawPath) ? REASON : null;
}

export function flowBashReason(command: string): string | null {
  if (!/(^|[\s/"'])(plan\.md|plan-audit\.jsonl)\b|\.pi\/flow(?=$|[\s/"'\\;&|<>)])/.test(command)) return null;
  const c = command.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*\/dev\/null/g, "");
  for (const m of c.matchAll(/>>?\s*["']?([^\s"';&|<>]+)/g)) if (/plan\.md|plan-audit\.jsonl|\.pi\/flow/.test(m[1])) return REASON;
  const GIT_SAFE = /^\s*git\s+(?:-C\s+\S+\s+)?(?:add|commit|status|diff|log|show|ls-files|check-ignore)\b/;
  const unquoted = c.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  const rest = unquoted.split(/&&|\|\||;|\|/).filter((s) => !GIT_SAFE.test(s)).join(" ; ");
  return /\btee\b|\bsed\s+(-\S*\s+)*-\S*i|\bperl\s+-\S*i|\b(mv|rm|cp|truncate|dd|install|ln)\b/.test(rest) ? REASON : null;
}
