// File-tied memory: sidecar bindings, entry markers, path collection. Run: node --test ext/memory/test/
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  allocId,
  collectPaths,
  ENTRY_BULLET_RE,
  formatMarker,
  hashFileAt,
  loadBindings,
  lookupPath,
  normalizePath,
  parseMarker,
  saveBindings,
} from "../src/bindings.ts";
import { addEntry } from "../src/ops.ts";
import { storeRootOf } from "../src/store.ts";
import { ensureStore } from "../src/init.ts";
import { put, tmpProject } from "./helpers.ts";

const T = "2026-12-11";

test("marker: round-trips through formatMarker/parseMarker", () => {
  const line = `- [user] ${T}: keep the sandbox quote-aware ${formatMarker("P-14", { binds: ["ext/a.ts", "/opt/x"], retryWhen: "after the parser tests exist", predict: "no more false / allowlists", verified: T })}`;
  assert.match(line, ENTRY_BULLET_RE);
  const m = parseMarker(line)!;
  assert.equal(m.id, "P-14");
  assert.deepEqual(m.binds, ["ext/a.ts", "/opt/x"]);
  assert.equal(m.retryWhen, "after the parser tests exist");
  assert.equal(m.predict, "no more false / allowlists");
  assert.equal(m.verified, T);
  // text with parens and pipes survives parsing
  const tricky = `- [inferred] ${T}: call f(a | b) then (P-2 | bind: x.ts)`;
  assert.equal(parseMarker(tricky)!.id, "P-2");
  assert.equal(parseMarker("no marker here (P-3)"), null); // not an entry bullet
  assert.equal(parseMarker(`- [user] ${T}: plain text`), null);
});

