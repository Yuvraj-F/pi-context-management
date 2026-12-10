import { test } from "node:test";
import assert from "node:assert/strict";
import { artifacts } from "../src/core/validators/artifacts.ts";
import { renderInputs, startRun, advance } from "../src/core/engine.ts";
import { seedGraph } from "../src/core/seed.ts";
import type { GraphFile, NodeDef } from "../src/core/types.ts";

const ctx = { dir: "/x" };
const g = (nodes: NodeDef[], edges: Array<[string, string, string]>): GraphFile => ({
  name: "t",
  start: nodes[0].name,
  nodes,
  edges: edges.map(([from, to, label]) => ({ from, to, label })),
});
const msgs = (gr: GraphFile, sev?: "error" | "warning") => artifacts(gr, ctx).filter((i) => !sev || i.severity === sev).map((i) => i.message);

test("a graph with no artifact declarations is untouched (existing graphs keep working)", () => {
  assert.deepEqual(artifacts(seedGraph(), ctx), []);
});

test("required input produced upstream on every path passes", () => {
  const gr = g(
    [
      { name: "a", type: "llm", outputs: ["go"], produces: ["plan"] },
      { name: "b", type: "llm", outputs: ["done"], inputs: ["a.plan"] },
    ],
    [["a", "b", "go"]],
  );
  assert.deepEqual(msgs(gr), []);
});

test("required input missing on one path is an error; optional makes it legal", () => {
  const nodes = (b: Partial<NodeDef>): NodeDef[] => [
    { name: "a", type: "llm", outputs: ["x", "y"] },
    { name: "p", type: "llm", outputs: ["go"], produces: ["out"] },
    { name: "b", type: "llm", outputs: ["done"], ...b },
  ];
  const edges: Array<[string, string, string]> = [["a", "p", "x"], ["a", "b", "y"], ["p", "b", "go"]];
  // b is reachable via a→b (no p.out) and via p→b (p.out): required fails
  assert.match(msgs(g(nodes({ inputs: ["p.out"] }), edges), "error").join("; "), /required input "p.out" is not produced on every path/);
  // optional passes, and no warning (it is NOT produced on every path)
  assert.deepEqual(msgs(g(nodes({ inputsOptional: ["p.out"] }), edges)), []);
});

test("rework loop: a node's own earlier output is only available on revisit, so it must be optional", () => {
  const gr = g(
    [
      { name: "pick", type: "code", file: "p.js", outputs: ["item"], produces: ["item"] },
      { name: "impl", type: "llm", outputs: ["done"], produces: ["diff"], inputs: ["pick.item"], inputsOptional: ["impl.diff"] },
      { name: "verify", type: "approval", outputs: ["ok", "rework"] },
    ],
    [["pick", "impl", "item"], ["impl", "verify", "done"], ["verify", "impl", "rework"]],
  );
  assert.deepEqual(msgs(gr), []); // pick.item guaranteed; impl.diff optional and NOT guaranteed on first entry
  const bad = { ...gr, nodes: gr.nodes.map((n) => (n.name === "impl" ? { ...n, inputs: ["pick.item", "impl.diff"], inputsOptional: [] } : n)) };
  assert.match(msgs(bad, "error").join("; "), /required input "impl.diff"/);
});

test("optional input that is in fact produced on every path draws a warning", () => {
  const gr = g(
    [
      { name: "a", type: "llm", outputs: ["go"], produces: ["plan"] },
      { name: "b", type: "llm", outputs: ["done"], inputsOptional: ["a.plan"] },
    ],
    [["a", "b", "go"]],
  );
  assert.match(msgs(gr, "warning").join("; "), /optional but produced on every path/);
  assert.deepEqual(msgs(gr, "error"), []);
});

test("the start node's first entry has nothing available (even its own products)", () => {
  const gr = g([{ name: "a", type: "llm", outputs: ["x"], produces: ["v"], inputs: ["a.v"] }], []);
  assert.match(msgs(gr, "error").join("; "), /required input "a.v"/);
});

test("naming: dotted inputs, known nodes, bare produces, no required+optional duplicates", () => {
  const gr = g(
    [
      { name: "a", type: "llm", outputs: ["x"], produces: ["a.bad"] },
      { name: "b", type: "llm", outputs: ["x"], inputs: ["nodot"], inputsOptional: ["ghost.v", "a.bad"] },
      { name: "c", type: "llm", outputs: ["x"], inputs: ["a.q"], inputsOptional: ["a.q"] },
    ],
    [["a", "b", "x"], ["b", "c", "x"]],
  );
  const all = msgs(gr, "error").join("; ");
  assert.match(all, /must be a dotted artifact name/);
  assert.match(all, /unknown node "ghost"/);
  assert.match(all, /should be a bare name/);
  assert.match(all, /both required and optional/);
});

test("non-default context policy is rejected until Phase B; defaults are accepted", () => {
  const mk = (context: NodeDef["context"]) => g([{ name: "a", type: "llm", outputs: ["x"], context }], []);
  assert.deepEqual(msgs(mk({ thread: "shared", system: "pi" })), []);
  assert.match(msgs(mk({ thread: "fresh" }), "error").join("; "), /context policy is not supported yet/);
  assert.match(msgs(mk({ system: "custom" }), "error").join("; "), /not supported yet/);
  assert.match(msgs(mk({ tools: ["read"] }), "error").join("; "), /not supported yet/);
});

