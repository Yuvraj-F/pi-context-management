// Graph checks, plan format and operations. Run: node --test ext/flow/test/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkGraph, findCycle, mermaid, ready } from "../src/graph.ts";
import { addItem, anchorOf, newPlan, parsePlan, removeItem, renderPlan, updateItem, validatePlan, type Plan } from "../src/plan.ts";
import { applyPlanOp, loadPlan } from "../src/planfile.ts";
import { put, tmpProject } from "../../memory/test/helpers.ts";

const SPEC = "# Spec\n\n## Requirements\n\n1. a thing\n\n## Out of scope\n\nnothing\n";
const must = (r: { plan: Plan } | { error: string }): Plan => {
  assert.ok("plan" in r, "error" in r ? r.error : "");
  return r.plan;
};

test("graph: unknown, self, forward dependencies and cycles are reported", () => {
  assert.deepEqual(checkGraph([{ id: "A", deps: [] }, { id: "B", deps: ["A"] }]), []);
  const p = checkGraph([{ id: "A", deps: ["B"] }, { id: "B", deps: [] }, { id: "C", deps: ["C", "Z"] }]);
  assert.ok(p.some((x) => /A depends on B, which comes later/.test(x)));
  assert.ok(p.some((x) => /C depends on itself/.test(x)));
  assert.ok(p.some((x) => /unknown item Z/.test(x)));
  assert.deepEqual(findCycle([{ id: "A", deps: ["B"] }, { id: "B", deps: ["C"] }, { id: "C", deps: ["A"] }]), ["A", "B", "C", "A"]);
  assert.equal(findCycle([{ id: "A", deps: [] }, { id: "B", deps: ["A"] }]), null);
  assert.ok(checkGraph([{ id: "A", deps: ["B"] }, { id: "B", deps: ["A"] }]).some((x) => /cycle/.test(x)));
});

test("graph: ready() and mermaid()", () => {
  const n = [{ id: "WI-1", deps: [] }, { id: "WI-2", deps: ["WI-1"] }, { id: "WI-3", deps: ["WI-1"] }];
  assert.deepEqual(ready(n, new Set()), ["WI-1"]);
  assert.deepEqual(ready(n, new Set(["WI-1"])), ["WI-2", "WI-3"]);
  assert.match(mermaid(n.map((x) => ({ ...x, title: 't"x' }))), /flowchart TD\n  WI_1\["WI-1: t'x"\]\n  WI_2\["WI-2: t'x"\]\n  WI_1 --> WI-2|WI_1 --> WI_2/);
});

test("plan: render → parse round-trips (title, intro, items, deps, spec, body)", () => {
  let p = newPlan("Ship it");
  p.intro = "Some intro.";
  p = must(addItem(p, { title: "first", body: "do a\n\nthen b" }));
  p = must(addItem(p, { title: "second", deps: ["WI-1"], spec: "spec.md#requirements" }));
  const text = renderPlan(p);
  const r = parsePlan(text);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.plan, p);
  assert.match(text, /## WI-2 second\nstatus: todo\ndeps: WI-1\nspec: spec\.md#requirements\n/);
});

test("plan: parse reports bad headings and statuses", () => {
  const r = parsePlan("# Plan: x\n\n## not an item\ntext\n\n## WI-1 ok\nstatus: nonsense\n");
  assert.ok(r.errors.some((e) => /bad item heading/.test(e)));
  assert.ok(r.errors.some((e) => /invalid status/.test(e)));
});

test("plan: validation — spec references, one active item, active needs finished deps", () => {
  let p = must(addItem(newPlan("t"), { title: "a", spec: "spec.md#requirements" }));
  assert.deepEqual(validatePlan(p, SPEC), []);
  assert.ok(validatePlan(p, null).some((x) => /does not exist yet/.test(x)));
  p = must(updateItem(p, "WI-1", { spec: "spec.md#nope" }));
  assert.ok(validatePlan(p, SPEC).some((x) => /no heading "nope"/.test(x)));
  p = must(updateItem(p, "WI-1", { spec: "docs.md" }));
  assert.ok(validatePlan(p, SPEC).some((x) => /must be "spec\.md"/.test(x)));
  let q = must(addItem(newPlan("t"), { title: "a" }));
  q = must(addItem(q, { title: "b", deps: ["WI-1"] }));
  q = must(updateItem(q, "WI-2", { status: "active" }));
  assert.ok(validatePlan(q, SPEC).some((x) => /WI-2 is active but depends on unfinished WI-1/.test(x)));
  assert.equal(anchorOf("Out of scope!"), "out-of-scope");
});

