/** Collectors: pure functions from run records to metric observations, executed only when needed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../src/events.ts";
import { collect, collectAll, metricsKnown, reworkCount, nodesToFinish, labelExits, interruptions } from "../src/collectors.ts";
import type { RunRecord } from "../src/types.ts";

const dir = join(import.meta.dirname, "../../tmp-test-collectors/records");
test.after(() => rmSync(join(import.meta.dirname, "../../tmp-test-collectors"), { recursive: true, force: true }));

const rec = (over: Partial<RunRecord>): RunRecord => ({
  id: "r",
  date: "2026-12-10",
  version: 1,
  graphHash: "h",
  entry: "plan",
  exit: { node: "finish", label: "done" },
  steps: 3,
  nodesExecuted: [],
  edgesCrossed: [],
  trace: [],
  ...over,
});

test("rework-count counts revisited nodes; nodes-to-finish counts executions", () => {
  const r = rec({ nodesExecuted: ["plan", "pick-item", "verify", "pick-item", "verify", "finish"] });
  assert.deepEqual(reworkCount.collect(r), { "rework-count": 2 });
  assert.deepEqual(nodesToFinish.collect(r), { "nodes-to-finish": 6 });
  // a clean run has no rework
  assert.equal(reworkCount.collect(rec({ nodesExecuted: ["plan", "finish"] }))["rework-count"], 0);
});

test("collect scores every run; coveredEdits ride along for per-edit windows", () => {
  const obs = collect([
    rec({ id: "r1", version: 1, nodesExecuted: ["plan", "finish"] }),
    rec({ id: "r2", version: 2, nodesExecuted: ["plan", "verify", "verify", "finish"], coveredEdits: [{ editId: "e1", nodes: ["verify"], edges: [] }] }),
  ]);
  assert.equal(obs.length, 2);
  assert.deepEqual(obs[0].metrics, { "rework-count": 0, "nodes-to-finish": 2, "rework-exits": 0, "plan-rejection-exits": 0, "steer-count": 0, "ask-count": 0 });
  assert.deepEqual(obs[1].metrics, { "rework-count": 1, "nodes-to-finish": 4, "rework-exits": 0, "plan-rejection-exits": 0, "steer-count": 0, "ask-count": 0 });
  assert.deepEqual(obs[1].coveredEdits?.[0].editId, "e1");
});

test("collectAll reads run records from the event log (no runs.jsonl); custom collectors compose", () => {
  appendEvent(dir, "r1", "run-start", { entry: "plan", version: 1 });
  appendEvent(dir, "r1", "node-enter", { node: "plan" });
  appendEvent(dir, "r1", "node-exit", { node: "plan", label: "done", to: "finish" });
  // an aborted run: run-start without run-end — collectAll must not see it
  appendEvent(dir, "r0", "run-start", { entry: "plan", version: 1 });
  appendEvent(dir, "r1", "run-end", {
    how: "complete",
    record: rec({ id: "r1", nodesExecuted: ["plan", "finish"] }),
  });
  const obs = collectAll(dir);
  assert.equal(obs.length, 1);
  assert.equal(obs[0].runId, "r1");
  assert.deepEqual(obs[0].metrics, { "rework-count": 0, "nodes-to-finish": 2, "rework-exits": 0, "plan-rejection-exits": 0, "steer-count": 0, "ask-count": 0 });
});

test("label-exits counts backtrack edges per label; interruptions read steers + asks", () => {
  const edges = [
    { from: "verify", label: "rework", to: "feedback" },
    { from: "feedback", label: "answered", to: "implement" },
    { from: "plan-approval", label: "rejected", to: "plan-feedback" },
  ];
  const r = rec({ edgesCrossed: edges, steers: 3, asks: 2 });
  assert.deepEqual(labelExits.collect(r), { "rework-exits": 1, "plan-rejection-exits": 1 });
  assert.deepEqual(interruptions.collect(r), { "steer-count": 3, "ask-count": 2 });
  // clean run + pre-field record (fields absent) → all zeros
  const clean = rec({});
  assert.deepEqual(labelExits.collect(clean), { "rework-exits": 0, "plan-rejection-exits": 0 });
  assert.deepEqual(interruptions.collect(clean), { "steer-count": 0, "ask-count": 0 });
});

test("metricsKnown lists what collectors can produce", () => {
  assert.deepEqual([...metricsKnown([reworkCount, nodesToFinish, labelExits, interruptions])].sort(), [
    "ask-count", "nodes-to-finish", "plan-rejection-exits", "rework-count", "rework-exits", "steer-count",
  ]);
});
