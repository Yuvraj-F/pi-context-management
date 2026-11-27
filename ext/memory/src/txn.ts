/**
 * Atomic tool-driven writes. `commitFiles` stages full new contents for a few
 * store files, writes them (temp+rename), lints the whole store, and restores
 * the previous contents if the write introduced any lint failure. Failures that
 * already existed before the write never block it. On success INDEX.md is
 * regenerated. Nothing is changed when the result is `ok: false`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { OVERVIEW_NAME, RESERVED_FILES, TASKS_DIR, TASK_SLUG_RE } from "./constants.ts";
import { generateIndex, writeIndexIfChanged } from "./indexgen.ts";
import { lintStore } from "./lint.ts";
import { cmp, diffSnapshots, localDate, resolveInside, scanArchive, scanStore, snapshotStore } from "./store.ts";

/**
 * Advisory codes: never block a write. These describe store size or age, not a broken
 * entry, and the agent cannot fix them with the memory tools (the index truncates old
 * titles itself; rollup archives old tasks at turn_end).
 */
const NON_BLOCKING = new Set(["budget-warn", "budget-error", "task-stale", "h2-overflow", "rollup-collision"]);

export interface TxnResult {
  ok: boolean;
  message: string; // on failure: why nothing changed
  changed: string[];
}

/** A path a tool may write: root `<name>.md` (not INDEX.md) or tasks/<slug>/{overview,decisions,facts,pitfalls,findings}.md. */
export function writablePath(rel: string): string | null {
  const parts = rel.split("/");
  if (parts.length === 1 && /^[A-Za-z0-9._-]+\.md$/.test(rel) && rel !== "INDEX.md") return null;
  if (parts.length === 3 && parts[0] === TASKS_DIR) {
    if (!TASK_SLUG_RE.test(parts[1]) || parts[1] === "archive") return `invalid task slug "${parts[1]}"`;
    if (parts[2] === OVERVIEW_NAME || (RESERVED_FILES as readonly string[]).includes(parts[2])) return null;
  }
  return `${rel} is not a memory file`;
}

function lintSigs(root: string, changed: Set<string>, today: string): Map<string, string> {
  const entries = scanStore(root);
  const archive = scanArchive(root);
  const out = new Map<string, string>();
  for (const f of lintStore(entries, generateIndex(entries, archive), today, changed, archive, [])) out.set(`${f.code}|${f.path}`, f.message);
  return out;
}

function atomicWrite(abs: string, text: string): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = `${abs}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, abs);
}

export function commitFiles(root: string, edits: Record<string, string>, today = localDate()): TxnResult {
  const rels = Object.keys(edits).sort(cmp);
  const abs = new Map<string, string>();
  for (const rel of rels) {
    const bad = writablePath(rel);
    if (bad) return { ok: false, message: bad, changed: [] };
    try {
      abs.set(rel, resolveInside(root, rel));
    } catch (e) {
      return { ok: false, message: (e as Error).message, changed: [] };
    }
  }
  const before = lintSigs(root, new Set(), today);
  const backup = new Map<string, string | null>();
  for (const rel of rels) backup.set(rel, existsSync(abs.get(rel)!) ? readFileSync(abs.get(rel)!, "utf8") : null);

  const snap0 = snapshotStore(root);
  const restore = () => {
    for (const rel of rels) {
      const old = backup.get(rel)!;
      const p = abs.get(rel)!;
      if (old === null) {
        rmSync(p, { force: true });
        try {
          rmdirSync(dirname(p)); // drop a task dir we just created (only if empty)
        } catch {
          // not empty / not ours
        }
      } else atomicWrite(p, old);
    }
  };
  try {
    for (const rel of rels) atomicWrite(abs.get(rel)!, edits[rel]);
    const changed = diffSnapshots(snap0, snapshotStore(root, snap0));
    const after = lintSigs(root, changed, today);
    const introduced = [...after].filter(([sig]) => !before.has(sig) && !NON_BLOCKING.has(sig.split("|")[0])).map(([, m]) => m);
    if (introduced.length) {
      restore();
      return { ok: false, message: `rejected, nothing changed:\n${introduced.map((m) => `- ${m}`).join("\n")}`, changed: [] };
    }
  } catch (e) {
    restore();
    return { ok: false, message: `write failed, nothing changed: ${(e as Error).message}`, changed: [] };
  }
  writeIndexIfChanged(root, generateIndex(scanStore(root), scanArchive(root)));
  return { ok: true, message: "ok", changed: rels };
}

