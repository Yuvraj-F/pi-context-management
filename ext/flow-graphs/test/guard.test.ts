import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { blockedDirs, changed, graphPathReason, guardActive, guardDirs, restore, snap } from "../src/adapter/guard.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "fg-guard-"));

test("guardActive/guardDirs: active only once the graph layer exists", () => {
  const p = tmp();
  assert.equal(guardActive(p), false);
  mkdirSync(join(p, ".pi/graph/nodes"), { recursive: true });
  assert.equal(guardActive(p), true);
  assert.deepEqual(guardDirs(p), [join(p, ".pi/graph/nodes")]);
  assert.deepEqual(blockedDirs(p), [join(p, ".pi/graph/nodes"), join(p, ".pi/graph/records")]);
  rmSync(p, { recursive: true, force: true });
});

test("records dir is extension-owned: bash mutations there are NOT reverted", () => {
  const p = tmp();
  const rec = join(p, ".pi/graph/records");
  mkdirSync(rec, { recursive: true });
  writeFileSync(join(rec, "events.jsonl"), "{\"a\":1}\n");
  const before = guardDirs(p).map(snap); // what index.ts snapshots per bash call (nodes only)
  appendFileSync(join(rec, "events.jsonl"), "{\"b\":2}\n"); // simulates the extension appending mid-run
  const notes = before.map((s, i) => restore(guardDirs(p)[i], s)).flat();
  assert.deepEqual(notes, []); // nothing reverted
  assert.match(readFileSync(join(rec, "events.jsonl"), "utf8"), /\{"b":2\}/);
  rmSync(p, { recursive: true, force: true });
});

test("graphPathReason: blocks write/edit into guarded dirs, not elsewhere, not reads", () => {
  const p = tmp();
  mkdirSync(join(p, ".pi/graph/nodes"), { recursive: true });
  assert.ok(graphPathReason(p, join(p, ".pi/graph/nodes/graph.json")));
  assert.ok(graphPathReason(p, join(p, ".pi/graph/nodes/nodes/a.ts")));
  assert.ok(graphPathReason(p, join(p, ".pi/graph/records/approved-hashes.json")));
  assert.ok(graphPathReason(p, "@" + join(p, ".pi/graph/nodes/graph.json"))); // @-prefixed read form
  assert.equal(graphPathReason(p, join(p, "src/other.ts")), null);
  assert.equal(graphPathReason(p, join(p, ".pi/graph/nodesX/graph.json")), null); // prefix, not dir
  rmSync(p, { recursive: true, force: true });
});

test("snap/changed/restore: revert modifications, additions, deletions, created dir", () => {
  const p = tmp();
  const dir = join(p, ".pi/graph/nodes");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "graph.json"), '{"a":1}');
  writeFileSync(join(dir, "n.ts"), "export const x = 1;");
  const before = snap(dir);
  assert.ok(before);
  assert.ok(!changed(before, snap(dir)!));

  // modify
  writeFileSync(join(dir, "graph.json"), '{"a":2}');
  let notes = restore(dir, before);
  assert.deepEqual(notes, ["restored modified graph.json"]);
  assert.equal(readFileSync(join(dir, "graph.json"), "utf8"), '{"a":1}');

  // add
  writeFileSync(join(dir, "extra.ts"), "x");
  notes = restore(dir, before);
  assert.deepEqual(notes, ["removed added file extra.ts"]);
  assert.ok(!existsSync(join(dir, "extra.ts")));

  // delete
  rmSync(join(dir, "n.ts"));
  notes = restore(dir, before);
  assert.deepEqual(notes, ["restored deleted n.ts"]);
  assert.equal(readFileSync(join(dir, "n.ts"), "utf8"), "export const x = 1;");

  // dir removed entirely
  rmSync(dir, { recursive: true });
  notes = restore(dir, before);
  assert.deepEqual(notes, ["restored deleted graph.json", "restored deleted n.ts"]);
  assert.equal(readFileSync(join(dir, "graph.json"), "utf8"), '{"a":1}');

  // dir created by the command (before === null)
  rmSync(dir, { recursive: true });
  mkdirSync(dir, { recursive: true });
  notes = restore(dir, null);
  assert.deepEqual(notes, ["removed created directory " + dir]);
  assert.ok(!existsSync(dir));

  rmSync(p, { recursive: true, force: true });
});

test("snap: missing dir snapshots as null; restore(null) removes it", () => {
  const p = tmp();
  const dir = join(p, ".pi/graph/records");
  assert.equal(snap(dir), null);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "x.json"), "1");
  const notes = restore(dir, null);
  assert.equal(notes.length, 1);
  assert.ok(!existsSync(dir));
  rmSync(p, { recursive: true, force: true });
});
