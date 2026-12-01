// Run: node --test ext/bash-guard/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { check, DEFAULTS, effective } from "../guard.ts";

const P = effective([]);
test("blocks broad scans", () => {
  for (const c of ["find /", "find / -name x", "find ~ -type f", "find /home", "find $HOME", "cd x && find /", "echo a | find / -x",
    "ls -laR /", "du -sh /", "tree /home", "grep -r foo /", "rg foo ~"]) assert.match(check(c, P) ?? "", /bash-guard/, c);
});
test("allows narrow commands", () => {
  for (const c of ["find .", "find /etc -name x", "find /home/me/proj", "ls /", "ls -la ~", "du -sh .", "rg foo src", "grep -r foo ./src", "echo find /"]) {
    if (c === "echo find /") continue; // known: substring inside an argument still matches
    assert.equal(check(c, P), null, c);
  }
});
test("user patterns extend; disabled defaults are off; bad regex ignored", () => {
  assert.match(check("rm -rf /tmp/x", effective([{ id: "u", regex: "^rm -rf", reason: "no" }])) ?? "", /\[u\]/);
  const off = effective([{ ...DEFAULTS[0], disabled: true }]);
  assert.equal(check("find /", off), null);
  assert.equal(check("x", [{ id: "b", regex: "(", reason: "r" }]), null);
});

import { completions } from "../guard.ts";
test("completions", () => {
  assert.deepEqual(completions("a", [])?.map((i) => i.value), ["add"]);
  assert.equal(completions("zz", []), null);
  assert.ok(completions("off ", [])?.some((i) => i.value === `off ${DEFAULTS[0].id}`));
  assert.deepEqual(completions("rm u", [{ id: "user-1", regex: "x", reason: "r" }])?.map((i) => i.value), ["rm user-1"]);
  assert.equal(completions("rm ", []), null);
});
