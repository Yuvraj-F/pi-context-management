/**
 * README lint (advisory): after a run, check the "units" (top-level directories, plus the
 * project root) whose files were written or edited. A unit without a README.md, or whose
 * README was not touched while other files in it were, gets a one-line note. Pure functions.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { README_CAP_BYTES, README_NAME, isSkippedDir } from "./readme.ts";

export interface Finding {
  code: string;
  unit: string; // "" = project root
  message: string;
}

/** Top-level directory name of `abs` inside `cwd` ("" for root files); null when outside or skipped. */
export function unitOf(cwd: string, abs: string): string | null {
  const rel = relative(resolve(cwd), abs);
  if (rel === "" || rel.startsWith("..")) return null;
  const parts = rel.split(sep);
  if (parts.length === 1) return "";
  return isSkippedDir(parts[0]) ? null : parts[0];
}

/**
 * `touched` = absolute paths written or edited during the run. `readmeUpdated(unit)` (optional) says whether the unit's README
 * changed on disk since its files were touched, so a README edited through bash counts as updated.
 */
export function readmeFindings(cwd: string, touched: Set<string>, readmeUpdated?: (unit: string) => boolean): Finding[] {
  const byUnit = new Map<string, { readme: boolean; other: boolean }>();
  for (const abs of touched) {
    const unit = unitOf(cwd, abs);
    if (unit === null) continue;
    const isReadme = abs === join(cwd, unit, README_NAME);
    const cur = byUnit.get(unit) ?? { readme: false, other: false };
    if (isReadme) cur.readme = true;
    else cur.other = true;
    byUnit.set(unit, cur);
  }
  const out: Finding[] = [];
  for (const [unit, t] of [...byUnit].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const where = unit === "" ? "the project root" : `\`${unit}/\``;
    const readme = join(cwd, unit, README_NAME);
    if (!existsSync(readme)) {
      if (t.other) out.push({ code: "no-readme", unit, message: `${where} has no README.md. Add one that explains what it is and how to use it, enough to use it without reading the code.` });
    } else if (t.other && !t.readme && unit !== "" && !readmeUpdated?.(unit)) {
      out.push({ code: "readme-stale", unit, message: `You changed files in ${where} and its README.md has not been modified since. Update it if usage, layout or behavior changed; if nothing it describes changed, ignore this.` });
    }
  }
  const root = join(cwd, README_NAME);
  try {
    if (existsSync(root) && Buffer.byteLength(readFileSync(root, "utf8"), "utf8") > README_CAP_BYTES) {
      out.push({ code: "readme-big", unit: "", message: `README.md is over ${README_CAP_BYTES} bytes and is injected into every prompt, past that it is cut. Trim it and move detail into per-directory READMEs.` });
    }
  } catch {
    // unreadable → skip
  }
  return out;
}
