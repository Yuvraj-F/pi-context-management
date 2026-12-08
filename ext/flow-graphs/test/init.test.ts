import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { installSeed } from "../src/init.ts";
import { graphDir, loadGraph } from "../src/loader.ts";
import { readFileSync } from "node:fs";

const project = join(import.meta.dirname, "../../tmp-test-init");

test.after(() => rmSync(join(project, ".pi"), { recursive: true, force: true }));

test("installSeed: writes graph + node files, records approval, loads as approved", async () => {
  const r = installSeed(project);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.files.sort(), ["commit.js", "graph.json", "pick-item.js"]);
  const loaded = loadGraph(graphDir(project));
  assert.ok(loaded.ok);
  if (!loaded.ok) return;
  assert.equal(loaded.hashState, "approved");
  assert.equal(loaded.graph.name, "flow");
  // node code files satisfy the engine contract (default export run() returning a declared output)
  const pick = await import(`${new URL(`file://${graphDir(project)}/pick-item.js`).href}?v=${Date.now()}`);
  assert.equal((await pick.run({})).output, "complete");
  const commit = await import(`${new URL(`file://${graphDir(project)}/commit.js`).href}?v=${Date.now()}`);
  assert.equal((await commit.run({})).output, "committed");
});

test("installSeed refuses to overwrite an existing layer", () => {
  const r2 = installSeed(project);
  assert.ok(!r2.ok);
  if (r2.ok) return;
  assert.match(r2.error, /refuses to overwrite|already exists/);
});
