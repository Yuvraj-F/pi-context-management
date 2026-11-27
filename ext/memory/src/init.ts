/** `/memory init`: scaffold the store and copy the skill into the current project. Idempotent. */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SKILL_PATH, STORE_REL } from "./constants.ts";
import { generateIndex, writeIndexIfChanged } from "./indexgen.ts";
import { scanArchive, scanStore, storeRootOf } from "./store.ts";

export const TEMPLATES: Record<string, string> = {
  "facts.md": "# facts\n\nCurrent truths. Overwrite on change; the \"why\" lives in decisions.md.\n",
  "decisions.md": "# decisions\n\nAppend-only. One `## YYYY-MM-DD (topic)` section per decision: what + why.\n",
  "pitfalls.md": "# pitfalls\n\nAppend-only. Symptom \u2192 cause \u2192 fix, 1\u20133 lines each.\n",
};

export function extDir(): string {
  try {
    return dirname(realpathSync(fileURLToPath(import.meta.url)));
  } catch {
    return typeof __dirname !== "undefined" ? __dirname : "";
  }
}

/** Idempotent: creates only what is missing; never overwrites. */
export function initStore(cwd: string): string {
  const root = storeRootOf(cwd);
  const made: string[] = [];
  const had = existsSync(root);
  for (const d of ["", "findings", "tasks"]) {
    const p = join(root, d);
    if (!existsSync(p)) mkdirSync(p, { recursive: true });
  }
  for (const [name, text] of Object.entries(TEMPLATES)) {
    const p = join(root, name);
    if (!existsSync(p)) {
      writeFileSync(p, text);
      made.push(`${STORE_REL}/${name}`);
    }
  }
  const skillDst = join(cwd, SKILL_PATH);
  let skillNote = "";
  if (!existsSync(skillDst)) {
    const src = join(extDir(), "SKILL.md");
    if (existsSync(src)) {
      mkdirSync(dirname(skillDst), { recursive: true });
      writeFileSync(skillDst, readFileSync(src));
      made.push(SKILL_PATH);
    } else {
      skillNote = `\nWARNING: SKILL.md not found next to the extension (${extDir()}); copy it to ${SKILL_PATH} manually.`;
    }
  }
  const entries = scanStore(root);
  writeIndexIfChanged(root, generateIndex(entries, scanArchive(root)));
  if (!made.length && had) return `memory: already initialized at ${STORE_REL}/ (nothing to create).` + skillNote;
  return (
    `memory: initialized ${STORE_REL}/ in ${cwd}\nCreated: ${made.join(", ") || "(directories only)"}\n` +
    `The index and contract are injected from the next prompt. Run /reload so pi lists the new skill.` +
    skillNote
  );
}
