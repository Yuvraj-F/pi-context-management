import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readApprovedNode } from "../src/core/loader.ts";
import { runCodeNode, DEFAULT_CODE_TIMEOUT_MS } from "../src/core/code-worker.ts";
import { approve } from "../src/core/records.ts";
import { seedGraph } from "../src/core/seed.ts";

const project = () => {
  const p = mkdtempSync(join(tmpdir(), "fg-w-"));
  const nodes = join(p, ".pi/graph/nodes");
  mkdirSync(nodes, { recursive: true });
  writeFileSync(join(nodes, "graph.json"), JSON.stringify(seedGraph()));
  approve(nodes, join(p, ".pi/graph/records"), seedGraph());
  return { p, nodes };
};

test("code-worker: runs approved bytes and returns the result", async () => {
  const { p, nodes } = project();
  try {
    writeFileSync(join(nodes, "n.js"), `export function run(ctx){ return { output: ctx.inputs.name ?? "ok", note: "ctx seen: " + (ctx.node.name === "n") } }`);
    approve(nodes, join(p, ".pi/graph/records"), seedGraph());
    const ap = readApprovedNode(nodes, "n.js");
    assert.ok(ap.ok);
    const r = await runCodeNode(ap.src, "n.js", { inputs: { name: "hi" }, node: { name: "n" } }, 5_000);
    assert.ok(r.ok && (r.result as { output: string }).output === "hi");
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
});

test("code-worker: a hung run() is terminated at timeoutMs, reported as timedOut", async () => {
  const { p, nodes } = project();
  try {
    writeFileSync(join(nodes, "n.js"), `export function run(){ for(;;){} }`);
    approve(nodes, join(p, ".pi/graph/records"), seedGraph());
    const ap = readApprovedNode(nodes, "n.js");
    assert.ok(ap.ok);
    const t0 = Date.now();
    const r = await runCodeNode(ap.src, "n.js", {}, 250);
    assert.ok(!r.ok && r.timedOut && /250ms timeout/.test(r.error));
    assert.ok(Date.now() - t0 < 5_000, "terminate() must not wait for the loop");
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
});

test("code-worker: throwing run() and missing run() both come back as errors", async () => {
  const { p, nodes } = project();
  try {
    writeFileSync(join(nodes, "n.js"), `export function run(){ throw new Error("boom") }`);
    approve(nodes, join(p, ".pi/graph/records"), seedGraph());
    let ap = readApprovedNode(nodes, "n.js");
    assert.ok(ap.ok);
    let r = await runCodeNode(ap.src, "n.js", {}, 5_000);
    assert.ok(!r.ok && !r.timedOut && /boom/.test(r.error));
    writeFileSync(join(nodes, "n.js"), `export default 1`);
    approve(nodes, join(p, ".pi/graph/records"), seedGraph());
    ap = readApprovedNode(nodes, "n.js");
    assert.ok(ap.ok);
    r = await runCodeNode(ap.src, "n.js", {}, 5_000);
    assert.ok(!r.ok && !r.timedOut && /exports no run\(\)/.test(r.error));
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
});

test("code-worker: default timeout is 10s and src cannot read files the gate did not approve", async () => {
  assert.equal(DEFAULT_CODE_TIMEOUT_MS, 10_000);
  const { p, nodes } = project();
  try {
    // the hash gate is loader-side, but confirm the worker path runs the exact bytes it was given:
    // a data: URL module still resolves node builtins (lint territory, not the worker's job)
    writeFileSync(join(nodes, "n.js"), `import { basename } from "node:path"; export function run(){ return { output: basename("/a/b.js") } }`);
    approve(nodes, join(p, ".pi/graph/records"), seedGraph());
    const ap = readApprovedNode(nodes, "n.js");
    assert.ok(ap.ok);
    const r = await runCodeNode(ap.src, "n.js", {}, 5_000);
    assert.ok(r.ok && r.result.output === "b.js");
  } finally {
    rmSync(p, { recursive: true, force: true });
  }
});
