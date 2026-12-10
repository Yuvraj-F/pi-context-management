import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopThroughApproval } from "../src/core/validators/loop-through-approval.ts";
import { nodeFilePath } from "../src/core/validators/node-file-path.ts";
import { hashState } from "../src/core/loader.ts";
import { scanNodeFile } from "../src/core/scan.ts";
import { advance, startRun } from "../src/core/engine.ts";
import { importApprovedNode } from "../src/core/loader.ts";
import { approve } from "../src/core/records.ts";
import { applyStaged, stageCopy, stagingDir, stagingHashes } from "../src/core/editFlow.ts";
import { runEditValidators } from "../src/core/validators.ts";
import { seedGraph, seedNodeFiles } from "../src/core/seed.ts";
import type { EditRecord, GraphFile, NodeType } from "../src/core/types.ts";

const g = (nodes: Array<[string, NodeType]>, edges: Array<[string, string]>): GraphFile => ({
  name: "t",
  start: nodes[0][0],
  nodes: nodes.map(([name, type]) => ({ name, type, outputs: ["x"] })),
  edges: edges.map(([from, to]) => ({ from, to, label: "x" })),
});

test("loop validator: catches the loop the old DFS missed (re-entry into an explored region)", () => {
  // S→A(approval)→B→S is attended; S→C→B→S is not. The old validator explored S→A→B first,
  // marked B finished, then skipped C→B — and passed this graph.
  const graph = g([["S", "llm"], ["A", "approval"], ["B", "llm"], ["C", "code"]], [["S", "A"], ["A", "B"], ["B", "S"], ["S", "C"], ["C", "B"]]);
  const issues = loopThroughApproval(graph, { dir: "" });
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /S, C, B|S.*C.*B/);
});

test("loop validator: unattended self-loop is an error", () => {
  assert.equal(loopThroughApproval(g([["A", "llm"]], [["A", "A"]]), { dir: "" }).length, 1);
});

test("loop validator: seed graph passes; human nodes break loops", () => {
  assert.deepEqual(loopThroughApproval(seedGraph(), { dir: "" }), []);
  assert.deepEqual(loopThroughApproval(g([["A", "llm"], ["U", "user"]], [["A", "U"], ["U", "A"]]), { dir: "" }), []);
});

const project = () => {
  const p = mkdtempSync(join(tmpdir(), "fg-"));
  const nodes = join(p, ".pi/graph/nodes");
  mkdirSync(nodes, { recursive: true });
  writeFileSync(join(nodes, "graph.json"), JSON.stringify(seedGraph()));
  for (const [n, c] of Object.entries(seedNodeFiles)) writeFileSync(join(nodes, n), c);
  approve(nodes, join(p, ".pi/graph/records"), seedGraph());
  return { p, nodes };
};

test("importApprovedNode: runs approved bytes, refuses modified files and relative imports", async () => {
  const { nodes } = project();
  const ok = await importApprovedNode(nodes, "pick-item.js");
  assert.ok(ok.ok && typeof ok.mod.run === "function");
  writeFileSync(join(nodes, "pick-item.js"), `export function run(){ return { output: "item" } }`);
  const bad = await importApprovedNode(nodes, "pick-item.js");
  assert.ok(!bad.ok && /changed since approval/.test(bad.error));
  // an approved file that imports a sibling cannot resolve it from a data: URL
  writeFileSync(join(nodes, "pick-item.js"), `import h from "./helper.js"; export function run(){ return { output: "item" } }`);
  writeFileSync(join(nodes, "helper.js"), `export default 1`);
  approve(nodes, join(nodes, "..", "records"), seedGraph());
  const rel = await importApprovedNode(nodes, "pick-item.js");
  assert.ok(!rel.ok && /pick-item\.js failed/.test(rel.error) && !/base64/.test(rel.error));
});

const edit: EditRecord = {
  id: "e1", date: "", version: 0, rootCauseId: "rc-test", rootCause: "r", change: "c", rationale: "why", prediction: "p",
  predictions: [{ metric: "rework-count", direction: "down", size: "-1", window: "3 covering runs" }],
};

test("applyStaged: refuses when staging changed after the dialog snapshot", () => {
  const { p } = project();
  stageCopy(p);
  writeFileSync(join(stagingDir(p), "commit.js"), `export function run(){ return { output: "committed", note: "v2" } }`);
  const shown = stagingHashes(p);
  writeFileSync(join(stagingDir(p), "commit.js"), `export function run(){ return { output: "committed", note: "v3 — not what was shown" } }`);
  assert.throws(() => applyStaged(p, edit, shown), /staging changed after the approval dialog/);
  // unchanged since the snapshot → applies
  assert.doesNotThrow(() => applyStaged(p, edit, stagingHashes(p)));
});

test("edit validators: blank root-cause id and malformed predictions are errors", () => {
  const errs = (r: EditRecord) => runEditValidators(r, { dir: "" }).filter((i) => i.severity === "error");
  assert.deepEqual(errs(edit), []);
  assert.equal(errs({ ...edit, rootCauseId: "" }).length, 1);
  assert.equal(errs({ ...edit, rootCauseId: "Not Kebab" }).length, 1);
  assert.equal(errs({ ...edit, predictions: [{ metric: "rework-count", direction: "sideways" as never, size: "", window: "w" }] }).length, 2);
});

