import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { graphDiff, stagingDir } from "../src/core/editFlow.ts";
import { graphDir } from "../src/core/loader.ts";
import { approve, readRunRecords, readVersion } from "../src/core/records.ts";
import { appendEvent } from "../src/core/events.ts";
import { seedGraph } from "../src/core/seed.ts";
import type { RunRecord } from "../src/core/types.ts";

const project = join(import.meta.dirname, "./.tmp/measure");
const dir = graphDir(project);
const staged = stagingDir(project);
const clean = () => rmSync(join(project, ".pi"), { recursive: true, force: true });
const put = (base: string, rel: string, content: string) => {
  mkdirSync(base, { recursive: true });
  writeFileSync(join(base, rel), content);
};
test.after(clean);

test("approve bumps the version; runs record the version they executed", () => {
  clean();
  put(dir, "graph.json", JSON.stringify(seedGraph()));
  put(dir, "pick-item.js", "export const run = () => 1;\n");
  put(dir, "commit.js", "export const run = () => 1;\n");
  assert.equal(readVersion(join(project, ".pi/graph/records")), 0);
  assert.equal(approve(dir, join(project, ".pi/graph/records"), seedGraph()), 1);
  assert.equal(approve(dir, join(project, ".pi/graph/records"), seedGraph()), 2);
  const hashes = JSON.parse(readFileSync(join(project, ".pi/graph/records/approved-hashes.json"), "utf8"));
  assert.equal(hashes.version, 2);
  const rec: RunRecord = {
    id: "r1",
    date: "2026-12-08",
    version: 2,
    graphHash: "abc",
    entry: "plan",
    exit: { node: "finish", label: "done" },
    steps: 3,
    nodesExecuted: ["plan", "plan-approval", "pick-item", "finish"],
    edgesCrossed: [
      { from: "plan", label: "done", to: "plan-approval" },
      { from: "plan-approval", label: "approved", to: "pick-item" },
    ],
    trace: [{ node: "plan", type: "llm", enteredAt: "2026-12-08", exitedAt: "2026-12-08", output: "done", summary: "planned" }],
  };
  appendEvent(join(project, ".pi/graph/records"), rec.id, "run-end", { how: "complete", record: rec });
  const runs = readRunRecords(join(project, ".pi/graph/records"));
  assert.equal(runs.length, 1);
  assert.equal(runs[0].version, 2);
  assert.equal(runs[0].exit?.node, "finish");
});

test("graphDiff derives coverage ops from the live↔staged diff", () => {
  clean();
  put(dir, "graph.json", JSON.stringify(seedGraph()));
  put(dir, "pick-item.js", "export const run = () => 1;\n");
  put(dir, "commit.js", "export const run = () => 1;\n");
  // stage: change a node's file content, add an edge, remove an edge
  put(staged, "graph.json", JSON.stringify(seedGraph()));
  put(staged, "pick-item.js", "export const run = () => 2;\n");
  put(staged, "commit.js", "export const run = () => 1;\n");
  const g = JSON.parse(readFileSync(join(staged, "graph.json"), "utf8"));
  g.edges = g.edges.filter((e: any) => !(e.from === "verify" && e.label === "stop"));
  g.edges.push({ from: "verify", to: "plan", label: "stop" }); // retargeted: removed + added
  g.edges.push({ from: "finish", to: "plan", label: "done" });
  writeFileSync(join(staged, "graph.json"), JSON.stringify(g));
  const d = graphDiff(project);
  assert.deepEqual(d.changedNodes, ["pick-item"]);
  assert.deepEqual(d.addedNodes, []);
  assert.deepEqual(d.removedNodes, []);
  assert.ok(d.addedEdges.some((e) => e.from === "finish" && e.to === "plan"));
  assert.ok(d.removedEdges.some((e) => e.from === "verify" && e.to === "finish"));
});
