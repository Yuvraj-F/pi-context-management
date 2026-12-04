/**
 * Read-before-replace gate for the memory tools that overwrite existing content (memory_edit, memory_fact on an
 * existing key, memory_task on an existing task). The first call does not write: it returns what is stored now and the
 * agent must re-send. The second call writes only if the target is unchanged since it was shown, so an update is
 * always made against the real stored text, never against what the agent remembers (or imagines) it says. What counts
 * as shown is reset at every run start (resetGate): tool results do not survive between runs.
 * memory_add is append-only and not gated. Pure module: no pi imports.
 */
import { OVERVIEW_NAME, TASKS_DIR } from "./constants.ts";
import { FACT_RE, read, targetFile } from "./ops.ts";
import { bareTitle, findSections } from "./sections.ts";

export interface GateTarget {
  /** Stable id of the thing being replaced. */
  key: string;
  /** Its stored text right now. */
  current: string;
  /** Human-readable location for the message. */
  label: string;
}

type Locate = (root: string, p: any) => GateTarget | null;

const lines = (text: string) => text.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");

const LOCATE: Record<string, Locate> = {
  memory_edit(root, p) {
    if ((p.file ?? "") === OVERVIEW_NAME && typeof p.task === "string") {
      // Overview edits replace structured fields; gate on the whole file (like memory_task) so the
      // agent sees frontmatter, Goal and both sections before any of them is replaced.
      const rel = `${TASKS_DIR}/${p.task}/${OVERVIEW_NAME}`;
      const old = read(root, rel);
      return old === null ? null : { key: rel, current: old.trim(), label: rel };
    }
    const t = targetFile(root, p.file ?? "", p.task);
    if ("error" in t) return null;
    const old = read(root, t.rel);
    if (old === null) return null;
    const ls = lines(old);
    const want = (p.heading ?? "").trim();
    const hits = findSections(ls).filter((s) => s.title === want || bareTitle(s.title) === want);
    if (hits.length !== 1) return null; // missing or ambiguous: the op reports that itself
    const s = hits[0];
    return { key: `${t.rel}#${s.title}`, current: ls.slice(s.start, s.end).join("\n").trim(), label: `${t.rel}, section "${s.title}"` };
  },
  memory_fact(root, p) {
    const t = targetFile(root, "facts.md", p.task);
    if ("error" in t) return null;
    const old = read(root, t.rel);
    const key = (p.key ?? "").trim().toLowerCase();
    if (old === null || !key) return null;
    const hit = lines(old).find((l) => FACT_RE.exec(l)?.[1].toLowerCase() === key);
    return hit ? { key: `${t.rel}!${key}`, current: hit, label: `${t.rel}, fact "${p.key.trim()}"` } : null; // new key: plain add
  },
  memory_task(root, p) {
    const rel = `${TASKS_DIR}/${p.slug}/${OVERVIEW_NAME}`;
    if (typeof p.slug !== "string") return null;
    const old = read(root, rel);
    return old === null ? null : { key: rel, current: old.trim(), label: rel }; // new task: plain create
  },
};

const MAX_SHOWN = 4000;
/** (root + key) → the text the agent was shown or wrote during the current run. */
const seen = new Map<string, string>();
const id = (root: string, key: string) => `${root}\0${key}`;

/** Message to return instead of writing, or null when the call may go ahead. */
export function gateCheck(tool: string, root: string, params: any): string | null {
  const target = LOCATE[tool]?.(root, params ?? {});
  if (!target) return null;
  if (seen.get(id(root, target.key)) === target.current) return null;
  seen.set(id(root, target.key), target.current);
  const shown = target.current.length > MAX_SHOWN ? `${target.current.slice(0, MAX_SHOWN)}\n… (cut: ${target.current.length - MAX_SHOWN} more chars)` : target.current;
  return `This replaces existing memory, so it was not changed yet. Stored now (${target.label}):\n\n${shown}\n\nRe-send your call if your update is still right. Your text replaces the stored text: keep what is still true, correct what is not.`;
}

/** Forget what was shown: called at the start of every run, because the thinker drops tool results between runs. */
export function resetGate(): void {
  seen.clear();
}

/** After a successful write the agent knows the new text: do not gate its next change to the same target. */
export function gateWritten(tool: string, root: string, params: any): void {
  const target = LOCATE[tool]?.(root, params ?? {});
  if (target) seen.set(id(root, target.key), target.current);
}
