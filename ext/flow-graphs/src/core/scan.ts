/** Static scan (LINT, not a sandbox) of node code. Node code computes and returns labels.
 *
 * This is deterministic pattern matching on the source text; it is not a security boundary. A determined
 * author can evade a regex scan (obfuscation, string building). Its job is to make the obvious paths loud
 * at load/edit time, and the reference describes it as a lint, not a guarantee.
 *
 * Two kinds of finding, both errors:
 *  1. MODULE LOADING (import / export-from / require / dynamic import): allowed only for specifiers in
 *     ALLOWED_MODULES — currently empty, so any module reference fails (relative paths included: code nodes are
 *     imported from a data: URL and cannot resolve siblings anyway). An allowlist closes the old blocklist's gaps
 *     (os, http/https, vm, worker_threads, module/createRequire, …) by construction.
 *  2. ESCAPE HATCHES that are not imports: eval (direct or indirect), any Function reference, globalThis,
 *     any process reference (getBuiltinModule/env/cwd/exit/binding/...), .constructor(...) calls. */
import { existsSync, readFileSync } from "node:fs";

/** Module specifiers node code may load. Empty on purpose; add an exact specifier (e.g. "node:util") when a node has a case. */
const ALLOWED_MODULES = new Set<string>();

const SPECIFIER_PATTERNS: Array<[RegExp, string]> = [
  [/\bimport\s+(?:type\s+)?[^;'"]*?\bfrom\s*["']([^"']+)["']/g, "import"],
  [/\bimport\s*["']([^"']+)["']/g, "side-effect import"],
  [/\bexport\s+[^;'"]*?\bfrom\s*["']([^"']+)["']/g, "re-export"],
  [/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g, "require"],
  [/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g, "dynamic import"],
];

/** A computed specifier can't be checked against the allowlist, so it is never allowed. */
const NON_LITERAL: Array<[RegExp, string]> = [
  [/\brequire\s*\(\s*[^"'\s)]/, "require(...) with a computed argument"],
  [/\bimport\s*\(\s*[^"'\s)]/, "dynamic import(...) with a computed argument"],
];

const ESCAPE_HATCHES: Array<[RegExp, string]> = [
  [/\beval\b/, "eval (direct or indirect, e.g. (0, eval))"],
  [/\bFunction\b/, "`Function` reference (dynamic code, with or without new)"],
  [/\bglobalThis\s*[.[]/, "globalThis access"],
  [/\bprocess\b/, "`process` reference (getBuiltinModule, env, cwd, exit, binding, ...)"],
  [/\.\s*constructor\s*\(/, ".constructor(...) call"],
];

/** The human-readable rule labels, for generated documentation (src/reference-gen.ts) — stays in sync by construction. */
export const SCAN_RULE_LABELS = [
  "any import / require / dynamic import (allowlist is empty)",
  ...NON_LITERAL.map(([, w]) => w),
  ...ESCAPE_HATCHES.map(([, w]) => w),
];

const WHY = "node code may not import modules (allowlist is empty; a code node only computes and returns a label)";
// NOTE: the ESCAPE_HATCHES regexes match the bare identifier (process, Function, eval), not just the
// known dangerous member accesses — a member pattern like /process\.env/ misses process.getBuiltinModule
// and aliasing (const q = process). Comment mentions of these words also fire; that is accepted.

/** Returns one message per hit, or [] if the file is clean (or absent — the file-exists validator reports that). */
export function scanNodeFile(path: string): string[] {
  if (!existsSync(path)) return [];
  const src = readFileSync(path, "utf8");
  const out: string[] = [];
  for (const [re, what] of SPECIFIER_PATTERNS) {
    for (const m of src.matchAll(re)) if (!ALLOWED_MODULES.has(m[1])) out.push(`${what} of "${m[1]}" — ${WHY}`);
  }
  for (const [re, what] of NON_LITERAL) if (re.test(src)) out.push(`${what} — ${WHY}`);
  for (const [re, what] of ESCAPE_HATCHES) if (re.test(src)) out.push(what);
  return out;
}
