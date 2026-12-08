/** Cheap guard on node code: flag direct module imports and dynamic escape hatches. globals are not imports but still flagged. */
import { existsSync, readFileSync } from "node:fs";

const PATTERNS: Array<[RegExp, string]> = [
  [/\brequire\s*\(/, "require(...)"],
  [/\bimport\s*\(/, "dynamic import(...)"],
  [/\bfrom\s+["'](fs|node:fs|fs\/promises|node:fs\/promises|net|node:net|child_process|node:child_process)["']/, "import of fs/net/child_process"],
  [/\beval\s*\(/, "eval(...)"],
  [/\bnew\s+Function\s*\(/, "new Function(...)"],
  [/\bglobalThis\s*[.[]/, "globalThis access"],
  [/\bprocess\s*\.\s*(cwd|env|exit|binding)/, "process access"],
];

/** Returns one message per hit, or [] if the file is clean (or absent — the file-exists validator reports that). */
export function scanNodeFile(path: string): string[] {
  if (!existsSync(path)) return [];
  const src = readFileSync(path, "utf8");
  const out: string[] = [];
  for (const [re, what] of PATTERNS) if (re.test(src)) out.push(what);
  return out;
}
