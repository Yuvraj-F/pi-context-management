/** Shared content hashing (one implementation; memory's store snapshots and file-tied bindings both key on it). */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** sha256 of a file's bytes; undefined when the path is missing or not a regular file. */
export function hashFileAt(path: string): string | undefined {
  try {
    if (!statSync(path).isFile()) return undefined;
    return `sha256:${sha256(readFileSync(path))}`;
  } catch {
    return undefined;
  }
}
