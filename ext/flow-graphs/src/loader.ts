/** Loader: parse + validate + hash-check the editable layer (.pi/graph/nodes/). Runs on every load, not only on edit. */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runGraphValidators } from "./validators.ts";
import { scanNodeFile } from "./scan.ts";
import type { GraphFile, Issue } from "./types.ts";

export const graphDir = (project: string) => join(project, ".pi/graph/nodes");
export const recordsDir = (project: string) => join(project, ".pi/graph/records");
export const hashFile = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");

export interface Hashes {
  /** "graph.json" → sha256, node files likewise; recorded when the user approves */
  files: Record<string, string>;
}

export const hashesPath = (dir: string) => join(recordsDir_of(dir), "approved-hashes.json");
// recordsDir() takes the project root; the loader works from the graph dir, so derive it
const recordsDir_of = (graphDirPath: string) => join(graphDirPath, "..", "records");

export type LoadResult =
  | { ok: false; error: string }
  | { ok: true; graph: GraphFile; issues: Issue[]; hashState: "approved" | "unapproved" | "none" };

/** Parse graph.json + run all graph validators (structure) and the node import scan. */
export function loadGraph(dir: string): LoadResult {
  const file = join(dir, "graph.json");
  if (!existsSync(file)) return { ok: false, error: `no graph at ${file} (/graph init or copy the seed graph)` };
  let graph: GraphFile;
  try {
    graph = JSON.parse(readFileSync(file, "utf8")) as GraphFile;
  } catch (e) {
    return { ok: false, error: `graph.json is not valid JSON (${(e as Error).message})` };
  }
  const issues = runGraphValidators(graph, { dir });
  for (const n of graph.nodes) {
    if (n.type === "code") {
      if (!n.file) issues.push({ validator: "node-file", severity: "error", message: `code node ${n.name} has no file` });
      else for (const i of scanNodeFile(join(dir, n.file))) issues.push({ validator: "import-scan", severity: "error", message: `${n.file}: ${i}` });
    }
  }
  const errs = issues.filter((i) => i.severity === "error");
  if (errs.length) return { ok: false, error: `graph invalid: ${errs.map((i) => i.message).join("; ")}` };
  return { ok: true, graph, issues, hashState: hashState(dir) };
}

/** Compare current file hashes against the approval record. Approved iff the current file set and hashes
 * are exactly the recorded ones — approve() records every file in the layer, referenced or not. */
export function hashState(dir: string): "approved" | "unapproved" | "none" {
  const hp = hashesPath(dir);
  if (!existsSync(hp)) return "none";
  let recorded: Hashes;
  try {
    recorded = JSON.parse(readFileSync(hp, "utf8")) as Hashes;
  } catch {
    return "unapproved";
  }
  const current = walkFiles(dir);
  if (current.length !== Object.keys(recorded.files ?? {}).length) return "unapproved";
  for (const rel of current) {
    const p = join(dir, rel);
    if (!existsSync(p) || recorded.files[rel] !== hashFile(p)) return "unapproved";
  }
  return "approved";
}

export function walkFiles(dir: string, base = ""): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walkFiles(join(dir, e.name), rel));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** The approved content hash for one file of the editable layer, or null if it was never approved. */
export function approvedHash(dir: string, rel: string): string | null {
  try {
    const rec = JSON.parse(readFileSync(hashesPath(dir), "utf8")) as Hashes;
    return rec.files?.[rel] ?? null;
  } catch {
    return null;
  }
}

export type CodeNodeImport = { ok: true; mod: { run?: (...a: unknown[]) => unknown }; hash: string } | { ok: false; error: string };
export type ApprovedNode = { ok: true; src: string; hash: string } | { ok: false; error: string };

/**
 * Read a code node's file once and check it against the approval record. Returns the bytes + hash;
 * callers either import them (`importApprovedNode`) or run them in a Worker (`runCodeNode`).
 */
export function readApprovedNode(dir: string, rel: string): ApprovedNode {
  if (!/\.(m?js)$/.test(rel)) return { ok: false, error: `code node file ${rel} must be .js or .mjs` };
  let buf: Buffer;
  try {
    buf = readFileSync(join(dir, rel));
  } catch (e) {
    return { ok: false, error: `cannot read ${rel} (${(e as Error).message})` };
  }
  const hash = createHash("sha256").update(buf).digest("hex");
  const want = approvedHash(dir, rel);
  if (want === null) return { ok: false, error: `${rel} has no approval record` };
  if (want !== hash) return { ok: false, error: `${rel} changed since approval (hash mismatch) — refusing to run it` };
  return { ok: true, src: buf.toString("utf8"), hash };
}

/**
 * Import a code node's module, guaranteeing that the bytes executed are the bytes that were approved.
 *
 * The file is read ONCE; those bytes are hashed, compared with the approval record, and then imported
 * from a data: URL built from the same buffer. There is no second read, so nothing can change the file
 * between the check and the import (the old path checked hashes at drive() start, then re-read the file
 * at import time — with approval/user dialogs, possibly minutes later).
 *
 * Side effect, intended: a module imported from a data: URL cannot resolve relative specifiers
 * ("./helper.js"), so a node cannot pull in unhashed sibling files. Node builtins still resolve, which is
 * what the import scan (scan.ts) is for. Plain JavaScript only (.js/.mjs): type stripping does not apply
 * to data: URLs.
 */
export async function importApprovedNode(dir: string, rel: string): Promise<CodeNodeImport> {
  const ap = readApprovedNode(dir, rel);
  if (!ap.ok) return ap;
  const { src: raw, hash } = ap;
  try {
    // The hash in a comment makes the URL unique per content, so an approved edit is never served from the import cache.
    const src = `${raw}\n//# flow-graphs-node=${rel}@${hash}\n`;
    const mod = await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
    return { ok: true, mod, hash };
  } catch (e) {
    const msg = (e as Error).message.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g, rel);
    return { ok: false, error: `import of ${rel} failed (${msg})` };
  }
}
