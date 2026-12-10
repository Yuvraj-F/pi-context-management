/** Adapter wiring (index.ts) against a fake pi: artifacts, response capture, session refs, refused exits. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import adapter from "../index.ts";
import { installSeed } from "../src/core/init.ts";
import { recordsDir } from "../src/core/loader.ts";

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
const inputs: string[] = [];
const answers: string[] = []; // scripted dialog choices; empty → first option
const ctx: any = {
  cwd: project,
  ui: {
    notify: (m: string) => notes.push(m),
    select: async (p: string, opts: string[]) => (selects.push(p), answers.shift() ?? opts[0]),
    input: async (p: string) => (inputs.push(p), "typed"),
    confirm: async () => true,
  },
  sessionManager: { getLeafId: () => entries[entries.length - 1].id, getEntries: () => entries, getSessionFile: () => "/s/session.jsonl" },
};
/** Run the settle boundary like pi: handlers chain `entries`; a node prompt arrives as an appended graph-node entry + continue. */
const settle = async () => {
  let proposed: any[] = [];
  let cont = false;
  for (const h of handlers.get("agent_before_settle") ?? []) {
    const r = await h({ entries: proposed }, ctx);
    if (r?.entries) proposed = r.entries;
    if (r?.continue) cont = true;
  }
  const msgs = proposed.filter((e) => e.type === "custom_message" && e.customType === "graph-node");
  assert.equal(msgs.length > 0, cont, "a delivered node prompt must come with continue:true, and vice versa");
  for (const m of msgs) { sent.push(m.content); entries.push({ id: `m${entries.length}`, type: "custom_message" }); }
};
const nodeDone = (params: any) => tools.get("node_done").execute("id", params, null, null, ctx);
const writeRunStateFile = (v: any) => writeFileSync(join(recordsDir(project), "run-state.json"), JSON.stringify(v));
const readState = () => JSON.parse(readFileSync(join(recordsDir(project), "run-state.json"), "utf8"));

test("seed walk: artifacts, response capture, refused exit, session ref, run record", async () => {
  adapter(pi);
  assert.ok(installSeed(project).ok);
  await commands.get("graph").handler("run", ctx);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /node "plan"/);
  assert.equal(readState().nodeStartLeaf, "e0");
  assert.equal(readState().visits.plan, 1);

  // the node starts with an ask exit; a memory checkpoint exchange follows, then the user's reply and the real work.
  // Text from before the user-side entries must not become the node's response.
  entries.push({ id: "e1", type: "message", message: { role: "user", content: sent[0] } });
  entries.push({ id: "e1a", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Nothing to store — ask only." }] } });
  entries.push({ id: "e1b", type: "custom_message" });
  entries.push({ id: "e2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Plan: do A." }] } });

  // plan-approval needs plan.items: exit refused as a normal tool error
  const refused = await nodeDone({ output: "done", summary: "planned" });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /plan\.items/);
  assert.equal(readState().lastLabel, null); // nothing was recorded
  // an artifact the node does not declare is refused too
  assert.equal((await nodeDone({ output: "done", summary: "x", artifacts: { bogus: 1 } })).isError, true);

  const ok = await nodeDone({ output: "done", summary: "planned", artifacts: { items: ["A", "B"] } });
  assert.notEqual(ok.isError, true);
  assert.equal(readState().artifacts["plan.items"].value[0], "A");
  assert.equal(readState().artifacts["plan.response"].value, "Plan: do A."); // captured, not the summary

  // the user rejects the plan: the plan-feedback dialog shows what the agent said, and the typed reply reaches plan
  answers.push("rejected");
  await settle();
  assert.match(selects[0], /plan\.items = \["A","B"\]/);
  assert.match(inputs[0], /plan said: Plan: do A\./);
  assert.equal(readState().node, "plan");
  assert.match(sent[1], /The user replied \(node "plan-feedback"\): typed/);
  entries.push({ id: "e5", type: "message", message: { role: "assistant", content: "Plan v2." } });
  assert.notEqual((await nodeDone({ output: "done", summary: "planned again", artifacts: { items: ["A", "B"] } })).isError, true);

  // settle: approval shows the plan; pick-item hands out "A"; implement is prompted with it
  await settle();
  assert.match(selects[1], /plan\.items = \["A","B"\]/);
  assert.equal(readState().node, "implement");
  assert.match(sent[2], /pick-item\.item = "A"/);
  const doStep = async (reply: string, params: any) => {
    entries.push({ id: `e${entries.length}`, type: "message", message: { role: "assistant", content: reply } });
    const r = await nodeDone(params);
    assert.notEqual(r.isError, true, JSON.stringify(r));
    await settle();
  };

  // implement → verify: the user sees the agent's report and asks for rework → feedback → implement again
  answers.push("rework");
  await doStep("Built A in a.ts; tests pass.", { output: "done", summary: "impl A" });
  assert.match(selects[2], /implement\.response = "Built A in a\.ts/);
  assert.equal(readState().node, "implement");
  assert.equal(readState().artifacts["feedback.response"].value, "typed");
  assert.match(sent[3], /feedback\.response = "typed"/);
  assert.match(sent[3], /The user replied \(node "feedback"\): typed/);
  assert.equal(readState().visits.implement, 2);

  // second attempt ok → commit → pick-item hands out "B"
  await doStep("Fixed A.", { output: "done", summary: "impl A v2" });
  assert.equal(readState().node, "commit");
  await doStep("Committed A.", { output: "committed", summary: "commit A" });
  assert.equal(readState().node, "implement");
  assert.match(sent[sent.length - 1], /pick-item\.item = "B"/);
  assert.equal(readState().artifacts["pick-item.index"].value, 1);

  await doStep("Built B.", { output: "done", summary: "impl B" });
  await doStep("Committed B.", { output: "committed", summary: "commit B" });
  assert.equal(readState().node, "finish"); // pick-item: no items left
  // reserved ask exit: the answer comes back into the SAME node as a delivered node prompt
  assert.notEqual((await nodeDone({ output: "ask", summary: "which format?" })).isError, true);
  await settle();
  assert.equal(readState().node, "finish");
  assert.match(sent[sent.length - 1], /node "finish"[\s\S]*answered: typed/);
  await doStep("All done.", { output: "done", summary: "finished" });

  // the record rides on the run-end event (no runs.jsonl)
  const endEvents = readEventLog().filter((e: any) => e.type === "run-end" && e.record);
  assert.equal(endEvents.length, 1);
  const trace = endEvents[0].record.trace;
  const plan = trace.find((t: any) => t.node === "plan");
  assert.deepEqual(Object.keys(plan.artifactsOut).sort(), ["plan.items", "plan.response"]);
  assert.equal(plan.artifactsOut["plan.items"].visit, 1);
  assert.equal(plan.session.file, "/s/session.jsonl");
  assert.equal(plan.session.fromId, "e0");
  assert.equal(plan.session.entries, 4);
  // ask/choose consultations do NOT cross an edge (the node stays current); asks are counted from
  // node-ask events instead, steers from mid-node user messages (none in this walk — all replies
  // here went through node/user prompts)
  assert.equal(endEvents[0].record.edgesCrossed.filter((e: any) => e.label === "ask").length, 0);
  assert.equal(endEvents[0].record.asks, 1); // the "which format?" ask
  assert.equal(endEvents[0].record.steers, 0);
  assert.equal(plan.session.toId, "e2");
  const picks = trace.filter((t: any) => t.node === "pick-item");
  assert.equal(picks.length, 3);
  assert.deepEqual(Object.keys(picks[0].artifactsIn), ["plan.items"]);
  assert.deepEqual(picks[1].artifactsOut["pick-item.item"].value, "B");
  assert.equal(trace.filter((t: any) => t.node === "implement").length, 3);
});

