/**
 * Git for an effort: its own branch (`effort/<slug>`), one commit per verified work item, a clean-tree check before
 * each item. Code runs git; the agent never has to (so a commit cannot be falsely claimed). Only active when the
 * project dir IS the repo root (a project nested inside another repo is left alone). Local only: no remotes, no forge.
 */
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

export interface Ran {
  ok: boolean;
  out: string;
}

export function git(cwd: string, args: string[]): Ran {
  try {
    return { ok: true, out: execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20 * 1024 * 1024 }).trim() };
  } catch (e: any) {
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || String(e.message ?? e) };
  }
}

/** True when `cwd` is the top level of a git work tree. */
export function isRepoRoot(cwd: string): boolean {
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!r.ok) return false;
  try {
    return realpathSync(r.out) === realpathSync(cwd);
  } catch {
    return false;
  }
}

/** Current branch, or null on a detached HEAD / no commits yet. */
export function currentBranch(cwd: string): string | null {
  const r = git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return r.ok && r.out ? r.out : null;
}

const NOT_FLOW_STATE = [".", ":(exclude).pi"];

/** Changed or untracked files (flow state under .pi/ is ignored). */
export function dirtyFiles(cwd: string): string[] {
  const r = git(cwd, ["status", "--porcelain", "--", ...NOT_FLOW_STATE]);
  return r.ok && r.out ? r.out.split("\n") : [];
}

export const branchFor = (slug: string) => `effort/${slug}`;

export function branchExists(cwd: string, name: string): boolean {
  return git(cwd, ["rev-parse", "--verify", "-q", `refs/heads/${name}`]).ok;
}

export function createBranch(cwd: string, name: string): Ran {
  return git(cwd, ["checkout", "-q", "-b", name]);
}

/** Stage everything (except .pi/) and commit. "Nothing to commit" counts as ok. */
export function commitAll(cwd: string, message: string): Ran {
  const add = git(cwd, ["add", "-A", "--", ...NOT_FLOW_STATE]);
  if (!add.ok) return add;
  if (git(cwd, ["diff", "--cached", "--quiet"]).ok) return { ok: true, out: "nothing to commit" };
  return git(cwd, ["commit", "-q", "-m", message]);
}

/** Stat + diff of everything the current item changed (staged first so new files show), clipped. */
export function pendingDiff(cwd: string, maxChars = 3500): string {
  git(cwd, ["add", "-A", "--", ...NOT_FLOW_STATE]);
  const stat = git(cwd, ["diff", "--cached", "--stat"]).out || "(no changes)";
  const body = git(cwd, ["diff", "--cached"]).out;
  const text = `${stat}\n\n${body}`;
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (diff cut; see git diff --cached)` : text;
}

export const checkout = (cwd: string, branch: string): Ran => git(cwd, ["checkout", "-q", branch]);
export const mergeNoFf = (cwd: string, branch: string, message: string): Ran => git(cwd, ["merge", "--no-ff", "-m", message, branch]);
export const mergeAbort = (cwd: string): Ran => git(cwd, ["merge", "--abort"]);
