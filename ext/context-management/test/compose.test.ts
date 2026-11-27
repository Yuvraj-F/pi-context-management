// context-management only composes the standalones. Run: node --test ext/context-management/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakePi } from "../../memory/test/helpers.ts";
import contextManagement from "../index.ts";

test("registers memory (tools + /memory, /backlog), thinker (/think) and workspace (/workspace) together", () => {
  const h = fakePi();
  contextManagement(h.pi);
  assert.deepEqual([...h.tools.keys()].sort(), ["memory_add", "memory_edit", "memory_fact", "memory_search", "memory_task"]);
  for (const c of ["memory", "backlog", "think", "workspace"]) assert.ok(h.commands.has(c), c);
  // both extensions hook before_agent_start / session_start / turn_end
  for (const e of ["session_start", "before_agent_start", "turn_end", "tool_call"]) assert.ok(h.handlers.has(e), e);
});
