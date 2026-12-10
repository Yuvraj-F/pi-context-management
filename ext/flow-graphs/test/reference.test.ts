/** Doc tests: the generated capability reference cannot silently drift from the schema and scan rules.
 * If a NodeDef field, node type, artifact cap or scan rule is added/renamed and the reference doesn't
 * describe it, these tests fail. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildGraphReference, COMMON_NODE_FIELDS, NODE_TYPE_INFO, nodeTypesSection, PER_TYPE_FIELDS } from "../src/core/reference-gen.ts";
import { GRAPH_REFERENCE } from "../src/core/reference.ts";
import { SCAN_RULE_LABELS } from "../src/core/scan.ts";
import { ARTIFACT_CAP, MAX_ARTIFACT_BYTES } from "../src/core/artifacts.ts";

const typesSrc = readFileSync(join(import.meta.dirname, "../src/core/types.ts"), "utf8");

/** Field names declared on the NodeDef interface, parsed from the source (the schema isn't runtime data). */
const nodeDefFields = (): string[] => {
  const block = typesSrc.match(/export interface NodeDef \{[\s\S]*?\n\}/)![0];
  return [...block.matchAll(/^\s{2}(\w+)\???:/gm)].map((m) => m[1]);
};

const nodeTypeUnion = (): string[] => {
  const m = typesSrc.match(/export type NodeType = ([^;]+);/)![1];
  return [...m.matchAll(/"(\w+)"/g)].map((x) => x[1]);
};

test("reference re-export stays intact (index.ts imports from reference.ts)", () => {
  assert.equal(GRAPH_REFERENCE, buildGraphReference());
  assert.ok(GRAPH_REFERENCE.includes("How you can improve how you work"));
});

test("every NodeDef field is described in the reference", () => {
  const ref = GRAPH_REFERENCE;
  for (const f of nodeDefFields()) {
    if (f === "name" || f === "type") continue; // structural, shown in the graph.json line
    assert.ok(ref.includes(f), `NodeDef field "${f}" is not mentioned in the reference — update reference-gen.ts`);
  }
});

test("the generated fields tables only name real NodeDef fields", () => {
  const real = new Set(nodeDefFields());
  for (const [f] of COMMON_NODE_FIELDS) assert.ok(real.has(f), `COMMON_NODE_FIELDS lists unknown field "${f}"`);
  for (const fields of Object.values(PER_TYPE_FIELDS)) for (const [f] of fields ?? []) assert.ok(real.has(f), `PER_TYPE_FIELDS lists unknown field "${f}"`);
});

test("every node type in the union gets a section", () => {
  const section = nodeTypesSection();
  for (const t of nodeTypeUnion()) {
    assert.ok(NODE_TYPE_INFO[t as keyof typeof NODE_TYPE_INFO], `no NODE_TYPE_INFO entry for "${t}"`);
    assert.ok(section.includes(`- ${t}:`), `node type "${t}" missing from the generated section`);
  }
});

test("artifact caps in the reference match the constants", () => {
  assert.ok(GRAPH_REFERENCE.includes(`Max ${MAX_ARTIFACT_BYTES} bytes`), "artifact byte cap stale");
  assert.ok(GRAPH_REFERENCE.includes(`truncated at ${ARTIFACT_CAP} characters`), "inject cap stale");
});

test("scan rules in the reference match src/scan.ts by construction", () => {
  const section = nodeTypesSection();
  for (const label of SCAN_RULE_LABELS) assert.ok(section.includes(label), `scan rule "${label}" missing from the reference`);
});

test("unimplemented fields and reserved exits are documented", () => {
  assert.ok(GRAPH_REFERENCE.includes("timeout"), "reference must keep saying timeout does not exist");
  assert.ok(GRAPH_REFERENCE.includes("stored but NOT applied"), "model override must be marked unimplemented");
  assert.ok(GRAPH_REFERENCE.includes("REJECTED"), "non-default context must be marked rejected");
  assert.ok(GRAPH_REFERENCE.includes('"ask"') && GRAPH_REFERENCE.includes('"choose"'), "reserved exits missing");
});
