/** Coverage ops: EditRecord carries the touched nodes/edges (applyStaged derives them from the live↔staged
 * diff), runs record which edits they covered, and unknown prediction metrics warn at propose time. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyStaged, graphDiff, stageCopy, stagingDir } from "../src/core/editFlow.ts";
import { graphDir } from "../src/core/loader.ts";
import { appendEdit, readEdits } from "../src/core/records.ts";
import { runCoverage, coveredEditsForRun, coveredEditsFromEvents } from "../src/core/coverage.ts";
import { editPredictionMetrics } from "../src/core/validators/edit-prediction-metrics.ts";
import { seedGraph } from "../src/core/seed.ts";
import type { CoverageOps, EditRecord } from "../src/core/types.ts";

const project = join(import.meta.dirname, "./.tmp/coverage");
const dir = graphDir(project);
const staged = stagingDir(project);
const recordsDir = join(project, ".pi/graph/records");
const clean = () => rmSync(join(project, ".pi"), { recursive: true, force: true });
test.after(clean);
const put = (base: string, rel: string, content: string) => {
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, rel), content);
};
const seedProject = () => {
  put(dir, "graph.json", JSON.stringify(seedGraph()));
  put(dir, "pick-item.js", "export const run = () => 1;\n");
  put(dir, "commit.js", "export const run = () => 1;\n");
};

const edit = (over: Partial<EditRecord> = {}): EditRecord => ({
  id: "e1",
  date: "2026-12-10",
  version: 0,
  rootCauseId: "rc-test",
  rootCause: "test defect",
  change: "c",
  rationale: "r",
  prediction: "p",
  predictions: [],
  ...over,
});

test("runCoverage: touched node executed / added edge crossed / miss", () => {
  const ops: CoverageOps = {
    addedNodes: ["test"],
    removedNodes: [],
    changedNodes: ["pick-item"],
    addedEdges: [{ from: "finish", label: "done", to: "plan" }],
    removedEdges: [],
  };
  const run = { nodesExecuted: ["plan", "pick-item", "finish"], edgesCrossed: [{ from: "plan", label: "done", to: "plan-approval" }] };
  const hit = runCoverage(ops, run);
  assert.ok(hit.covered);
  assert.deepEqual(hit.nodes, ["pick-item"]);
  assert.deepEqual(hit.edges, []); // added edge not crossed this run
  const miss = runCoverage(ops, { nodesExecuted: ["plan"], edgesCrossed: [] });
  assert.equal(miss.covered, false);
  const edgeHit = runCoverage(ops, { nodesExecuted: ["plan"], edgesCrossed: [{ from: "finish", label: "done", to: "plan" }] });
  assert.ok(edgeHit.covered && edgeHit.edges.length === 1);
});

test("coveredEditsForRun: skips edits without coverage ops and future versions", () => {
  const run = { version: 2, nodesExecuted: ["pick-item"], edgesCrossed: [] };
  const edits = [
    edit({ id: "seed", version: 1 }), // no coverage ops (seed install)
    edit({ id: "e1", version: 2, coverage: { addedNodes: [], removedNodes: [], changedNodes: ["pick-item"], addedEdges: [], removedEdges: [] } }),
    edit({ id: "future", version: 3, coverage: { addedNodes: ["pick-item"], removedNodes: [], changedNodes: [], addedEdges: [], removedEdges: [] } }),
  ];
  const out = coveredEditsForRun(edits, run)!;
  assert.deepEqual(out.map((c) => c.editId), ["e1"]);
  assert.deepEqual(out[0].nodes, ["pick-item"]);
  assert.equal(coveredEditsForRun(edits, { version: 2, nodesExecuted: ["plan"], edgesCrossed: [] }), undefined);
});

test("applyStaged records coverage ops derived before the swap", () => {
  clean();
  seedProject();
  stageCopy(project);
  put(staged, "pick-item.js", "export const run = () => 2;\n"); // change a code node
  const g = JSON.parse(readFileSync(join(staged, "graph.json"), "utf8"));
  g.edges.push({ from: "finish", to: "plan", label: "done" }); // add an edge
  writeFileSync(join(staged, "graph.json"), JSON.stringify(g));
  const before = graphDiff(project);
  assert.deepEqual(before.changedNodes, ["pick-item"]);
  applyStaged(project, edit({ id: "cov1" }));
  const [stored] = readEdits(recordsDir);
  assert.equal(stored.id, "cov1");
  assert.equal(stored.version, 1);
  assert.deepEqual(stored.coverage?.changedNodes, ["pick-item"]);
  assert.ok(stored.coverage?.addedEdges.some((e) => e.from === "finish" && e.to === "plan"));
  // after the swap live == staged, so a post-hoc diff would be empty — coverage had to be captured pre-swap
  assert.deepEqual(graphDiff(project).changedNodes, []);
});

test("editPredictionMetrics: unknown metric is an error even if an earlier edit used it (typo self-legitimization)", () => {
  clean();
  seedProject();
  mkdirSync(recordsDir, { recursive: true });
  // an earlier edit used "rework-exits" — that must NOT make it known; only collectors are truth
  appendEdit(recordsDir, edit({ id: "e0", predictions: [{ metric: "rework-exits", direction: "down", size: ">20%", window: "5 covering runs" }] }));
  const ctx = { dir };
  const builtin = editPredictionMetrics(edit({ id: "e1", predictions: [{ metric: "rework-count", direction: "down", size: ">10%", window: "3 covering runs" }] }), ctx);
  assert.deepEqual(builtin, []);
  const unknown = editPredictionMetrics(edit({ id: "e2", predictions: [{ metric: "typo-metric", direction: "up", size: "x", window: "1 run" }] }), ctx);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].severity, "error");
  assert.ok(unknown[0].message.includes("typo-metric"));
});

test("coveredEditsFromEvents: coverage for every run in the event stream, aborted ones included", () => {
  const e = edit({ id: "e1", version: 2, coverage: { addedNodes: ["test"], removedNodes: [], changedNodes: [], addedEdges: [], removedEdges: [] } });
  const events = [
    { t: "1", run: "r1", type: "run-start", version: 2, entry: "plan" },
    { t: "2", run: "r1", type: "node-enter", node: "plan" },
    { t: "3", run: "r1", type: "node-exit", node: "plan", label: "ok", to: "pick-item" },
    { t: "4", run: "r1", type: "node-enter", node: "test" },
    { t: "5", run: "r1", type: "run-paused", reason: "stopped by user" }, // never completes — no run record
    { t: "6", run: "r2", type: "run-start", version: 1, entry: "plan" }, // older graph version: edit not yet live
    { t: "7", run: "r2", type: "node-enter", node: "test" },
  ] as never[];
  const out = coveredEditsFromEvents([e], events as Parameters<typeof coveredEditsFromEvents>[1]);
  // r1 covered the edit even though the run was aborted; r2 did not (edit is version 2, run was on 1)
  assert.deepEqual([...out.keys()], ["r1"]);
  assert.deepEqual(out.get("r1")!.map((c) => c.editId), ["e1"]);
  assert.deepEqual(out.get("r1")![0].nodes, ["test"]);
});
