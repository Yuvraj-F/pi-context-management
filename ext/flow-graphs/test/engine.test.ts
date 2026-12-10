/** Engine transitions: start, advance, sink completion, bad labels, planNode dispatch. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { advance, checkOutput, nodeOf, planNode, startRun, type RunState } from "../src/core/engine.ts";
import { seedGraph } from "../src/core/seed.ts";
import type { GraphFile } from "../src/core/types.ts";

const g = seedGraph();

describe("engine: start + lookup", () => {
  it("starts at graph.start", () => {
    const s = startRun(g);
    assert.equal(s.node, "plan");
    assert.equal(s.steps, 0);
    assert.equal(nodeOf(g, s.node)?.name, "plan");
  });
  it("unknown / inactive node lookups are null", () => {
    assert.equal(nodeOf(g, "nope"), null);
    assert.equal(nodeOf(g, null), null);
  });
});

describe("engine: advance", () => {
  it("follows a labeled edge", () => {
    const r = advance(g, startRun(g), "done");
    assert.ok(r.ok && !r.done);
    assert.equal(r.state.node, "plan-approval");
    assert.equal(r.state.lastLabel, "done");
    assert.match(r.note, /plan —done→ plan-approval/);
  });
  it("rejects an undeclared label", () => {
    const r = advance(g, startRun(g), "banana");
    assert.ok(!r.ok);
    assert.match(r.error, /cannot exit with "banana"/);
  });
  it("declared output with no edge ends the run (sink)", () => {
    // walk plan → approval → … → finish, then finish's "done" has no outgoing edge
    let s: RunState = startRun(g);
    for (const label of ["done", "approved", "item", "done", "ok", "committed", "complete"]) {
      const r = advance(g, s, label);
      assert.ok(r.ok, `${label}: ${(r as any).error}`);
      assert.ok(!r.done, `${label} ended the run early`);
      s = r.state;
    }
    assert.equal(s.node, "finish");
    const last = advance(g, s, "done");
    assert.ok(last.ok && last.done && last.state.node === null);
  });
  it("advance when inactive is an error", () => {
    const r = advance(g, { node: null, startedAt: "", steps: 0, lastLabel: null }, "done");
    assert.ok(!r.ok);
  });
});

describe("engine: planNode", () => {
  it("llm nodes get a message naming the node and its outputs", () => {
    const r = planNode(g, startRun(g));
    assert.ok(r.ok && r.action.kind === "llm");
    assert.match(r.action.message, /node "plan"/);
    assert.match(r.action.message, /"done" | "question"/);
    assert.match(r.action.message, /node_done/);
  });
  it("llm node prompts are injected; the unclear-task escape is always present", () => {
    const r = planNode(g, startRun(g));
    assert.ok(r.ok && r.action.kind === "llm");
    assert.match(r.action.message, /Node instructions: .*(goal|question)/);
    assert.match(r.action.message, /exit with output "ask" to ask the user/);
    const noPrompt = planNode({ ...g, nodes: [{ name: "x", type: "llm", outputs: ["done"] }], start: "x" }, startRun({ ...g, nodes: [{ name: "x", type: "llm", outputs: ["done"] }], start: "x" }));
    assert.ok(noPrompt.ok);
    assert.doesNotMatch(noPrompt.action.message, /Node instructions:/);
    assert.match(noPrompt.action.message, /exit with output "ask" to ask the user/);
  });
  it("approval / user / code actions carry what the adapter needs", () => {
    const approval = planNode(g, { node: "plan-approval", startedAt: "", steps: 0, lastLabel: null } as RunState);
    assert.ok(approval.ok && approval.action.kind === "approval");
    const code = planNode(g, { node: "pick-item", startedAt: "", steps: 0, lastLabel: null } as RunState);
    assert.ok(code.ok && code.action.kind === "code" && code.action.file === "pick-item.js");
  });
  it("code node without a file is an error (defence in depth behind the validator)", () => {
    const tiny: GraphFile = { name: "t", start: "c", nodes: [{ name: "c", type: "code", outputs: ["x"] }], edges: [] };
    const r = planNode(tiny, startRun(tiny));
    assert.ok(!r.ok);
  });
  it("planNode when inactive is an error", () => {
    const r = planNode(g, { node: null, startedAt: "", steps: 0, lastLabel: null });
    assert.ok(!r.ok);
  });
});

describe("engine: checkOutput", () => {
  it("null for declared, message otherwise", () => {
    assert.equal(checkOutput(nodeOf(g, "plan")!, "done"), null);
    assert.match(checkOutput(nodeOf(g, "plan")!, "x")!, /cannot exit/);
  });
});
