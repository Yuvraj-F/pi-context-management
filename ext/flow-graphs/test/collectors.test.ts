/** Collectors: pure functions from run records to metric observations, executed only when needed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { appendEvent } from "../src/events.ts";
import { collect, collectAll, metricsKnown, reworkCount, nodesToFinish } from "../src/collectors.ts";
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
  assert.deepEqual(obs[0].metrics, { "rework-count": 0, "nodes-to-finish": 2 });
  assert.deepEqual(obs[1].metrics, { "rework-count": 1, "nodes-to-finish": 4 });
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
  assert.deepEqual(obs[0].metrics, { "rework-count": 0, "nodes-to-finish": 2 });
});

test("metricsKnown lists what collectors can produce", () => {
  assert.deepEqual([...metricsKnown([reworkCount, nodesToFinish])].sort(), ["nodes-to-finish", "rework-count"]);
});
