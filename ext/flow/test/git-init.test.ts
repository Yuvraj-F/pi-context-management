// Flow creates the repo it needs: git init + first commit in a project with none; a project nested in another repo is left alone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fakePi, put, tmpProject } from "../../memory/test/helpers.ts";
import flow from "../index.ts";
import { openEffort } from "../src/efforts.ts";
import { ensureRepo, repoState } from "../src/git.ts";
import { type LoopUi } from "../src/loop.ts";
import { newPlan, renderPlan } from "../src/plan.ts";
import { verifyItem } from "../src/loop.ts";
import { beginImplement, start } from "../src/engine.ts";
import { readState } from "../src/state.ts";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
/** A directory that is in no repo (the system temp dir), with no git identity anywhere unless a test sets one. */
function bare(files: Record<string, string> = {}): string {
  const cwd = mkdtempSync(join(tmpdir(), "flow-init-"));
  put(cwd, files);
  return cwd;
}
const noIdentity = () => {
  const saved = { g: process.env.GIT_CONFIG_GLOBAL, s: process.env.GIT_CONFIG_NOSYSTEM };
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  return () => {
    if (saved.g === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = saved.g;
    if (saved.s === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = saved.s;
  };
};
const ui = (): LoopUi => ({ confirm: async () => true, input: async () => undefined, notify: () => {} });

test("ensureRepo: no repo → git init + first commit of the existing files; secrets and junk left out; identity set when none", () => {
  const restore = noIdentity();
  try {
    const cwd = bare({ "a.txt": "a\n", ".env": "SECRET=1\n", "x.log": "log\n", "node_modules/m/i.js": "x\n", "src/b.ts": "b\n" });
    assert.equal(repoState(cwd), "none");
    const r = ensureRepo(cwd);
    assert.equal(r.on, true, r.note);
    assert.match(r.note, /git init.*pi-flow/);
    assert.equal(repoState(cwd), "root");
    const files = sh(cwd, "ls-files").split("\n").sort();
    assert.deepEqual(files, [".gitignore", "a.txt", "src/b.ts"]);
    assert.equal(sh(cwd, "status", "--porcelain"), "");
    assert.equal(sh(cwd, "config", "user.name"), "pi-flow");
    assert.equal(ensureRepo(cwd).note, ""); // a second call changes nothing
    assert.equal(sh(cwd, "rev-list", "--count", "HEAD"), "1");
  } finally {
    restore();
  }
});

test("ensureRepo: an existing .gitignore is kept; the built-in ignores go to .git/info/exclude; an empty project still gets a commit", () => {
  const restore = noIdentity();
  try {
    const cwd = bare({ ".gitignore": "dist/\n", ".env": "S=1\n", "a.txt": "a\n" });
    assert.equal(ensureRepo(cwd).on, true);
    assert.equal(readFileSync(join(cwd, ".gitignore"), "utf8"), "dist/\n");
    assert.deepEqual(sh(cwd, "ls-files").split("\n").sort(), [".gitignore", "a.txt"]);
    assert.equal(sh(cwd, "status", "--porcelain"), "");
    const empty = bare();
    assert.equal(ensureRepo(empty).on, true);
    assert.equal(sh(empty, "rev-list", "--count", "HEAD"), "1");
  } finally {
    restore();
  }
});

test("ensureRepo: a configured identity is not overridden; a repo root is used as is; a nested project is left alone", () => {
  const cwd = bare({ "a.txt": "a\n" });
  const had = (() => { try { return sh(cwd, "config", "user.name") !== ""; } catch { return false; } })();
  ensureRepo(cwd);
  if (had) assert.notEqual(sh(cwd, "config", "user.name"), "pi-flow");
  assert.equal(ensureRepo(cwd).note, "");
  const nested = tmpProject(); // inside this repo (ext/memory/test/.tmp)
  assert.equal(repoState(nested), "nested");
  const r = ensureRepo(nested);
  assert.equal(r.on, false);
  assert.match(r.note, /inside another git repo/);
  assert.equal(existsSync(join(nested, ".git")), false);
});

test("/flow plan in a project with no repo: runs git init, then works on effort/<slug>", async () => {
  const cwd = bare({ "a.txt": "a\n" });
  const h = fakePi();
  flow(h.pi);
  const notes: string[] = [];
  const ctx: any = { cwd, hasUI: true, ui: { notify: (t: string) => void notes.push(t), confirm: async () => true, input: async () => undefined, setStatus() {} }, sessionManager: { getEntries: () => [] }, isIdle: () => true };
  await h.fire("session_start", {}, ctx);
  await h.commands.get("flow").handler("plan Add a verbose flag to the CLI parser", ctx);
  assert.match(notes.at(-1)!, /ran git init.*branch effort\/add-a-verbose-flag/);
  assert.equal(readState(cwd).active!.git!.branch, "effort/add-a-verbose-flag-to-the-cli-parser");
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/add-a-verbose-flag-to-the-cli-parser");
});

test("/flow open on an effort from before the git integration: gets a repo and its branch", async () => {
  const cwd = bare();
  const p = newPlan("T");
  p.items = [{ id: "WI-1", title: "t", status: "todo", deps: [], spec: null, verify: "test -f a", body: "" }];
  put(cwd, { "work/n/README.md": "# n\n", "work/n/plan.md": renderPlan(p) });
  const r = await openEffort(cwd, "n", ui());
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /Git: ran git init/);
  assert.equal(readState(cwd).active!.git!.branch, "effort/n");
  assert.equal(sh(cwd, "branch", "--show-current"), "effort/n");
  assert.ok(sh(cwd, "ls-files").includes("work/n/plan.md"));
});

test("review without git: no git command runs (no 'unknown option cached'), and the enclosing repo's index is untouched", async () => {
  const cwd = tmpProject(); // nested in this repo: git stays off
  const p = newPlan("T");
  p.items = [{ id: "WI-1", title: "t", status: "active", deps: [], spec: null, verify: "review", body: "" }];
  put(cwd, { "work/e/README.md": "# e\n", "work/e/plan.md": renderPlan(p), "new.txt": "x\n" });
  const before = sh(cwd, "diff", "--cached", "--name-only");
  let shown = "";
  const a = { ...beginImplement(start("e", "work/e", null)), item: "WI-1", round: 1 };
  const s = await verifyItem(cwd, { ...a, phase: "verifying" }, { confirm: async (_t, body) => ((shown = body ?? ""), true), input: async () => undefined, notify: () => {} });
  assert.match(shown, /git is not active.*Review the files yourself/);
  assert.equal(s.end === null || s.end === "complete", true);
  assert.equal(sh(cwd, "diff", "--cached", "--name-only"), before);
});