test("normalizePath: relative vs absolute, symlink resolution, type detection", () => {
  const cwd = tmpProject();
  try {
    put(cwd, { "a/b.ts": "content\n" });
    mkdirSync(join(cwd, "d"));
    const real = normalizePath(cwd, "a/b.ts")!;
    assert.equal(real.type, "file");
    assert.ok(real.path.endsWith("a/b.ts"));
    assert.equal(normalizePath(cwd, "./a/../d/")!.type, "dir");
    assert.equal(normalizePath(cwd, "missing-dir/")!.type, "dir");
    assert.equal(normalizePath(cwd, "missing.ts")!.type, "file");
    assert.equal(normalizePath(cwd, "  "), null);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("allocId: per-kind monotonic counters, never reused across reloads", () => {
  const root = storeRootOf(tmpProject());
  try {
    const d = loadBindings(root);
    assert.equal(allocId(d, "pitfall"), "P-1");
    assert.equal(allocId(d, "pitfall"), "P-2");
    assert.equal(allocId(d, "decision"), "D-1");
    saveBindings(root, d);
    const again = loadBindings(root);
    assert.equal(allocId(again, "pitfall"), "P-3");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("lookupPath: exact file match, directory match, staleness label, expiry", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    put(cwd, { "src/a.ts": "v1\n", "src/deep/b.ts": "x\n" });
    const data = { version: 1 as const, nextId: {}, notes: {
      "P-1": { file: "pitfalls.md", kind: "pitfall", origin: "user" as const, created: T, verified: T, retryWhen: null, ttl: null,
        bindings: [{ path: join(cwd, "src/a.ts"), type: "file" as const, hash: hashFileAt(join(cwd, "src/a.ts")) }],
        hits: { injected: 0, confirmed: 0, lastHit: null } },
      "D-1": { file: "decisions.md", kind: "decision", origin: "user" as const, created: T, verified: T, retryWhen: null, ttl: null,
        bindings: [{ path: join(cwd, "src"), type: "dir" as const }],
        hits: { injected: 0, confirmed: 0, lastHit: null } },
      "F-9": { file: "findings.md", kind: "finding", origin: "inferred" as const, created: "2026-01-01", verified: "2026-01-01", retryWhen: null, ttl: "2026-01-02",
        bindings: [{ path: join(cwd, "src/a.ts"), type: "file" as const }],
        hits: { injected: 0, confirmed: 0, lastHit: null } },
    } };
    saveBindings(root, data);
    const loaded = loadBindings(root);
    // exact match, fresh → not stale
    let hits = lookupPath(loaded, cwd, join(cwd, "src/a.ts"));
    assert.deepEqual(hits.map((h) => h.id), ["P-1", "D-1"]); // exact file + parent dir both fire
    assert.equal(hits[0].stale, false);
    // dir match for a path under src (file binding wins when both match: P-1 listed once, D-1 too)
    hits = lookupPath(loaded, cwd, join(cwd, "src", "deep", "b.ts"));
    assert.deepEqual(hits.map((h) => h.id), ["D-1"]);
    // changed file content → stale label, still fires
    writeFileSync(join(cwd, "src/a.ts"), "v2\n");
    hits = lookupPath(loaded, cwd, join(cwd, "src/a.ts"));
    assert.equal(hits[0].stale, true);
    // outside all bindings → nothing
    assert.deepEqual(lookupPath(loaded, cwd, join(cwd, "other.ts")), []);
    // expired note never fires
    assert.equal(lookupPath(loaded, cwd, join(cwd, "src/a.ts")).some((h) => h.id === "F-9"), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("addEntry with paths: marker in prose, sidecar note with hashes, ID counters bump", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    ensureStore(root);
    put(cwd, { "src/a.ts": "content\n" });
    const r = addEntry(root, {
      kind: "pitfall", title: "quote-blind scanner",
      text: "Symptom: false allowlist. Cause: `>` parsed anywhere. Fix: respect quotes.",
      provenance: "user", paths: ["src/a.ts", "src"], retryWhen: "after a parser rewrite", predict: "no more / allowlist prompts",
    }, T, cwd);
    assert.equal(r.ok, true, r.message);
    const pit = readFileSync(join(root, "pitfalls.md"), "utf8");
    const line = pit.split("\n").find((l) => l.includes("false allowlist"))!;
    const m = parseMarker(line)!;
    assert.match(m.id, /^P-\d+$/);
    assert.equal(m.retryWhen, "after a parser rewrite");
    assert.equal(m.predict, "no more / allowlist prompts");
    const data = loadBindings(root);
    const note = data.notes[m.id];
    assert.equal(note.kind, "pitfall");
    assert.equal(note.bindings.length, 2);
    assert.equal(note.bindings[0].type, "file");
    assert.equal(note.bindings[0].hash, hashFileAt(join(cwd, "src/a.ts")));
    assert.equal(note.bindings[1].type, "dir");
    assert.equal(data.nextId.P, Number(m.id.slice(2)));
    // second note continues the counter
    const r2 = addEntry(root, { kind: "pitfall", title: "another", text: "x", provenance: "inferred", paths: ["src/a.ts"] }, T, cwd);
    assert.equal(r2.ok, true);
    assert.match(readFileSync(join(root, "pitfalls.md"), "utf8"), /\(P-\d+ \| bind: src\/a\.ts[ |)]/);
    assert.equal(loadBindings(root).nextId.P, Number(m.id.slice(2)) + 1);
    // unresolvable paths are rejected, nothing burned into the store
    const bad = addEntry(root, { kind: "finding", title: "nope", text: "x", provenance: "user", paths: ["   "] }, T, cwd);
    assert.equal(bad.ok, false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("addEntry without paths: no marker, no sidecar changes (backward compatible)", () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    ensureStore(root);
    const r = addEntry(root, { kind: "decision", title: "plain", text: "ok", provenance: "user" }, T);
    assert.equal(r.ok, true);
    assert.equal(parseMarker(readFileSync(join(root, "decisions.md"), "utf8").split("\n").find((l) => l.includes("plain"))!), null);
    assert.equal(existsSync(join(root, "bindings.json")), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("collectPaths: declared params, bash path-shaped strings, plain string args", () => {
  const cwd = tmpProject();
  try {
    put(cwd, { "src/a.ts": "x\n" });
    const got = collectPaths("read", { path: "src/a.ts" }, cwd);
    assert.equal(got.length, 1);
    const fromBash = collectPaths("bash", { command: "cat src/a.ts && ls /definitely/not/here" }, cwd);
    assert.ok(fromBash.some((p) => p.endsWith("src/a.ts")));
    // /dev/null-ish noise costs a lookup but yields nothing bound; here no bindings exist at all so the
    // collector returns existing paths only
    const fromArg = collectPaths("edit", { file_path: "./src/a.ts" }, cwd);
    assert.equal(fromArg.length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---- injection wiring (fake pi) ----
import { fakePi } from "./helpers.ts";
import memory from "../index.ts";

test("injection wiring: block-on-edit re-sends through, read injects once per prompt, log lines written", async () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    ensureStore(root);
    put(cwd, { "src/a.ts": "v1\n" });
    const added = addEntry(root, {
      kind: "pitfall", title: "trap in a.ts", text: "Symptom: boom. Cause: X. Fix: Y.",
      provenance: "user", paths: ["src/a.ts"],
    }, T, cwd);
    assert.equal(added.ok, true, added.message);

    const h = fakePi();
    memory(h.pi);
    const ctx = { cwd, ui: { notify() {} } };
    await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: "go" }, ctx);

    // Edit is blocked once with the packet, and carries the note prose.
    const blocked = await h.fire("tool_call", { toolName: "edit", input: { path: join(cwd, "src/a.ts") } }, ctx);
    assert.equal(blocked?.block, true);
    assert.match(blocked.reason, /NOT executed/);
    assert.match(blocked.reason, /P-1/);
    assert.match(blocked.reason, /Symptom: boom/);
    assert.match(blocked.reason, /learned notes, may be outdated/);

    // The re-send passes (loop guard).
    assert.equal(await h.fire("tool_call", { toolName: "edit", input: { path: join(cwd, "src/a.ts") } }, ctx), undefined);

    // A read injects a message once; the second read of the same file stays quiet.
    await h.fire("tool_call", { toolName: "read", input: { path: join(cwd, "src/a.ts") } }, ctx);
    const sent = h.sent.filter((m: any) => m.customType === "memory-bind");
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /P-1/);
    await h.fire("tool_call", { toolName: "read", input: { path: join(cwd, "src/a.ts") } }, ctx);
    assert.equal(h.sent.filter((m: any) => m.customType === "memory-bind").length, 1);

    // Unbound paths fire nothing.
    assert.equal(await h.fire("tool_call", { toolName: "edit", input: { path: join(cwd, "other.ts") } }, ctx), undefined);

    // Log lines exist for the block and the inject.
    const log = readFileSync(join(root, "injection-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(log.map((l: any) => l.mode), ["block", "inject"]);
    assert.equal(log[0].note, "P-1");
    // Sidecar hit counters bumped.
    assert.equal(loadBindings(root).notes["P-1"].hits.injected, 2);

    // New user prompt resets the once-per-prompt dedup.
    await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: "next" }, ctx);
    await h.fire("tool_call", { toolName: "read", input: { path: join(cwd, "src/a.ts") } }, ctx);
    assert.equal(h.sent.filter((m: any) => m.customType === "memory-bind").length, 2);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

// ---- replay test (memory-schema.md §7): tricky path shapes must reach the right notes ----
test("replay: normalization variants fire the right notes and nothing else", async () => {
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    ensureStore(root);
    put(cwd, { "src/a.ts": "v1\n", "src/deep/b.ts": "x\n", "tests/t.ts": "y\n" });
    mkdirSync(join(cwd, "lnk"));
    try { rmSync(join(cwd, "lnk/src"), { recursive: true, force: true }); } catch { /* fresh */ }
    writeFileSync(join(cwd, "lnk/src"), ""); // placeholder replaced by symlink below
    rmSync(join(cwd, "lnk/src"));
    try { (await import("node:fs")).symlinkSync(join(cwd, "src"), join(cwd, "lnk/src")); } catch { /* fs may not allow */ }
    for (const [kind, title, paths] of [
      ["pitfall", "note a", ["src/a.ts"]],
      ["decision", "note src dir", ["src"]],
      ["finding", "note tests", ["tests/t.ts"]],
    ] as Array<[any, string, string[]]>) {
      const r = addEntry(root, { kind, title, text: "probe", provenance: "user", paths }, T, cwd);
      assert.equal(r.ok, true, r.message);
    }
    const h = fakePi();
    memory(h.pi);
    const ctx = { cwd, ui: { notify() {} } };
    await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: "go" }, ctx);

    let n = 0;
    const notesTouched = async (tool: string, input: any) => {
      n += 1;
      await h.fire("before_agent_start", { systemPromptOptions: { sections: {} }, messageType: "user", prompt: `case ${n}` }, ctx); // fresh dedup per case
      const before = h.sent.length;
      const blocked = await h.fire("tool_call", { toolName: tool, input }, ctx);
      const text = blocked?.reason ?? h.sent.slice(before).filter((m: any) => m.customType === "memory-bind").at(-1)?.content ?? "";
      return [...text.matchAll(/\[([PDFK]-\d+) ·/g)].map((m) => m[1]);
    };
    // relative with ./ and .. resolves to the same file
    assert.deepEqual(await notesTouched("read", { path: "./src/../src/a.ts" }), ["P-1", "D-1"]);
    // absolute path, same file
    assert.deepEqual(await notesTouched("read", { path: join(cwd, "src/a.ts") }).then((x: any) => x), ["P-1", "D-1"].length ? ["P-1", "D-1"] : []);
    // bash relative token reaches the note (non-blocking message)
    assert.deepEqual(await notesTouched("bash", { command: "wc -l src/a.ts" }), ["P-1", "D-1"]);
    // deep file only fires the dir note
    assert.deepEqual(await notesTouched("read", { path: "src/deep/b.ts" }), ["D-1"]);
    // tests file fires its own note only
    assert.deepEqual(await notesTouched("edit", { path: "tests/t.ts" }), ["F-1"]);
    // symlinked path lands on the real file's notes (when symlinks are supported)
    const note = await notesTouched("read", { path: "lnk/src/a.ts" });
    if ((await import("node:fs")).existsSync(join(cwd, "lnk/src/a.ts"))) assert.deepEqual(note, ["P-1", "D-1"]);
    // unrelated path: nothing
    assert.deepEqual(await notesTouched("read", { path: "README.md" }), []);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("execute path: memory_add tool with paths writes marker + sidecar (regression: run() dropped cwd)", async () => {
  const { createTools } = await import("../src/tools.ts");
  const cwd = tmpProject();
  const root = storeRootOf(cwd);
  try {
    ensureStore(root);
    put(cwd, { "src/a.ts": "v\n" });
    const add = createTools().find((x) => x.name === "memory_add");
    const r = await add.execute("x1", { kind: "pitfall", title: "via tool", text: "Symptom: s. Cause: c. Fix: f.", provenance: "user", paths: ["src/a.ts"] }, undefined, undefined, { cwd });
    assert.match(r.content[0].text, /saved/);
    assert.match(readFileSync(join(root, "pitfalls.md"), "utf8"), /\(P-\d+ \| bind: src\/a\.ts/);
    assert.ok(existsSync(join(root, "bindings.json")));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
