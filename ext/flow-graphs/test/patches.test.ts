import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loopThroughApproval } from "../src/validators/loop-through-approval.ts";
import { importApprovedNode } from "../src/loader.ts";
import { approve } from "../src/records.ts";
import { applyStaged, stageCopy, stagingDir, stagingHashes } from "../src/editFlow.ts";
import { runEditValidators } from "../src/validators.ts";
import { seedGraph, seedNodeFiles } from "../src/seed.ts";
import type { EditRecord, GraphFile, NodeType } from "../src/types.ts";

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
  predictions: [{ metric: "steps", direction: "down", size: "-1", window: "3 covering runs" }],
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
  assert.equal(errs({ ...edit, predictions: [{ metric: "steps", direction: "sideways" as never, size: "", window: "w" }] }).length, 2);
});
