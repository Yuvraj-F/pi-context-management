/** Import allowlist for node code: node code computes and returns labels; it does not touch the world.
 * Any import/export-from/require — bare, relative, or absolute — is an error unless the module is
 * allowlisted here (currently: none). This closes the old blocklist's gaps (os, http/https, vm,
 * worker_threads, module/createRequire, …) by construction instead of enumeration. */
const ALLOWED: Array<[RegExp, string]> = [
  // intentionally empty: add a line like [/\bnode:util\b/, "node:util"] when a node has a case for it
];
import { existsSync, readFileSync } from "node:fs";
const IMPORT_PATTERNS: Array<[RegExp, string]> = [
  [/\brequire\s*\(/, "require(...)"],
  [/\bimport\s*\(/, "dynamic import(...)"],
  [/\bimport\s+(?:type\s+)?[^;]*\bfrom\s*["']/, "static import"],
  [/\bimport\s*["']/, "side-effect import"],
  [/\bexport\s+[^;]*\bfrom\s*["']/, "re-export"],
];

/** Returns one message per hit, or [] if the file is clean (or absent — the file-exists validator reports that). */
export function scanNodeFile(path: string): string[] {
  if (!existsSync(path)) return [];
  const src = readFileSync(path, "utf8");
  const out: string[] = [];
  for (const [re, what] of IMPORT_PATTERNS) {
    const m = src.match(re);
    if (m) {
      const allowed = ALLOWED.find(([are]) => are.test(src));
      if (!allowed) out.push(`${what} — node code may not import modules (allowlist is empty; a code node only computes and returns a label)`);
    }
  }
  return out;
}