const readEventLog = () => readFileSync(join(recordsDir(project), "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const fire = async (name: string, event: any) => { for (const h of handlers.get(name) ?? []) await h(event, ctx); };

test("events: complete run is logged; stopped run keeps its log, interventions are recorded, resume continues", async () => {
  // the first test's run completed: its events end with run-end complete
  const first = readEventLog();
  const firstRun = first[0].run;
  assert.deepEqual(first.filter((e) => e.run === firstRun && e.type === "run-end").map((e) => e.how), ["complete"]);
  assert.ok(first.some((e) => e.run === firstRun && e.type === "node-exit" && e.node === "implement"));
  assert.ok(first.some((e) => e.run === firstRun && e.type === "node-ask" && e.node === "finish"));

  // a second run: stop it mid-node after a user message and a tool error
  sent.length = 0;
  await commands.get("graph").handler("run", ctx);
  assert.equal(sent.length, 1);
  const runId = readState().runId;
  await fire("input", { source: "interactive", text: "that opened the project manager" });
  await fire("input", { source: "extension", text: "node prompt (not a user message)" });
  await fire("tool_result", { isError: true, toolName: "bash", content: [{ type: "text", text: "Command aborted" }] });
  await fire("tool_result", { isError: false, toolName: "bash", content: [] });
  await fire("agent_settled", { aborted: true });
  await commands.get("graph").handler("stop", ctx);
  assert.equal(readEventLog().filter((e) => e.run === runId && e.type === "run-end").at(-1).how, "stopped");
  const interventions = readEventLog().filter((e) => e.run === runId && e.type === "intervention");
  assert.deepEqual(interventions.map((e) => e.kind), ["user-message", "tool-error", "aborted"]);
  assert.equal(interventions[0].node, "plan");
  assert.match(interventions[1].text, /aborted/);

  // resume: the stopped position is restored and the node prompt is sent again
  sent.length = 0;
  await commands.get("graph").handler("resume", ctx);
  assert.equal(readState().runId, runId);
  assert.equal(readState().node, "plan");
  assert.ok(readEventLog().some((e) => e.run === runId && e.type === "run-resume"));
  await new Promise((r) => setTimeout(r, 10)); // drive resolves asynchronously
  assert.equal(sent.length, 1);
  assert.match(sent[0], /node "plan"/);

  // a run left unfinished (never stopped) is marked abandoned when the next run starts
  writeRunStateFile({ ...readState(), node: null });
  await commands.get("graph").handler("run", ctx);
  assert.equal(readEventLog().filter((e) => e.run === runId && e.type === "run-end").at(-1).how, "abandoned");
});

test("graph_reference: names every node type and the improvement methods", async () => {
  const ref = (await tools.get("graph_reference").execute()).content[0].text;
  for (const w of ["llm", "code", "approval", "user", "timeout", "AGENTS.md", "memory", "events.jsonl"]) assert.match(ref, new RegExp(w));
  assert.match(tools.get("graph_edit_propose").description, /graph_reference/);
});
