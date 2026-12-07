/**
 * Allowlist state for the sandbox: `.pi/workspace/` in the project holds two mutually exclusive
 * marker files (`lock`, `unlock`) and the allowlist (`allowlist.json`, gitignored).
 * Mode precedence: `unlock` file → nothing blocked; `lock` file → default allowlist (project only);
 * neither → `allowlist.json` (seeded with `["."]` = the project dir).
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export const WS_DIR = ".pi/workspace";
const LOCK = "lock";
const UNLOCK = "unlock";
const ALLOWLIST = "allowlist.json";

export type Mode = "allowlist" | "lock" | "unlock";

const ALWAYS_OK = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "/dev/zero"]);

/** realpath that tolerates a missing leaf (resolves the nearest existing ancestor). */
export function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) return p;
    return join(real(parent), p.slice(parent.length + 1));
  }
}

const wsPath = (cwd: string, name: string) => join(cwd, WS_DIR, name);

/** Current sandbox mode from the marker files (file state survives resume — no session storage). */
export function mode(cwd: string): Mode {
  if (existsSync(wsPath(cwd, UNLOCK))) return "unlock";
  if (existsSync(wsPath(cwd, LOCK))) return "lock";
  return "allowlist";
}

/** Switch mode: `allowlist` removes both markers; `lock`/`unlock` create exactly one. */
export function setMode(cwd: string, m: Mode): void {
  const dir = join(cwd, WS_DIR);
  mkdirSync(dir, { recursive: true });
  rmSync(wsPath(cwd, LOCK), { force: true });
  rmSync(wsPath(cwd, UNLOCK), { force: true });
  if (m === "lock") writeFileSync(wsPath(cwd, LOCK), "");
  if (m === "unlock") writeFileSync(wsPath(cwd, UNLOCK), "");
}

export interface AllowEntry {
  raw: string; // stored form (absolute realpath)
  display: string; // ~ shorthand for entries under $HOME
}

function readAllow(cwd: string): string[] {
  const p = wsPath(cwd, ALLOWLIST);
  if (!existsSync(p)) {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ allow: ["."] }, null, 2) + "\n");
    return ["."];
  }
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return Array.isArray(parsed.allow) ? parsed.allow.filter((e: unknown) => typeof e === "string") : ["."];
  } catch {
    return ["."];
  }
}

function writeAllow(cwd: string, entries: string[]): void {
  const p = wsPath(cwd, ALLOWLIST);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ allow: entries }, null, 2) + "\n");
}

const display = (abs: string) => abs.replace(new RegExp("^" + homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "~");

/** The allowlist entries, realpath-resolved (a dir entry covers everything under it). */
export function allowList(cwd: string): AllowEntry[] {
  return readAllow(cwd).map((raw) => {
    const abs = real(resolve(cwd, raw));
    return { raw: abs, display: display(abs) };
  });
}

/** Roots that may be written: the entries in allowlist mode, the project only in lock mode. */
export function allowRoots(cwd: string): string[] {
  return mode(cwd) === "lock" ? [real(resolve(cwd))] : allowList(cwd).map((e) => e.raw);
}

/** True when `abs` is inside an allowed root (symlink-aware) or an always-OK device path. */
export function isAllowed(cwd: string, abs: string): boolean {
  if (ALWAYS_OK.has(abs)) return true;
  const target = real(abs);
  return allowRoots(cwd).some((root) => {
    const rel = relative(root, target);
    return !(rel.startsWith("..") || isAbsolute(rel));
  });
}

/** Add a path (absolute or project-relative, `~` ok) to the allowlist. Idempotent. */
export function allowAdd(cwd: string, rawPath: string): AllowEntry {
  const abs = real(resolve(cwd, rawPath.replace(/^~/, homedir())));
  const entries = readAllow(cwd).map((raw) => real(resolve(cwd, raw)));
  if (!entries.includes(abs)) entries.push(abs);
  writeAllow(cwd, entries);
  return { raw: abs, display: display(abs) };
}

/** Remove a matching entry from the allowlist; true when something was removed. */
export function allowRemove(cwd: string, rawPath: string): boolean {
  const abs = real(resolve(cwd, rawPath.replace(/^~/, homedir())));
  const entries = readAllow(cwd).map((raw) => real(resolve(cwd, raw)));
  const kept = entries.filter((e) => e !== abs);
  if (kept.length === entries.length) return false;
  writeAllow(cwd, kept);
  return true;
}
