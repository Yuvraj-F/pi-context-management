/**
 * Store creation. `ensureStore` is idempotent and creates only what is missing
 * (directories, catch-all templates, INDEX.md); it never overwrites content.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OFF_NAME, RESERVED_FILES, STORE_REL, TASKS_DIR } from "./constants.ts";
import { generateIndex, writeIndexIfChanged } from "./indexgen.ts";
import { scanArchive, scanStore, storeRootOf } from "./store.ts";

export const TEMPLATES: Record<(typeof RESERVED_FILES)[number], string> = {
  "facts.md": "# facts\n\nCurrent truths, one bullet per key. Replaced in place when the truth changes; the why lives in decisions.md.\n",
  "decisions.md": "# decisions\n\nAppend-only. One `## YYYY-MM-DD (title)` section per decision: what + why.\n",
  "pitfalls.md": "# pitfalls\n\nAppend-only. One `## YYYY-MM-DD (title)` section per pitfall: symptom → cause → fix.\n",
  "findings.md": "# findings\n\nResearch results and findings. One `## YYYY-MM-DD (title)` section each.\n",
};

/** Create the store skeleton if missing. Returns the paths created (store-relative). */
export function ensureStore(root: string): string[] {
  const made: string[] = [];
  mkdirSync(join(root, TASKS_DIR), { recursive: true });
  for (const [name, text] of Object.entries(TEMPLATES)) {
    const p = join(root, name);
    if (!existsSync(p)) {
      writeFileSync(p, text);
      made.push(name);
    }
  }
  writeIndexIfChanged(root, generateIndex(scanStore(root), scanArchive(root)));
  return made;
}

/** `/memory init`: create the store (and clear a disabled marker). */
export function initStore(cwd: string): string {
  const root = storeRootOf(cwd);
  const had = existsSync(root);
  const made = ensureStore(root);
  if (!made.length && had) return `memory: already initialized at ${STORE_REL}/ (nothing to create).`;
  return `memory: initialized ${STORE_REL}/ — created ${made.join(", ") || "directories"}. Memory tools and the index are active from the next prompt. \`/memory off\` pauses it (marker ${STORE_REL}/${OFF_NAME}).`;
}
