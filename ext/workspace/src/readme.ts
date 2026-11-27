/**
 * README injection and the conditional directory map.
 *
 * The root README.md is appended to the system prompt (capped). Directories (depth ≤ 2)
 * that have their own README.md but are not mentioned in the root README get one line
 * each, so nothing useful is invisible; in a well-kept repo the root README links to
 * them all and the map is empty (costs nothing).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const README_NAME = "README.md";
export const README_CAP_BYTES = 6000;
export const MAP_MAX_LINES = 20;
export const SKIP_DIRS = new Set(["node_modules", "tmp", "results", "dist", "build", "out", "venv", "__pycache__", "coverage", "target"]);

export function isSkippedDir(name: string): boolean {
  return name.startsWith(".") || SKIP_DIRS.has(name);
}

/** First H1, else first non-empty non-heading line, trimmed to 100 chars. */
export function summaryOf(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const h1 = lines.find((l) => /^# +\S/.test(l));
  const line = h1 ? h1.replace(/^# +/, "") : (lines.find((l) => l.trim() && !l.startsWith("#")) ?? "");
  return line.trim().slice(0, 100);
}

/** Cut at a line boundary within `cap` bytes; returns the text and whether it was cut. */
export function capText(text: string, cap: number): { text: string; cut: boolean } {
  if (Buffer.byteLength(text, "utf8") <= cap) return { text, cut: false };
  const out: string[] = [];
  let used = 0;
  for (const line of text.split("\n")) {
    used += Buffer.byteLength(line, "utf8") + 1;
    if (used > cap) break;
    out.push(line);
  }
  return { text: out.join("\n"), cut: true };
}

function subdirs(abs: string): string[] {
  try {
    return readdirSync(abs, { withFileTypes: true }).filter((d) => d.isDirectory() && !isSkippedDir(d.name)).map((d) => d.name).sort();
  } catch {
    return [];
  }
}

/** One line per directory (depth ≤ 2) with a README.md that the root README never mentions. */
export function dirMap(cwd: string, rootText: string): string[] {
  const out: string[] = [];
  const mentioned = (rel: string) => rootText.includes(`${rel}/`) || rootText.includes(`${rel}${README_NAME}`) || new RegExp(`(^|[^\\w/-])${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(rootText);
  for (const top of subdirs(cwd)) {
    for (const rel of [top, ...subdirs(join(cwd, top)).map((s) => `${top}/${s}`)]) {
      const f = join(cwd, rel, README_NAME);
      if (!existsSync(f) || mentioned(rel)) continue;
      out.push(`- ${rel}/ — ${summaryOf(readFileSync(f, "utf8")) || "(see README.md)"}`);
    }
  }
  return out.slice(0, MAP_MAX_LINES);
}

/** The prompt section: capped root README plus the conditional map. null when there is no root README. */
export function buildReadmeSection(cwd: string): string | null {
  const f = join(cwd, README_NAME);
  if (!existsSync(f)) return null;
  let text: string;
  try {
    text = readFileSync(f, "utf8").trim();
  } catch {
    return null;
  }
  const c = capText(text, README_CAP_BYTES);
  const map = dirMap(cwd, text);
  return [
    `## Project README (${README_NAME})`,
    "Read a directory's README.md before reading its code; keep READMEs current when you change code.",
    "",
    c.text,
    ...(c.cut ? ["", `… (README.md cut at ${README_CAP_BYTES} bytes; read the file for the rest)`] : []),
    ...(map.length ? ["", "### READMEs not linked above", ...map] : []),
  ].join("\n");
}
