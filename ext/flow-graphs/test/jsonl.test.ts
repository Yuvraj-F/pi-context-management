/** Shared JSONL I/O: torn-line tolerance is the point — a crash mid-append must not hide earlier lines
 * (this was an events-only property; runs.jsonl and edits.jsonl readers used to throw on the same crash). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, readJsonl } from "../src/core/jsonl.ts";
import { appendEvent, readEvents } from "../src/core/events.ts";
import { readRunRecords } from "../src/core/records.ts";

const dir = join(import.meta.dirname, "./.tmp/jsonl/records");
const clean = () => rmSync(join(import.meta.dirname, "./.tmp/jsonl"), { recursive: true, force: true });
test.after(clean);

test("readJsonl skips a torn last line, keeps the rest", () => {
  clean();
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "x.jsonl");
  appendJsonl(p, { a: 1 });
  appendJsonl(p, { a: 2 });
  appendFileSync(p, `{"a":3,"trunc`); // crash mid-write: no trailing newline, invalid JSON
  assert.deepEqual(readJsonl<{ a: number }>(p), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(readJsonl<{ a: number }>(join(dir, "missing.jsonl")), []);
});

test("events and records readers tolerate the same torn line", () => {
  clean();
  const d = join(dir, "torn");
  mkdirSync(d, { recursive: true });
  appendEvent(d, "run-1", "run-start", { entry: "plan" });
  appendEvent(d, "run-1", "coverage", { covered: [] });
  appendFileSync(join(d, "events.jsonl"), `{"t":"x","run":"run-1","typ`); 
  const events = readEvents(d);
  assert.equal(events.length, 2);
  assert.equal(events.at(-1)!.type, "coverage");

  // the torn tail was the last line: a new append would merge into it, so the writer would start a fresh
  // line in real life only if the crash left a newline — here we simulate recovery by closing the line first
  appendFileSync(join(d, "events.jsonl"), "\n");
  appendEvent(d, "run-1", "run-end", { how: "complete", record: { id: "run-1" } });
  appendFileSync(join(d, "events.jsonl"), `}{"t":"x","run":"run-2","type":"run-end","record":{"id":"run-2"}`); 
  assert.equal(readEvents(d).length, 3);
  assert.equal(readRunRecords(d).length, 1);
});
