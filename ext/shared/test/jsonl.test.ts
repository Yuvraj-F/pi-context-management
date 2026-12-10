/** Shared JSONL I/O: torn-line tolerance is the point — a crash mid-append must not hide earlier lines. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, readJsonl } from "../jsonl.ts";

const dir = join(import.meta.dirname, "tmp-jsonl");
const clean = () => rmSync(dir, { recursive: true, force: true });
test.after(clean);

test("readJsonl skips a torn last line, keeps the rest; missing file is empty", () => {
  clean();
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "x.jsonl");
  appendJsonl(p, { a: 1 });
  appendJsonl(p, { a: 2 });
  appendFileSync(p, `{"a":3,"trunc`); // crash mid-write: no trailing newline, invalid JSON
  assert.deepEqual(readJsonl<{ a: number }>(p), [{ a: 1 }, { a: 2 }]);
  assert.deepEqual(readJsonl<{ a: number }>(join(dir, "missing.jsonl")), []);
  assert.deepEqual(readJsonl(join(dir, "a-directory.jsonl")), []); // stat wrong type → treated as missing
  clean();
});