test("plan: status moves are checked; done is final; one active at a time", () => {
  let p = must(addItem(newPlan("t"), { title: "a" }));
  p = must(addItem(p, { title: "b" }));
  p = must(updateItem(p, "WI-1", { status: "active" }));
  assert.ok(validatePlan(must(updateItem(p, "WI-2", { status: "active" })), null).some((x) => /more than one active/.test(x)));
  p = must(updateItem(p, "WI-1", { status: "done" }));
  assert.match((updateItem(p, "WI-1", { status: "todo" }) as { error: string }).error, /done and final/);
  assert.match((updateItem(p, "WI-2", { status: "done" }) as { error: string }).error, /cannot go todo → done/);
  assert.match((removeItem(p, "WI-1") as { error: string }).error, /done and cannot be removed/);
});

test("plan: remove refuses items others depend on; unknown ids and bad titles are errors", () => {
  let p = must(addItem(newPlan("t"), { title: "a" }));
  p = must(addItem(p, { title: "b", deps: ["WI-1"] }));
  assert.match((removeItem(p, "WI-1") as { error: string }).error, /dependency of WI-2/);
  assert.equal(must(removeItem(p, "WI-2")).items.length, 1);
  assert.match((updateItem(p, "WI-9", {}) as { error: string }).error, /no item WI-9/);
  assert.ok("error" in addItem(p, { title: "two\nlines" }));
  assert.equal(must(addItem(must(removeItem(p, "WI-2")), { title: "c" })).items[1].id, "WI-2"); // ids reuse only above the max
});

test("planfile: valid ops are written atomically and audited; invalid ones change nothing", () => {
  const dir = tmpProject();
  put(dir, { "spec.md": SPEC });
  const ok = applyPlanOp(dir, "Task", "plan_add", { title: "a" }, (p) => addItem(p, { title: "a", spec: "spec.md#requirements" }));
  assert.equal(ok.ok, true, ok.message);
  const before = readFileSync(join(dir, "plan.md"), "utf8");
  const bad = applyPlanOp(dir, "Task", "plan_add", { title: "b" }, (p) => addItem(p, { title: "b", deps: ["WI-7"] }));
  assert.equal(bad.ok, false);
  assert.match(bad.message, /unknown item WI-7/);
  assert.equal(readFileSync(join(dir, "plan.md"), "utf8"), before);
  const noSpec = applyPlanOp(dir, "Task", "plan_add", { title: "c" }, (p) => addItem(p, { title: "c", spec: "spec.md#missing-heading" }));
  assert.equal(noSpec.ok, false);
  const log = readFileSync(join(dir, "plan-audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => l.ok), [true, false, false]);
  assert.equal(loadPlan(dir, "x").plan.items.length, 1);
});

// ---- verify field ----
import { addItem as _addItem, updateItem as _updateItem, verifyProblems } from "../src/plan.ts";

test("verify: free text — only format is linted (empty, multi-line, over-long); any description is fine", () => {
  for (const bad of ["", "   ", "a\nb"]) assert.ok(verifyProblems(bad).length > 0, `should reject: "${bad}"`);
  assert.ok(verifyProblems("x".repeat(301)).length > 0);
  for (const good of ["node --test test/a.test.ts", "npm test || true", "echo ok", "the user reads notes.md and confirms the tone", "review: compare with the mockup", "none needed: docs-only change, spelling checked by grep", null]) {
    assert.deepEqual(verifyProblems(good as string | null), [], `should accept: ${good}`);
  }
});

test("verify: round-trips through plan.md, add/update, and is validated on every change", () => {
  let r = _addItem(newPlan("T"), { title: "one", verify: "node --test a.test.ts" });
  assert.ok("plan" in r);
  const p = (r as { plan: any }).plan;
  assert.equal(p.items[0].verify, "node --test a.test.ts");
  const again = parsePlan(renderPlan(p));
  assert.deepEqual(again.errors, []);
  assert.equal(again.plan.items[0].verify, "node --test a.test.ts");
  assert.equal(_updateItem(p, "WI-1", { verify: "-" }) && ((_updateItem(p, "WI-1", { verify: "-" }) as any).plan.items[0].verify), null);
  const free = _updateItem(p, "WI-1", { verify: "the user will test it manually" }) as any;
  assert.ok("plan" in free && free.plan.items[0].verify === "the user will test it manually");
  assert.deepEqual(validatePlan(free.plan, null).filter((x) => /verify/.test(x)), []); // free text passes validation
  // old plan files without a verify line still parse
  assert.equal(parsePlan("# Plan: t\n\n## WI-1 x\nstatus: todo\ndeps: -\nspec: -\n\nbody\n").plan.items[0].verify, null);
});
