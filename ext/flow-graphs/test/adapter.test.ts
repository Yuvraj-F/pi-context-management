/** Adapter wiring (index.ts) against a fake pi: artifacts, response capture, session refs, refused exits. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import adapter from "../index.ts";
import { installSeed } from "../src/init.ts";
import { recordsDir } from "../src/loader.ts";

const scratch = join(import.meta.dirname, "../../../tmp");
mkdirSync(scratch, { recursive: true });
const project = mkdtempSync(join(scratch, "adapter-"));
test.after(() => rmSync(project, { recursive: true, force: true }));

const tools = new Map<string, any>();
const handlers = new Map<string, Array<(e: any, c: any) => any>>();
const commands = new Map<string, any>();
const sent: string[] = [];
const pi: any = {
  on: (n: string, h: any) => handlers.set(n, [...(handlers.get(n) ?? []), h]),
  registerTool: (t: any) => tools.set(t.name, t),
  registerCommand: (n: string, c: any) => commands.set(n, c),
  sendUserMessage: (m: string) => sent.push(m),
};
const entries: any[] = [{ id: "e0", type: "message", message: { role: "user", content: "hi" } }];
const notes: string[] = [];
const selects: string[] = [];
const ctx: any = {
  cwd: project,
  ui: {
    notify: (m: string) => notes.push(m),
    select: async (p: string, opts: string[]) => (selects.push(p), opts[0]),
    input: async () => "typed",
    confirm: async () => true,
  },
  sessionManager: { getLeafId: () => entries[entries.length - 1].id, getEntries: () => entries, getSessionFile: () => "/s/session.jsonl" },
};
const settle = async () => { for (const h of handlers.get("agent_before_settle") ?? []) await h({}, ctx); };
const nodeDone = (params: any) => tools.get("node_done").execute("id", params, null, null, ctx);
const readState = () => JSON.parse(readFileSync(join(recordsDir(project), "run-state.json"), "utf8"));

test("seed walk: artifacts, response capture, refused exit, session ref, run record", async () => {
  adapter(pi);
  assert.ok(installSeed(project).ok);
  await commands.get("graph").handler("run", ctx);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /node "plan"/);
  assert.equal(readState().nodeStartLeaf, "e0");
  assert.equal(readState().visits.plan, 1);

  // the agent works: an assistant message with text lands in the session after the node started
  entries.push({ id: "e1", type: "message", message: { role: "user", content: sent[0] } });
  entries.push({ id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Plan: do A." }] } });

  // plan-approval needs plan.items: exit refused as a normal tool error
  const refused = await nodeDone({ output: "done", summary: "planned" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /plan\.items/);
  assert.equal(readState().lastLabel, null); // nothing was recorded
  // an artifact the node does not declare is refused too
  assert.equal((await nodeDone({ output: "done", summary: "x", artifacts: { bogus: 1 } })).isError, true);

  const ok = await nodeDone({ output: "done", summary: "planned", artifacts: { items: ["A"] } });
  assert.notEqual(ok.isError, true);
  assert.equal(readState().artifacts["plan.items"].value[0], "A");
  assert.equal(readState().artifacts["plan.response"].value, "Plan: do A."); // captured, not the summary

  // settle: approval (first option "approved" shows the plan), pick-item stub → complete, finish llm node
  await settle();
  assert.match(selects[0], /plan\.items = \["A"\]/);
  assert.equal(readState().node, "finish");
  assert.equal(sent.length, 2);
  entries.push({ id: "e3", type: "message", message: { role: "assistant", content: "All done." } });
  assert.notEqual((await nodeDone({ output: "done", summary: "finished" })).isError, true);
  await settle();

  const runs = readFileSync(join(recordsDir(project), "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(runs.length, 1);
  const trace = runs[0].trace;
  const plan = trace.find((t: any) => t.node === "plan");
  assert.deepEqual(Object.keys(plan.artifactsOut).sort(), ["plan.items", "plan.response"]);
  assert.equal(plan.artifactsOut["plan.items"].visit, 1);
  assert.equal(plan.session.file, "/s/session.jsonl");
  assert.equal(plan.session.fromId, "e0");
  assert.equal(plan.session.entries, 2);
  assert.equal(plan.session.toId, "e2");
  assert.deepEqual(Object.keys(trace.find((t: any) => t.node === "pick-item").artifactsIn), ["plan.items"]);
  const fin = trace.find((t: any) => t.node === "finish");
  assert.equal(fin.session.fromId, "e2");
});