test("renderInputs shows values with step/visit provenance, marks missing optional, caps size", () => {
  const node: NodeDef = { name: "n", type: "llm", outputs: ["x"], inputs: ["a.v"], inputsOptional: ["b.w"] };
  const state = { ...startRun(seedGraph()), artifacts: { "a.v": { value: { k: 1 }, step: 3, visit: 2 } } };
  const out = renderInputs(node, state)!;
  assert.match(out, /a\.v = \{"k":1\} \(produced at step 3, visit 2\)/);
  assert.match(out, /b\.w: \(not present — optional\)/);
  const big = { ...state, artifacts: { "a.v": { value: "x".repeat(5000), step: 1, visit: 1 } } };
  assert.match(renderInputs(node, big)!, /truncated, 5002 chars/);
  assert.equal(renderInputs({ name: "n", type: "llm", outputs: ["x"] }, state), null);
});

test("advance carries the artifact store and visit counts through steps (spread state)", () => {
  const s0 = { ...startRun(seedGraph()), artifacts: { "plan.items": { value: [1], step: 0, visit: 1 } }, visits: { plan: 1 } };
  const r = advance(seedGraph(), s0, "done");
  assert.ok(r.ok);
  assert.deepEqual(r.state.artifacts, s0.artifacts);
  assert.deepEqual(r.state.visits, s0.visits);
});

import { enterNode, recordArtifacts, resolveInputs, missingRequiredFor, implicitProduces, qualifiedProduces, MAX_ARTIFACT_BYTES } from "../src/core/artifacts.ts";

test("llm and user nodes implicitly produce response; code/approval do not", () => {
  assert.deepEqual(implicitProduces({ name: "a", type: "llm", outputs: [] }), ["response"]);
  assert.deepEqual(implicitProduces({ name: "a", type: "user", outputs: [] }), ["response"]);
  assert.deepEqual(implicitProduces({ name: "a", type: "code", outputs: [] }), []);
  assert.deepEqual(implicitProduces({ name: "a", type: "approval", outputs: [] }), []);
  assert.deepEqual(qualifiedProduces({ name: "plan", type: "llm", outputs: [], produces: ["items"] }), ["plan.items", "plan.response"]);
});

test("a downstream input on <llm>.response validates without any produces declaration", () => {
  const gr = g(
    [
      { name: "review", type: "llm", outputs: ["done"] },
      { name: "act", type: "llm", outputs: ["done"], inputs: ["review.response"] },
    ],
    [["review", "act", "done"]],
  );
  assert.deepEqual(msgs(gr), []);
});

test("recordArtifacts stamps step + visit, namespaces by node, and carries earlier artifacts", () => {
  const node: NodeDef = { name: "pick", type: "code", file: "p.js", outputs: ["item"], produces: ["item"] };
  let st: any = { node: "pick", steps: 3, artifacts: { "plan.items": { value: [1], step: 0, visit: 1 } } };
  st = enterNode(st);
  assert.equal(st.visits.pick, 1);
  const r = recordArtifacts(st, node, { item: "do thing" });
  assert.ok(r.ok);
  assert.deepEqual(r.state.artifacts["pick.item"], { value: "do thing", step: 3, visit: 1 });
  assert.ok(r.state.artifacts["plan.items"]); // untouched
  // second visit → visit 2
  const again = recordArtifacts(enterNode({ ...r.state, steps: 7 }), node, { item: "next" });
  assert.ok(again.ok);
  assert.deepEqual(again.state.artifacts["pick.item"], { value: "next", step: 7, visit: 2 });
});

test("recordArtifacts rejects undeclared names and oversize values", () => {
  const node: NodeDef = { name: "pick", type: "code", file: "p.js", outputs: ["item"], produces: ["item"] };
  const st: any = { node: "pick", steps: 0 };
  const bad = recordArtifacts(st, node, { other: 1 });
  assert.ok(!bad.ok);
  assert.match(bad.error, /cannot produce artifact "other"/);
  const big = recordArtifacts(st, node, { item: "x".repeat(MAX_ARTIFACT_BYTES + 1) });
  assert.ok(!big.ok);
  assert.match(big.error, /over the \d+ limit/);
  // llm nodes may always write response
  assert.ok(recordArtifacts(st, { name: "a", type: "llm", outputs: [] }, { response: "hi" }).ok);
});

test("resolveInputs returns the Artifact or null per declared input", () => {
  const node: NodeDef = { name: "n", type: "llm", outputs: [], inputs: ["a.v"], inputsOptional: ["b.w"] };
  const a = { value: 1, step: 2, visit: 1 };
  assert.deepEqual(resolveInputs(node, { node: "n", steps: 0, artifacts: { "a.v": a } }), { "a.v": a, "b.w": null });
});

test("missingRequiredFor checks only the edge actually taken", () => {
  const gr = g(
    [
      { name: "plan", type: "llm", outputs: ["done", "question"], produces: ["items"] },
      { name: "ask", type: "user", outputs: ["answered"] },
      { name: "pick", type: "code", file: "p.js", outputs: ["item"], inputs: ["plan.items"] },
    ],
    [["plan", "pick", "done"], ["plan", "ask", "question"], ["ask", "plan", "answered"]],
  );
  const empty = { node: "plan", steps: 0 };
  assert.deepEqual(missingRequiredFor(gr, "plan", "done", empty), ["plan.items"]); // next node needs it
  assert.deepEqual(missingRequiredFor(gr, "plan", "question", empty), []); // user node needs nothing
  assert.deepEqual(missingRequiredFor(gr, "plan", "done", { ...empty, artifacts: { "plan.items": { value: [], step: 0, visit: 1 } } }), []);
  assert.deepEqual(missingRequiredFor(gr, "plan", "nope", empty), []); // no edge → run ends
});
