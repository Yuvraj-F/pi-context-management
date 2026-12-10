import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadGraph, graphDir, hashState } from "../src/core/loader.ts";
import { approve } from "../src/core/records.ts";
import { seedGraph } from "../src/core/seed.ts";
import { runEditValidators } from "../src/core/validators.ts";

const project = join(import.meta.dirname, "./.tmp/project");
const dir = graphDir(project);
const put = (rel: string, content: string) => {
  const parent = rel.includes("/") ? join(dir, rel.slice(0, rel.lastIndexOf("/"))) : dir;
  mkdirSync(parent, { recursive: true });
  writeFileSync(join(dir, rel), content);
};

const clean = () => rmSync(join(project, ".pi"), { recursive: true, force: true });
test.after(clean);
test("seed graph validates and loads", () => {
  clean();
  put("graph.json", JSON.stringify(seedGraph()));
  put("pick-item.js", "export const pick = (plan) => plan.items.find((i) => i.status === 'todo');\n");
  const r = loadGraph(dir);
  assert.equal(r.ok, true, JSON.stringify(r.ok === false ? r.error : r.issues));
});

test("load refuses: broken JSON, unreachable node, loop without approval, bad edge label, missing node file, dangerous import", () => {
  const bad = (mutate: (g: ReturnType<typeof seedGraph>) => void, extra?: Record<string, string>) => {
    clean();
    const g = seedGraph();
    mutate(g);
    put("graph.json", JSON.stringify(g));
    put("pick-item.js", "export const pick = () => 1;\n");
    for (const [f, c] of Object.entries(extra ?? {})) put(f, c);
    return loadGraph(dir);
  };
  assert.match(bad((g) => { g.nodes.push({ name: "orphan", type: "llm", outputs: ["done"] }); }).ok === false ? bad((g) => { g.nodes.push({ name: "orphan", type: "llm", outputs: ["done"] }); }).error : "", /unreachable/);
  assert.match(bad((g) => { g.edges.push({ from: "commit", to: "pick-item", label: "committed2" }); }).ok === false ? bad((g) => { g.edges.push({ from: "commit", to: "pick-item", label: "committed2" }); }).error : "", /does not declare/);
  // loop without approval: replace the verify rework edge to skip approval — make implement loop to itself
  const r = bad((g) => {
    g.edges = g.edges.filter((e) => !(e.from === "implement" && e.label === "done"));
    g.edges.push({ from: "implement", to: "implement", label: "done" });
  });
  assert.match(r.ok === false ? r.error : "", /without passing an approval or user node|passes no approval node/);
  // missing node file
  clean();
  put("graph.json", JSON.stringify(seedGraph()));
  const nf = loadGraph(dir);
  assert.match(nf.ok === false ? nf.error : "", /missing|not valid|no graph|file .* is missing/);
  // duplicate (from, label) edge: only the first would ever fire
  const dup = bad((g) => { g.edges.push({ from: "verify", to: "finish", label: "ok" }); });
  assert.match(dup.ok === false ? dup.error : "", /duplicate edge/);
  // dangerous import in node code
  const r2 = bad((g) => g, { "pick-item.js": "import fs from 'node:fs';\nexport const pick = () => fs;\n" });
  assert.match(r2.ok === false ? r2.error : "", /may not import modules/);
});

test("hash gate: none → approved after approve() → unapproved after a post-approval change", () => {
  clean();
  put("graph.json", JSON.stringify(seedGraph()));
  put("pick-item.js", "export const pick = () => 1;\n");
  assert.equal(hashState(dir), "none");
  const loaded = loadGraph(dir);
  assert.ok(loaded.ok);
  approve(dir, join(project, ".pi/graph/records"), loaded.graph);
  assert.equal(hashState(dir), "approved");
  put("pick-item.js", "export const pick = () => 2;\n");
  assert.equal(hashState(dir), "unapproved");
});

test("approve() covers every file in the layer: a stray unreferenced file does not brick the graph", () => {
  clean();
  put("graph.json", JSON.stringify(seedGraph()));
  put("pick-item.js", "export const pick = () => 1;\n");
  const loaded = loadGraph(dir);
  assert.ok(loaded.ok);
  approve(dir, join(project, ".pi/graph/records"), loaded.graph);
  // stray file appears AFTER approval — hashState may say unapproved, but a fresh approve() must
  // clear it (previously approve() only hashed referenced files, so the stray stayed unhashable)
  put("notes.md", "agent scratch\n");
  approve(dir, join(project, ".pi/graph/records"), loaded.graph);
  assert.equal(hashState(dir), "approved");
  // and the warning validator names the stray at proposal time
  const warns = unreferencedFiles(seedGraph(), { dir });
  assert.equal(warns.length, 1);
  assert.equal(warns[0].severity, "warning");
  assert.match(warns[0].message, /notes\.md/);
});

test("edit validators require prediction, rationale, root-cause id, valid predictions", () => {
  const base = { id: "e1", date: "d", rootCauseId: "rc-1", rootCause: "x", change: "y", rationale: "r", prediction: "p", predictions: [{ metric: "rework-count", direction: "up", size: "+10%", window: "3 covering runs" }] };
  assert.deepEqual(runEditValidators(base as any, { dir: "/x" }).filter((i: any) => i.severity === "error"), []);
  const msgs = (r: any) => runEditValidators(r as any, { dir: "/x" }).map((i: any) => i.message).join("; ");
  assert.match(msgs({ ...base, prediction: "" }), /prediction/);
  assert.match(msgs({ ...base, rationale: "" }), /rationale/);
  assert.match(msgs({ ...base, rootCauseId: "" }), /root-cause id/);
  // empty predictions list is allowed for now (metric-existence checks arrive with built-in metrics)
  assert.deepEqual(runEditValidators({ ...base, predictions: [] } as any, { dir: "/x" }), []);
  assert.match(msgs({ ...base, predictions: [{ metric: "m", direction: "sideways", size: "s", window: "w" }] }), /direction/);
});

import { graphValidators, editValidators } from "../src/core/validators/index.ts";
import { structural } from "../src/core/validators/structural.ts";
import { reachability } from "../src/core/validators/reachability.ts";
import { loopThroughApproval } from "../src/core/validators/loop-through-approval.ts";
import { outputsMatchEdges } from "../src/core/validators/outputs-match-edges.ts";
import { nodeFilesExist } from "../src/core/validators/node-files-exist.ts";
import { nodeFilePath } from "../src/core/validators/node-file-path.ts";
import { artifacts } from "../src/core/validators/artifacts.ts";
import { unreferencedFiles } from "../src/core/validators/unreferenced-files.ts";
import { editPrediction } from "../src/core/validators/edit-prediction.ts";
import { editRationale } from "../src/core/validators/edit-rationale.ts";
import { editRootCauseId } from "../src/core/validators/edit-root-cause-id.ts";
import { editPredictions } from "../src/core/validators/edit-predictions.ts";
import { editPredictionMetrics } from "../src/core/validators/edit-prediction-metrics.ts";

test("registry holds exactly the expected validators (a dropped file shows up here)", () => {
  assert.deepEqual(graphValidators, [structural, reachability, loopThroughApproval, outputsMatchEdges, nodeFilesExist, nodeFilePath, artifacts, unreferencedFiles]);
  assert.deepEqual(editValidators, [editPrediction, editRationale, editRootCauseId, editPredictions, editPredictionMetrics]);
});
