// Sandbox, README injection and lint, wiring. Run: node --test ext/workspace/test/
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fakePi, put, tmpProject } from "../../memory/test/helpers.ts";
import workspace from "../index.ts";
import { allowAdd, allowList, allowRemove, mode, setMode } from "../src/allowlist.ts";
import { buildReadmeSection, capText, dirMap, summaryOf } from "../src/readme.ts";
import { readmeFindings } from "../src/readmelint.ts";
import { blockMessage, sandboxBashCheck, sandboxPathCheck } from "../src/sandbox.ts";

const BLOCK = /Blocked: the workspace allowlist does not cover/;

test("sandbox: write/edit outside the allowlist blocked; project dir, ./tmp and reads fine", () => {
  const cwd = tmpProject();
  assert.deepEqual(sandboxPathCheck(cwd, "write", "/tmp/x.txt"), ["/tmp/x.txt"]);
  assert.deepEqual(sandboxPathCheck(cwd, "edit", "../other/file.md"), [resolve(cwd, "../other/file.md")]);
  assert.deepEqual(sandboxPathCheck(cwd, "write", "@/etc/hosts"), ["/etc/hosts"]);
  assert.deepEqual(sandboxPathCheck(cwd, "write", "tmp/scratch.txt"), []);
  assert.deepEqual(sandboxPathCheck(cwd, "write", join(cwd, "src/app.ts")), []);
  assert.deepEqual(sandboxPathCheck(cwd, "read", "/etc/hosts"), []);
});

test("sandbox: symlink inside the project pointing outside cannot be used to escape", () => {
  const cwd = tmpProject();
  const other = tmpProject();
  symlinkSync(other, join(cwd, "link"));
  assert.equal(sandboxPathCheck(cwd, "write", "link/x.txt").length, 1);
});

// after the head of the bash list: targets are returned as an array of violating paths

test("sandbox bash: redirects and mutators targeting outside are blocked", () => {
  const cwd = tmpProject();
  for (const c of [
    "echo hi > /tmp/out.txt",
    "echo hi >> ~/notes.md",
    "cat a | tee /tmp/b.log",
    "mkdir -p /tmp/work",
    "touch ../sibling.txt",
    "cp results.csv /tmp/results.csv",
    "mv draft.md ~/draft.md",
    "rm -rf /tmp/old",
    "sed -i s/a/b/ /etc/hosts",
    "dd if=a of=/tmp/img",
    "curl -o /tmp/f.zip http://example.com",
    "cd /tmp && touch x",
    "ls && echo x > $HOME/f",
    "echo x > $TMPDIR/f",
  ]) assert.ok(sandboxBashCheck(cwd, c).length >= 1, c);
});

test("sandbox bash: inside writes, reads, devnull and unknowns pass", () => {
  const cwd = tmpProject();
  for (const c of [
    "echo hi > tmp/out.txt",
    "mkdir -p tmp/work && cp /etc/hosts tmp/hosts",
    "cat /etc/hosts | grep x",
    "ls /tmp 2>&1",
    "command > /dev/null 2>&1",
    "sed -i s/a/b/ src/a.ts",
    "sed -i /foo/d src/a.ts",
    "grep -r x . > tmp/hits.txt",
    "git status",
    "echo $UNKNOWN > $SOMEWHERE/x",
    "rm -f tmp/x",
    "curl -o tmp/f.zip http://example.com",
    "cd src && touch a.ts",
  ]) assert.deepEqual(sandboxBashCheck(cwd, c), [], c);
});

test("sandbox bash: heredoc bodies are data (no false positives), but the command line itself is still checked", () => {
  const cwd = tmpProject();
  assert.deepEqual(sandboxBashCheck(cwd, "python3 - <<'EOF'\nprint(\"<slug>/overview.md) > /tmp/x\")\nopen(\"/etc/x\", \"w\")\nEOF"), []);
  assert.deepEqual(sandboxBashCheck(cwd, "cat > tmp/a.txt <<EOF\nsee <b>/c.md and > /tmp/y\nEOF"), []);
  assert.ok(sandboxBashCheck(cwd, "cat > /tmp/a.txt <<EOF\nhello\nEOF").length > 0);
  assert.ok(sandboxBashCheck(cwd, "cat <<EOF > /tmp/a.txt\nhello\nEOF").length > 0);
  assert.ok(sandboxBashCheck(cwd, "python3 - <<'EOF'\nx=1\nEOF\necho y > /tmp/z").length > 0); // after the terminator is checked again
});

