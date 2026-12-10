/** Tests for the edit proposal flow: stage → validate → apply, all on temp dirs. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { stageCopy, stagingDir, validateStaged, applyStaged, stagedChanges } from "../src/core/editFlow.ts";
import { readEdits } from "../src/core/records.ts";
import { loadGraph } from "../src/core/loader.ts";

const project = () => {
  const p = mkdtempSync(join(tmpdir(), "fg-edit-"));
  mkdirSync(join(p, ".pi/graph/nodes"), { recursive: true });
  return p;
};

const seedGraph = (p: string, extra: Record<string, unknown> = {}) => {
  const graph = {
    name: "test",
    start: "a",
    nodes: [
      { name: "a", type: "llm", outputs: ["ok"] },
      { name: "end", type: "code", file: "end.ts", outputs: [] },
    ],
    edges: [{ from: "a", to: "end", label: "ok" }],
    ...extra,
  };
  writeFileSync(join(p, ".pi/graph/nodes/graph.json"), JSON.stringify(graph, null, 2));
  writeFileSync(join(p, ".pi/graph/nodes/end.ts"), "export function run() { return { output: \"\" }; }\n");
};

test("stageCopy copies the live layer; staging is a sibling, not the live dir", () => {
  const p = project();
  seedGraph(p);
  stageCopy(p);
  assert.ok(existsSync(join(stagingDir(p), "graph.json")));
  assert.ok(!stagingDir(p).startsWith(join(p, ".pi/graph/nodes") + "/"));
  rmSync(p, { recursive: true, force: true });
});

test("validateStaged passes a clean edit and fails a broken one", () => {
  const p = project();
  seedGraph(p);
  stageCopy(p);
  // clean: add an unreachable-but-declared node set — actually make a valid change: rename
  const gp = join(stagingDir(p), "graph.json");
  const g = JSON.parse(readFileSync(gp, "utf8"));
  g.name = "renamed";
  writeFileSync(gp, JSON.stringify(g, null, 2));
  const ok = validateStaged(p);
  assert.equal(ok.ok, true, JSON.stringify(ok));

  // broken: dangling edge
  stageCopy(p);
  const g2 = JSON.parse(readFileSync(gp, "utf8"));
  g2.edges.push({ from: "a", to: "nope", label: "ok" });
  writeFileSync(gp, JSON.stringify(g2, null, 2));
  const bad = validateStaged(p);
  assert.equal(bad.ok, false);
  assert.match(bad.error ?? "", /nope|edge|exist|dangl/i);
  rmSync(p, { recursive: true, force: true });
});

test("applyStaged swaps staging in, records hashes and the edit; loadGraph says approved", () => {
  const p = project();
  seedGraph(p);
  stageCopy(p);
  const gp = join(stagingDir(p), "graph.json");
  const g = JSON.parse(readFileSync(gp, "utf8"));
  g.name = "renamed";
  writeFileSync(gp, JSON.stringify(g, null, 2));
  const v = validateStaged(p);
  assert.equal(v.ok, true, JSON.stringify(v));
  const edit = { id: "e1", date: "2026-12-08", version: 0, rootCauseId: "rc-1", rootCause: "rc", change: "c", rationale: "r", prediction: "p", predictions: [{ metric: "m1", direction: "up", size: "+10%", window: "3 covering runs" }] };
  applyStaged(p, edit);

  // live layer now renamed; staging gone
  assert.equal(JSON.parse(readFileSync(join(p, ".pi/graph/nodes/graph.json"), "utf8")).name, "renamed");
  assert.ok(!existsSync(stagingDir(p)));
  // loader: valid + hashes approved (applyStaged recorded them)
  const r = loadGraph(join(p, ".pi/graph/nodes"));
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  assert.equal((r as any).hashState, "approved");
  // edit recorded, version-stamped by applyStaged (first approval → version 1), with coverage ops (no diff: only graph.json's name changed... which IS a graph.json change but no node/edge ops)
  assert.deepEqual(readEdits(join(p, ".pi/graph/records")), [{ ...edit, version: 1, coverage: { addedNodes: [], removedNodes: [], changedNodes: [], addedEdges: [], removedEdges: [] } }]);
  rmSync(p, { recursive: true, force: true });
});

test("applyStaged refuses an invalid staging copy without touching the live layer", () => {
  const p = project();
  seedGraph(p);
  stageCopy(p);
  const gp = join(stagingDir(p), "graph.json");
  const g = JSON.parse(readFileSync(gp, "utf8"));
  g.edges.push({ from: "a", to: "nope", label: "ok" });
  writeFileSync(gp, JSON.stringify(g, null, 2));
  assert.throws(() => applyStaged(p, { id: "e2", date: "d", rootCause: "", change: "", rationale: "", prediction: "" }));
  assert.equal(JSON.parse(readFileSync(join(p, ".pi/graph/nodes/graph.json"), "utf8")).name, "test");
  rmSync(p, { recursive: true, force: true });
});

test("stagedChanges reports added/modified/deleted files", () => {
  const p = project();
  seedGraph(p);
  stageCopy(p);
  assert.deepEqual(stagedChanges(p), []);
  writeFileSync(join(stagingDir(p), "end.ts"), "export function run() { return { output: \"done\" }; }\n");
  writeFileSync(join(stagingDir(p), "new.ts"), "x\n");
  rmSync(join(stagingDir(p), "graph.json"));
  const ch = stagedChanges(p);
  assert.ok(ch.includes("modified end.ts"), ch.join());
  assert.ok(ch.includes("added new.ts"), ch.join());
  assert.ok(ch.includes("deleted graph.json"), ch.join());
  rmSync(p, { recursive: true, force: true });
});
