/** Shared JSON-lines I/O (moved verbatim from flow-graphs, now used by all extensions). One
 * implementation instead of several that grow apart: append-only writes, and reads that tolerate a
 * torn last line (a crash mid-write must not hide everything written before it). No pi imports. */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export function appendJsonl(path: string, r: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(r)}\n`);
}

/** Parse a .jsonl file, skipping lines that fail to parse (torn tail after a crash). Unreadable files (missing, wrong type) yield []. */
export function readJsonl<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  try {
    return readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}