test("sandbox bash: all violating paths are collected; allowlisted paths pass", () => {
  const cwd = tmpProject();
  const v = sandboxBashCheck(cwd, "echo a > /tmp/a && cp b /tmp/b && touch c");
  assert.deepEqual(v.sort(), ["/tmp/a", "/tmp/b"]); // touch c is inside the project
  assert.deepEqual(sandboxBashCheck(cwd, "echo a > /tmp/a"), ["/tmp/a"]); // re-check reports the same path once
  allowAdd(cwd, "/tmp/a");
  assert.deepEqual(sandboxBashCheck(cwd, "echo a > /tmp/a && cp b /tmp/b"), ["/tmp/b"]); // allowed path no longer reported
});

test("allowlist: modes, add/remove, symlink containment, status helpers", () => {
  const cwd = tmpProject();
  assert.equal(mode(cwd), "allowlist");
  assert.deepEqual(allowList(cwd).map((e) => e.raw), [resolve(cwd)]); // seeded with ["."] = project dir
  setMode(cwd, "lock");
  assert.equal(mode(cwd), "lock");
  setMode(cwd, "unlock");
  assert.equal(mode(cwd), "unlock");
  setMode(cwd, "allowlist");
  assert.equal(mode(cwd), "allowlist"); // markers removed again
  const link = join(cwd, "out");
  symlinkSync("/tmp", link);
  const e = allowAdd(cwd, "out/writes"); // symlink resolved to the real target
  assert.equal(e.raw, join(realpathSync("/tmp"), "writes")); // symlink resolved, leaf name kept
  assert.ok(allowRemove(cwd, "out/writes"));
  assert.ok(!allowRemove(cwd, "out/writes")); // already gone
});

test("README: summary, cap and conditional directory map", () => {
  assert.equal(summaryOf("# Tools\n\nbody"), "Tools");
  assert.equal(summaryOf("intro line\nmore"), "intro line");
  const big = Array.from({ length: 500 }, (_, i) => `line ${i} ${"x".repeat(30)}`).join("\n");
  const c = capText(big, 6000);
  assert.equal(c.cut, true);
  assert.ok(Buffer.byteLength(c.text) <= 6000);

  const cwd = tmpProject();
  put(cwd, {
    "README.md": "# proj\n\nSee [tools](tools/README.md) for helpers.\n",
    "tools/README.md": "# tools\nhelpers\n",
    "bench/README.md": "# benchmark framework\n",
    "bench/sub/README.md": "# sub\n",
    "tmp/README.md": "# should be skipped\n",
    "node_modules/x/README.md": "# skipped\n",
  });
  assert.deepEqual(dirMap(cwd, "see tools/ and more"), ["- bench/ — benchmark framework", "- bench/sub/ — sub"]);
  const s = buildReadmeSection(cwd)!;
  assert.match(s, /^## Project README \(README\.md\)/);
  assert.match(s, /### READMEs not linked above\n- bench\/ — benchmark framework/);
  assert.ok(!s.includes("tools/ —"));
  assert.equal(buildReadmeSection(tmpProject()), null);
});

test("README lint: missing README, stale README, README touched = fine, skipped dirs ignored", () => {
  const cwd = tmpProject();
  put(cwd, { "tools/README.md": "# t\n", "tools/a.py": "", "newdir/b.py": "" });
  const msgs = (touched: string[]) => readmeFindings(cwd, new Set(touched.map((t) => join(cwd, t)))).map((f) => `${f.code}:${f.unit}`);
  assert.deepEqual(msgs(["tools/a.py"]), ["readme-stale:tools"]);
  assert.deepEqual(msgs(["tools/a.py", "tools/README.md"]), []);
  assert.deepEqual(msgs(["newdir/b.py"]), ["no-readme:newdir"]);
  assert.deepEqual(msgs(["tmp/x.txt", "results/r.csv", "node_modules/m/i.js", ".pi/x"]), []);
  assert.deepEqual(msgs(["main.py"]), ["no-readme:"]); // root file, no root README
  put(cwd, { "README.md": "# root\n" });
  assert.deepEqual(msgs(["main.py"]), []); // root README exists; root staleness is not checked
  put(cwd, { "README.md": "# root\n" + "x".repeat(7000) });
  assert.ok(msgs([]).includes("readme-big:"));
});

const settle = (h: ReturnType<typeof fakePi>, ctx: any) => h.fire("agent_before_settle", { entries: [{ type: "custom", customType: "x" }], outcome: "completed" }, ctx);

test("wiring: injects README section, blocks outside writes, notes README at the final answer once per cap", async () => {
  const cwd = tmpProject();
  put(cwd, { "README.md": "# proj\n", "tools/a.py": "", "tools/README.md": "# t\n" });
  utimesSync(join(cwd, "tools/README.md"), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000)); // README is old
  const h = fakePi();
  workspace(h.pi);
  const ctx = { cwd, ui: { notify() {}, confirm: async () => false } }; // the user answers No
  await h.fire("session_start", {}, ctx);

  const sections: Record<string, string | undefined> = {};
  await h.fire("before_agent_start", { systemPromptOptions: { sections }, messageType: "user", prompt: "x" }, ctx);
  assert.match(sections.workspace ?? "", /# proj/);

  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx))?.block, true);
  assert.equal((await h.fire("tool_call", { toolName: "bash", input: { command: "echo a > /tmp/x" } }, ctx))?.block, true);
  // the user answers Yes: the path is allowlisted and the call goes through (also on a later call)
  const yesCtx = { cwd, ui: { notify() {}, confirm: async () => true } };
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/y" } }, yesCtx), undefined);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/y" } }, ctx), undefined); // no dialog needed anymore
  // several violating paths in one call: each is asked; denying one blocks with only the denied paths
  let asked = 0;
  const pickCtx = { cwd, ui: { notify() {}, confirm: async () => (asked++, asked === 2) } }; // deny p1, allow p2, deny p3
  const multi = await h.fire("tool_call", { toolName: "bash", input: { command: "echo a > /tmp/p1 && echo b > /tmp/p2 && echo c > /tmp/p3" } }, pickCtx);
  assert.equal(asked, 3);
  assert.match(multi?.block ? multi.reason : "", /\/tmp\/p1/);
  assert.match(multi?.block ? multi.reason : "", /\/tmp\/p3/); // p3 denied too
  assert.doesNotMatch(multi?.block ? multi.reason : "", /\/tmp\/p2/); // p2 was allowed via the dialog
  // no UI to ask (print mode): blocked outright
  assert.equal((await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, { cwd, hasUI: false }))?.block, true);
  assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "tools/a.py" } }, ctx), undefined);
  process.env.WORKSPACE_UNLOCK = "1";
  try {
    assert.equal(await h.fire("tool_call", { toolName: "write", input: { path: "/tmp/x" } }, ctx), undefined);
  } finally {
    delete process.env.WORKSPACE_UNLOCK;
  }

  const final = { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] };
  const mid = { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall" }] };
  await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
  await h.fire("turn_end", { message: mid }, ctx);
  await h.fire("turn_end", { message: final }, ctx);
  assert.equal(h.sent.length, 0); // nothing sent as a separate message: the note rides on the run's settle
  const r = await settle(h, ctx);
  assert.equal(r.continue, true);
  assert.equal(r.entries[0].type, "custom", "earlier proposals are kept");
  assert.equal(r.entries[1].customType, "workspace-readme");
  assert.match(r.entries[1].content, /README\.md has not been modified since/);
  assert.match(r.entries[1].content, /still in your context/);

  let askedAgain = 1;
  for (let i = 0; i < 3; i++) {
    await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: "x" }, ctx);
    await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
    if ((await settle(h, ctx)) !== undefined) askedAgain++;
  }
  assert.equal(askedAgain, 2); // capped at 2 per finding per session
  mkdirSync(join(cwd, "unused"), { recursive: true });
});

