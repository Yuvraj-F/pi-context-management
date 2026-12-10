import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { installSeed } from "../src/core/init.ts";
import { graphDir, loadGraph } from "../src/core/loader.ts";
import { readFileSync } from "node:fs";

const project = join(import.meta.dirname, "./.tmp/init");

test.after(() => rmSync(join(project, ".pi"), { recursive: true, force: true }));

test("installSeed: writes graph + node files, records approval, loads as approved", async () => {
  const r = installSeed(project);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.files.sort(), ["graph.json", "pick-item.js"]);
  const loaded = loadGraph(graphDir(project));
  assert.ok(loaded.ok);
  if (!loaded.ok) return;
  assert.equal(loaded.hashState, "approved");
  assert.equal(loaded.graph.name, "flow");
  // node code files satisfy the engine contract (default export run() returning a declared output)
  const pick = await import(`${new URL(`file://${graphDir(project)}/pick-item.js`).href}?v=${Date.now()}`);
  const items = { "plan.items": { value: ["a", "b"], step: 1, visit: 1 } };
  const first = await pick.run({ inputs: items, state: {} });
  assert.equal(first.output, "item");
  assert.deepEqual(first.artifacts, { item: "a", index: 0 });
  const second = await pick.run({ inputs: items, state: { artifacts: { "pick-item.index": { value: 0, step: 5, visit: 1 } } } });
  assert.deepEqual(second.artifacts, { item: "b", index: 1 });
  assert.equal((await pick.run({ inputs: items, state: { artifacts: { "pick-item.index": { value: 1, step: 9, visit: 2 } } } })).output, "complete");
});

test("installSeed refuses to overwrite an existing layer", () => {
  const r2 = installSeed(project);
  assert.ok(!r2.ok);
  if (r2.ok) return;
  assert.match(r2.error, /refuses to overwrite|already exists/);
});
