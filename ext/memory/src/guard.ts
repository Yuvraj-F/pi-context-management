/**
 * Write guard (spec pin 4): classifies tool paths against the store and
 * blocks writes that break the rules (generated INDEX.md, write over an
 * existing file, off-layout new files, edit without a fresh read, bash
 * mutations of the store). All functions return a block reason or null.
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ARCHIVE_SLUG, FINDING_NAME_RE, SKILL_PATH, STORE_REL, TASK_SLUG_RE } from "./constants.ts";
import { hashFile } from "./store.ts";

export type StorePath = {
  abs: string;
  rel: string; // store-root-relative, "/" separators
  parts: string[];
  name: string;
  scope: "index" | "store"; // "store" = guarded .md file (not artifacts / non-md)
};

/**
 * Resolve a tool path against the store (realpath, missing leaf ok).
 * Returns null when outside the store, an artifact (tasks/<slug>/**), a
 * non-.md file, or unresolvable (never fail closed).
 */
export function classifyStorePath(storeRoot: string, rawPath: string, cwd: string): StorePath | null {
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return join(real(dirname(p)), p.slice(dirname(p).length + 1)); // missing leaf
    }
  };
  let root: string;
  let abs: string;
  try {
    root = real(resolve(storeRoot));
    abs = real(resolve(cwd, rawPath.replace(/^@/, "")));
  } catch {
    return null;
  }
  const rel = relative(root, abs).split("\\").join("/");
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  const parts = rel.split("/");
  const name = parts[parts.length - 1];
  if (name === "INDEX.md") return { abs, rel, parts, name, scope: "index" };
  if (parts[0] === "tasks" && parts.length > 2 && parts[1] !== ARCHIVE_SLUG) return null;
  if (!name.endsWith(".md")) return null;
  return { abs, rel, parts, name, scope: "store" };
}

/**
 * Pin 4: returns a block reason (rule + exact fix) or null to allow.
 * `known` = realpath → content hash of the last version the model read/wrote.
 */
export function guardCheck(
  storeRoot: string,
  tool: string,
  rawPath: string,
  cwd: string,
  known: Map<string, string>,
  skillRead = true,
): string | null {
  if (tool !== "write" && tool !== "edit") return null;
  const sp = classifyStorePath(storeRoot, rawPath, cwd);
  if (!sp) return null;
  const { abs, rel, parts, name } = sp;
  if (sp.scope === "index") {
    return `${rel} is generated — never edit it. Edit the source file's H1/H2 titles or frontmatter instead; the index regenerates next turn.`;
  }
  if (!skillRead) {
    return `Before your first memory write, read the memory skill with the read tool: ${SKILL_PATH}. Then retry this ${tool}.`;
  }
  if (tool === "write") {
    if (existsSync(abs)) {
      return `\`write\` over existing store file ${rel} is not allowed. Use the read tool on it, then \`edit\` in place (supersede, don't delete).`;
    }
    const ok =
      parts.length === 1 ||
      (parts[0] === "findings" && parts.length === 2 && FINDING_NAME_RE.test(name)) ||
      (parts[0] === "tasks" && parts.length === 2 && TASK_SLUG_RE.test(name) && name !== `${ARCHIVE_SLUG}.md`);
    if (!ok) {
      return `New file ${rel} does not match the store layout. Memory layout: findings/YYYY-MM-DD-slug.md · tasks/<slug>.md · tasks/<slug>/** (artifacts) · root *.md (catch-all).`;
    }
    return null;
  }
  // edit: needs a prior read whose content still matches the file on disk
  if (!existsSync(abs)) return null; // the edit tool reports the missing file itself
  let cur: string;
  try {
    cur = hashFile(abs);
  } catch {
    return null;
  }
  const seen = known.get(abs);
  if (seen === undefined) {
    return `Read ${rel} with the read tool before editing it (\`cat\` via bash doesn't count), then retry the edit.`;
  }
  if (seen !== cur) {
    return `${rel} changed since you last read it (another process wrote it). Re-read it with the read tool, then retry the edit.`;
  }
  return null;
}

/**
 * Best-effort: a bash command that names the store and looks like a mutation
 * (redirect, tee, sed -i, mv/rm/cp…) bypasses the write guard → block it.
 * Read-only commands (cat/grep/ls, `2>&1`, `>/dev/null`) pass.
 */
export function bashStoreWriteCheck(command: string, cwd: string): string | null {
  if (!/\.pi\/memory\b/.test(command)) return null;
  if (!existsSync(resolve(cwd, STORE_REL))) return null; // no store → nothing to protect
  // Archive moves (rollup undo, manual findings archiving) are legitimate: one plain `mv`.
  const mv = /^\s*(?:mkdir -p \S+\s*&&\s*)?mv\s+(?:-\S+\s+)?(\S+)\s+(\S+)\s*$/.exec(command);
  if (mv && /(^|\/)archive(\/|$)/.test(`${mv[1]} ${mv[2]}`) && !/INDEX\.md/.test(command)) return null;
  const msg = `Don't modify the memory store through bash (it skips the store guards). Read ${SKILL_PATH}, read the file with the read tool, then use the \`edit\` tool.`;
  const c = command.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*\/dev\/null/g, "");
  // 1. a redirect whose target is the store (quotes kept so quoted targets are seen)
  for (const m of c.matchAll(/>>?\s*["']?([^\s"';&|<>]+)/g)) if (/\.pi\/memory\b/.test(m[1])) return msg;
  // 2. other mutators; quoted text is ignored and safe git segments (index/history only) are skipped
  const GIT_SAFE = /^\s*git\s+(?:-C\s+\S+\s+)?(?:add|commit|status|diff|log|show|ls-files|check-ignore|rm\s+(?:-\S+\s+)*--cached)\b/;
  const unquoted = c.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, "''");
  const rest = unquoted.split(/&&|\|\||;|\|/).filter((s) => !GIT_SAFE.test(s)).join(" ; ");
  if (/\btee\b|\bsed\s+(-\S*\s+)*-\S*i|\bperl\s+-\S*i|\b(mv|rm|cp|truncate|dd|install|ln)\b|\bgit\s+(?:-C\s+\S+\s+)?(?:restore|checkout|reset|clean|stash|apply|revert)\b/.test(rest)) return msg;
  return null;
}

/** Record the current content hash of a guarded store file as known. */
export function settleKnown(storeRoot: string, rawPath: string, cwd: string, known: Map<string, string>): void {
  const sp = classifyStorePath(storeRoot, rawPath, cwd);
  if (!sp || sp.scope !== "store" || !existsSync(sp.abs)) return;
  try {
    known.set(sp.abs, hashFile(sp.abs));
  } catch {
    // unreadable → leave unknown
  }
}
