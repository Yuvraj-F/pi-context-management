/**
 * Lock-down guard. The agent changes the store only through the memory_* tools:
 * direct `write`/`edit` on any path inside the store, and bash commands that
 * mutate it, are blocked. Reads are unrestricted. `/memory unlock` or `MEMORY_UNLOCK=1`
 * (checked by the caller) switches the guard off; the human can always edit files by hand.
 * Functions return a block reason or null.
 */
import { realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { STORE_REL } from "./constants.ts";

const REASON =
  "The memory store is changed only through the memory_* tools (memory_add, memory_fact, memory_task, memory_edit); direct edits are blocked. Reading files is fine. Only the user can lift this (/memory unlock).";

/** realpath that tolerates a missing leaf (resolves the nearest existing ancestor). */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) return p;
    return join(real(parent), p.slice(parent.length + 1));
  }
}

/** True when `rawPath` (relative to cwd, optional leading @) resolves inside the store root. */
export function isStorePath(root: string, cwd: string, rawPath: string): boolean {
  try {
    const rel = relative(real(resolve(root)), real(resolve(cwd, rawPath.replace(/^@/, ""))));
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  } catch {
    return false; // unresolvable → never fail closed
  }
}

/** Block `write`/`edit` of anything inside the store. */
export function lockdownCheck(root: string, cwd: string, tool: string, rawPath: string): string | null {
  if (tool !== "write" && tool !== "edit") return null;
  return isStorePath(root, cwd, rawPath) ? REASON : null;
}

/**
 * Best-effort: a bash command that names the store and looks like a mutation
 * (redirect, tee, sed -i, mv/rm/cp…) is blocked. Read-only commands (cat, grep,
 * ls, `2>&1`, `>/dev/null`) and git index/history commands pass. Same limits as
 * any regex guard — it stops accidents, not a determined agent.
 */
export function bashStoreWriteCheck(command: string): string | null {
  const NAMES_STORE = new RegExp(`${STORE_REL.replace(/[./]/g, "\\$&")}(?=$|[\\s/"'\\\\;&|<>)])`);
  if (!NAMES_STORE.test(command)) return null;
  const c = command.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*\/dev\/null/g, "");
  for (const m of c.matchAll(/>>?\s*["']?([^\s"';&|<>]+)/g)) if (NAMES_STORE.test(m[1])) return REASON;
  const GIT_SAFE = /^\s*git\s+(?:-C\s+\S+\s+)?(?:add|commit|status|diff|log|show|ls-files|check-ignore|rm\s+(?:-\S+\s+)*--cached)\b/;
  const unquoted = c.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  const rest = unquoted.split(/&&|\|\||;|\|/).filter((s) => !GIT_SAFE.test(s)).join(" ; ");
  if (/\btee\b|\bsed\s+(-\S*\s+)*-\S*i|\bperl\s+-\S*i|\b(mv|rm|cp|truncate|dd|install|ln)\b|\bgit\s+(?:-C\s+\S+\s+)?(?:restore|checkout|reset|clean|stash|apply|revert)\b/.test(rest)) return REASON;
  return null;
}