test("README note: a README edited through bash counts as updated; a note does not re-flag the earlier run's files", async () => {
  const cwd = tmpProject();
  put(cwd, { "README.md": "# proj\n", "tools/a.py": "", "tools/README.md": "# t\n" });
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(cwd, "tools/README.md"), old, old);
  const h = fakePi();
  workspace(h.pi);
  const ctx = { cwd, ui: { notify() {} } };
  await h.fire("session_start", {}, ctx);

  // README rewritten through bash after the tracked edit: no note
  await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
  writeFileSync(join(cwd, "tools/README.md"), "# t\nnew\n");
  assert.equal(await settle(h, ctx), undefined);

  // README untouched: one note. The continuation changes nothing, so its settle asks nothing more.
  utimesSync(join(cwd, "tools/README.md"), old, old);
  await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
  assert.equal((await settle(h, ctx)).continue, true);
  assert.equal(await settle(h, ctx), undefined);
});

test("README note: not asked when the run did not complete", async () => {
  const cwd = tmpProject();
  put(cwd, { "README.md": "# proj\n", "tools/a.py": "", "tools/README.md": "# t\n" });
  utimesSync(join(cwd, "tools/README.md"), new Date(Date.now() - 3600_000), new Date(Date.now() - 3600_000));
  const h = fakePi();
  workspace(h.pi);
  const ctx = { cwd, ui: { notify() {} } };
  await h.fire("session_start", {}, ctx);
  await h.fire("tool_result", { toolName: "write", isError: false, input: { path: "tools/a.py" } }, ctx);
  assert.equal(await h.fire("agent_before_settle", { entries: [], outcome: "error" }, ctx), undefined);
});
