/**
 * Git for an effort: its own branch (`effort/<slug>`), one commit per verified work item, a clean-tree check before
 * each item. Code runs git; the agent never has to (so a commit cannot be falsely claimed). Active when the project dir
 * IS the repo root; a project with no repo gets one (`ensureRepo`); a project nested inside another repo is left alone
 * (no branches, no commits). Local only: no remotes, no forge.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

export type RepoState = "root" | "nested" | "none";

/** Is `cwd` a repo root, inside some other repo, or in no repo at all? */
export function repoState(cwd: string): RepoState {
  if (isRepoRoot(cwd)) return "root";
  return git(cwd, ["rev-parse", "--show-toplevel"]).ok ? "nested" : "none";
}

/** Never committed by the initial commit (written to a new .gitignore, or to .git/info/exclude when one exists). */
export const DEFAULT_IGNORES = ["node_modules/", ".env", "*.log", ".pi/", "tmp/"];

export interface Ensured {
  /** git integration can be used for this project */
  on: boolean;
  /** what happened, for the user ("" when nothing had to be done) */
  note: string;
}

/**
 * Make sure the project has its own repo. A repo root is used as is; a project inside another repo is left alone (on=false);
 * a project with no repo gets `git init`, a first commit of the existing files (minus DEFAULT_IGNORES), and a repo-local
 * identity when none is configured (commits need one). Every failure turns git integration off with the reason.
 */
export function ensureRepo(cwd: string): Ensured {
  const st = repoState(cwd);
  if (st === "root") return { on: true, note: "" };
  if (st === "nested") return { on: false, note: "git integration OFF: this folder is inside another git repo, which flow leaves alone (no branches, no commits, no diffs)" };
  const init = git(cwd, ["init", "-q"]);
  if (!init.ok) return { on: false, note: `git integration OFF: could not run git init (${init.out.slice(0, 160)})` };
  const lines = DEFAULT_IGNORES.join("\n") + "\n";
  if (existsSync(join(cwd, ".gitignore"))) {
    mkdirSync(join(cwd, ".git", "info"), { recursive: true });
    appendFileSync(join(cwd, ".git", "info", "exclude"), `\n# added by flow\n${lines}`);
  } else writeFileSync(join(cwd, ".gitignore"), lines);
  let identity = "";
  const has = (key: string) => {
    const r = git(cwd, ["config", key]);
    return r.ok && r.out !== "";
  };
  if (!has("user.name") || !has("user.email")) {
    git(cwd, ["config", "user.name", "pi-flow"]);
    git(cwd, ["config", "user.email", "pi-flow@localhost"]);
    identity = ", repo-local identity pi-flow";
  }
  const add = git(cwd, ["add", "-A", "--", ...NOT_FLOW_STATE]);
  if (!add.ok) return { on: false, note: `git integration OFF: git init worked but git add failed (${add.out.slice(0, 160)})` };
  const c = git(cwd, ["commit", "-q", "--allow-empty", "-m", "chore: initial commit (created by flow; node_modules, .env, *.log, .pi/, tmp/ left out)"]);
  if (!c.ok) return { on: false, note: `git integration OFF: git init worked but the first commit failed (${c.out.slice(0, 160)})` };
  return { on: true, note: `ran git init and committed the existing files${identity}` };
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
  if (!isRepoRoot(cwd)) return "(git is not active for this project: no diff to show. Review the files yourself.)";
  git(cwd, ["add", "-A", "--", ...NOT_FLOW_STATE]);
  const stat = git(cwd, ["diff", "--cached", "--stat"]).out || "(no changes)";
  const body = git(cwd, ["diff", "--cached"]).out;
  const text = `${stat}\n\n${body}`;
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (diff cut; see git diff --cached)` : text;
}

export const checkout = (cwd: string, branch: string): Ran => git(cwd, ["checkout", "-q", branch]);
export const mergeNoFf = (cwd: string, branch: string, message: string): Ran => git(cwd, ["merge", "--no-ff", "-m", message, branch]);
export const mergeAbort = (cwd: string): Ran => git(cwd, ["merge", "--abort"]);