test("node-file-path: escapes and absolute paths are errors, in-layer paths pass", () => {
  const ctx = { dir: "/p/.pi/graph/nodes" };
  const g = (file: string) => ({ name: "g", start: "c", nodes: [{ name: "c", type: "code", file, outputs: ["x"] }], edges: [] });
  assert.equal(nodeFilePath(g("node.js") as any, ctx).length, 0);
  assert.equal(nodeFilePath(g("sub/dir/node.js") as any, ctx).length, 0);
  assert.match(nodeFilePath(g("../evil.js") as any, ctx)[0].message, /escapes the editable layer/);
  assert.match(nodeFilePath(g("../../evil.js") as any, ctx)[0].message, /escapes the editable layer/);
  assert.match(nodeFilePath(g("/etc/evil.js") as any, ctx)[0].message, /escapes the editable layer/);
});

test("hash gate: a file in nodes/ that was never approved makes the layer unapproved", () => {
  const p = mkdtempSync(join(tmpdir(), "fg-hashall-"));
  const dir = join(p, ".pi/graph/nodes");
  mkdirSync(dir, { recursive: true });
  const graph = { name: "g", start: "c", nodes: [{ name: "c", type: "code", file: "c.js", outputs: ["x"] }], edges: [] };
  writeFileSync(join(dir, "graph.json"), JSON.stringify(graph));
  writeFileSync(join(dir, "c.js"), "export function run() { return { output: \"x\" }; }\n");
  approve(dir, join(p, ".pi/graph/records"), graph as any);
  assert.equal(hashState(dir), "approved");
  writeFileSync(join(dir, "lib.js"), "export const h = 1;\n");
  assert.equal(hashState(dir), "unapproved");
  rmSync(p, { recursive: true, force: true });
});

test("import scan is an allowlist: os and relative imports are flagged, clean file passes", () => {
  const p = mkdtempSync(join(tmpdir(), "fg-scan-"));
  mkdirSync(p, { recursive: true });
  writeFileSync(join(p, "a.js"), "import os from \"node:os\";\nexport function run() { return os; }\n");
  assert.match(scanNodeFile(join(p, "a.js")).join("; "), /may not import modules/);
  writeFileSync(join(p, "b.js"), "import { h } from \"./lib.js\";\nexport function run() { return h; }\n");
  assert.match(scanNodeFile(join(p, "b.js")).join("; "), /may not import modules/);
  writeFileSync(join(p, "c.js"), "export function run() { return { output: \"x\" }; }\n");
  assert.deepEqual(scanNodeFile(join(p, "c.js")), []);
  rmSync(p, { recursive: true, force: true });
});

test("advance carries adapter-added state fields (version/graphHash) through steps", () => {
  const g = seedGraph();
  const s0 = { ...startRun(g), version: 2, graphHash: "abc" };
  const r = advance(g, s0, "done");
  assert.ok(r.ok);
  assert.equal((r.state as any).version, 2);
  assert.equal((r.state as any).graphHash, "abc");
});

test("scan: escape hatches that are not imports are still errors (eval, Function, globalThis, process)", () => {
  const p = mkdtempSync(join(tmpdir(), "fg-scan2-"));
  const scan = (src: string) => {
    writeFileSync(join(p, "n.js"), src);
    return scanNodeFile(join(p, "n.js")).join("; ");
  };
  assert.match(scan("export function run() { return eval('1'); }"), /eval/);
  assert.match(scan("export function run() { return (0, eval)('1'); }"), /eval/);
  assert.match(scan("export function run() { return new Function('return 1')(); }"), /Function/);
  assert.match(scan("export function run() { return Function('return 1')(); }"), /Function/);
  assert.match(scan("export function run() { return globalThis.fetch; }"), /globalThis/);
  assert.match(scan("export function run() { return process.env.HOME; }"), /process/);
  assert.match(scan('export function run() { return process.getBuiltinModule("node:fs"); }'), /process/);
  assert.match(scan("export function run() { const q = process; return q.cwd(); }"), /process/);
  assert.match(scan("export function run() { return (()=>{}).constructor('return process')(); }"), /constructor/);
  assert.equal(scan("export function run() { return { output: 'x' }; }"), "");
  rmSync(p, { recursive: true, force: true });
});

test("scan: every module-loading form is caught; computed specifiers are never allowed", () => {
  const p = mkdtempSync(join(tmpdir(), "fg-scan3-"));
  const scan = (src: string) => {
    writeFileSync(join(p, "n.js"), src);
    return scanNodeFile(join(p, "n.js")).join("; ");
  };
  assert.match(scan('import fs from "node:fs";'), /import of "node:fs"/);
  assert.match(scan('import "./side-effect.js";'), /side-effect import of ".\/side-effect.js"/);
  assert.match(scan('export { x } from "./lib.js";'), /re-export of ".\/lib.js"/);
  assert.match(scan('const m = require("os");'), /require of "os"/);
  assert.match(scan('const m = await import("node:vm");'), /dynamic import of "node:vm"/);
  assert.match(scan("const m = await import(name);"), /computed argument/);
  assert.match(scan("const m = require(name);"), /computed argument/);
  assert.match(scan('import {\n  a,\n  b,\n} from "node:http";'), /import of "node:http"/); // multi-line clause
  rmSync(p, { recursive: true, force: true });
});
