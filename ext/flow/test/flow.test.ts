// Engine transitions, tools, lock-down and extension wiring. Run: node --test ext/flow/test/
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ensureStore } from "../../memory/src/init.ts";
import { storeRootOf } from "../../memory/src/store.ts";
import { fakePi, put, tmpProject } from "../../memory/test/helpers.ts";
import flow from "../index.ts";
import { MAX_RETRIES, bumpRetry, nextAction, pause, askReply, recordAnswer, recordApproval, recordReply, resume, stageDone, start, toConversation } from "../src/engine.ts";
import { flowBashReason, flowPathReason } from "../src/lockdown.ts";
import { readState } from "../src/state.ts";
import { slugify, titleOf } from "../src/task.ts";
import { createTools } from "../src/tools.ts";

const SPEC = "# Spec\n\n## Requirements\n\n1. the system does a useful thing that can be verified\n";

test("engine: stage_done — validation, question, approval request; both flags is an error", () => {
  const a = start("t", "work/t");
  assert.equal(stageDone(a, { done: true, needs_user_input: true }, []).isError, true);
  assert.equal(stageDone(a, { needs_user_input: true }, []).isError, true); // no question
  const q = stageDone(a, { needs_user_input: true, question: " which db? " }, []);
  assert.equal(q.flow.pendingQuestion, "which db?");
  assert.equal(q.terminate, true);
  assert.equal(stageDone(a, { done: true }, []).isError, true); // no summary
  const bad = stageDone(a, { done: true, summary: "s" }, ["spec.md is missing"]);
  assert.equal(bad.isError, true);
  assert.match(bad.text, /- spec\.md is missing/);
  assert.equal(bad.flow.phase, "working");
  const ok = stageDone(a, { done: true, summary: "spec + 3 items" }, []);
  assert.equal(ok.flow.phase, "awaiting_approval");
  assert.equal(ok.terminate, true);
  const note = stageDone(a, { done: false, needs_user_input: false }, []);
  assert.equal(note.isError, false);
  assert.equal(note.terminate, false);
});

test("engine: nextAction routes ask → approve → continue → pause; conversation waits", () => {
  let a = start("t", "work/t");
  assert.equal(nextAction(a).kind, "continue");
  assert.equal(nextAction({ ...a, pendingQuestion: "q?" }).kind, "ask");
  assert.equal(nextAction({ ...a, phase: "awaiting_approval", summary: "s" }).kind, "approve");
  for (let i = 0; i < MAX_RETRIES; i++) a = bumpRetry(a);
  assert.equal(nextAction(a).kind, "pause");
  assert.equal(nextAction(toConversation(start("t", "d"))).kind, "none");
  assert.equal(nextAction(pause(start("t", "d"))).kind, "none");
  assert.equal(nextAction({ ...start("t", "d"), phase: "approved" }).kind, "none");
  // a pending question beats conversation mode
  assert.equal(nextAction({ ...toConversation(start("t", "d")), pendingQuestion: "q" }).kind, "ask");
});

test("engine: answers and approval verdicts update the state", () => {
  let a = { ...start("t", "d"), pendingQuestion: "which db?" };
  a = recordAnswer(a, "sqlite");
  assert.deepEqual(a.answers, [{ q: "which db?", a: "sqlite" }]);
  assert.equal(a.pendingQuestion, null);
  const asked = askReply({ ...a, phase: "awaiting_approval", summary: "s" }, "what should change?");
  assert.equal(asked.phase, "awaiting_reply");
  assert.equal(nextAction(asked).kind, "none"); // waits for the user's typed reply
  const rej = recordReply(asked, "needs tests");
  assert.equal(rej.phase, "working");
  assert.equal(rej.pendingQuestion, null);
  assert.deepEqual(rej.feedback, ["needs tests"]);
  assert.equal(recordApproval(a, true).phase, "approved");
  assert.equal(resume(pause(a)).mode, "auto");
  assert.equal(toConversation(pause(a)).phase, "working");
});

test("task helpers: slugify and titleOf", () => {
  assert.equal(slugify("Add a CLI flag --verbose to the parser!"), "add-a-cli-flag-verbose-to-the-parser");
  assert.ok(slugify("x ".repeat(60)).length <= 40);
  assert.equal(slugify("!!!"), "effort");
  assert.equal(titleOf("Build the thing. Then more."), "Build the thing.");
});

test("lock-down: plan.md, its audit and .pi/flow are protected; other files and reads are not", () => {
  const cwd = "/proj";
  for (const p of ["work/t/plan.md", "work/t/plan-audit.jsonl", ".pi/flow/state.json", "/proj/work/t/plan.md"]) assert.match(flowPathReason(cwd, "write", p) ?? "", /flow tools/, p);
  assert.match(flowPathReason(cwd, "edit", "work/t/plan.md") ?? "", /flow tools/);
  for (const p of ["work/t/spec.md", "work/t/README.md", "src/plan.md", "work/t/sub/plan.md"]) assert.equal(flowPathReason(cwd, "write", p), null, p);
  assert.equal(flowPathReason(cwd, "read", "work/t/plan.md"), null);
  assert.match(flowBashReason("echo x >> work/t/plan.md") ?? "", /flow tools/);
  assert.match(flowBashReason("rm -f .pi/flow/state.json") ?? "", /flow tools/);
  assert.equal(flowBashReason("cat work/t/plan.md"), null);
  assert.equal(flowBashReason("git add work/t/plan.md"), null);
});

const ctxOf = (cwd: string, ui: Partial<Record<"input" | "confirm" | "notify", (...a: any[]) => any>> = {}) => ({ cwd, ui: { notify() {}, input: async () => undefined, confirm: async () => true, ...ui } });
const sectionsOf = async (h: ReturnType<typeof fakePi>, cwd: string) => {
  const sections: Record<string, string | undefined> = {};
  await h.fire("before_agent_start", { systemPromptOptions: { sections }, messageType: "user", prompt: "x" }, ctxOf(cwd));
  return sections;
};
const tool = (h: ReturnType<typeof fakePi>, name: string, params: any, cwd: string): Promise<any> => h.tools.get(name).execute("1", params, undefined, undefined, { cwd });

const started = async (withMemory = false) => {
  const cwd = tmpProject();
  if (withMemory) ensureStore(storeRootOf(cwd));
  const h = fakePi();
  flow(h.pi);
  const notes: string[] = [];
  const ctx = ctxOf(cwd, { notify: (t: string) => void notes.push(t) });
  await h.fire("session_start", {}, ctx);
  await h.commands.get("flow").handler("plan Add a verbose flag to the CLI parser", ctx);
  return { cwd, h, notes, ctx, dir: join(cwd, "work/add-a-verbose-flag-to-the-cli-parser") };
};

test("/flow plan: creates work/<slug>/ + README, state, kicks off a run; tools and stage context appear", async () => {
  const { cwd, h, notes, dir } = await started();
  assert.ok(existsSync(join(dir, "README.md")));
  assert.match(readFileSync(join(dir, "README.md"), "utf8"), /^# Add a verbose flag to the CLI parser/);
  assert.equal(readState(cwd).active?.phase, "working");
  assert.match(notes[0], /started work\/add-a-verbose-flag/);
  assert.match(notes[0], /memory not active/);
  assert.equal(h.sentUser.length, 1);
  for (const t of ["stage_done", "plan_add"]) assert.ok(h.active().includes(t), t);
  const s = await sectionsOf(h, cwd);
  assert.match(s.flow ?? "", /## Flow: plan stage — task work\/add-a-verbose/);
  assert.match(s.flow ?? "", /### Spec[^\n]*\n\(not written yet\)/);
  assert.match(s.flow ?? "", /\(no work items yet\)/);
  // a second /flow plan is refused while one is in progress
  await h.commands.get("flow").handler("plan another goal here", ctxOf(cwd, { notify: (t: string) => void notes.push(t) }));
  assert.match(notes.at(-1)!, /already in progress/);
});

test("/flow plan registers the effort as an active memory task when memory is on", async () => {
  const { cwd, notes } = await started(true);
  assert.match(notes[0], /registered as memory task "add-a-verbose-flag-to-the-cli-parser"/);
  const overview = readFileSync(join(storeRootOf(cwd), "tasks/add-a-verbose-flag-to-the-cli-parser/overview.md"), "utf8");
  assert.match(overview, /status: active/);
  assert.match(overview, /Managed by the flow in work\/add-a-verbose-flag-to-the-cli-parser\//);
});

test("tools: plan_add rejects bad deps, accepts good ones; stage_done enforces spec + plan", async () => {
  const { cwd, h, dir } = await started();
  const bad = await tool(h, "stage_done", { done: true, needs_user_input: false, summary: "all done" }, cwd);
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /spec\.md is missing/);
  assert.match(bad.content[0].text, /plan\.md does not exist/);

  const early = await tool(h, "plan_add", { title: "first", spec: "spec.md#requirements" }, cwd);
  assert.equal(early.isError, true); // spec must exist first
  put(dir, { "spec.md": SPEC });
  const a = await tool(h, "plan_add", { title: "first", spec: "spec.md#requirements", verify: "node --test test/first.test.ts" }, cwd);
  assert.equal(a.isError, undefined, a.content[0].text);
  const b = await tool(h, "plan_add", { title: "second", deps: ["WI-1"] }, cwd);
  assert.match(b.content[0].text, /WI-2 \[todo\] second \(after WI-1\)/);
  const free = await tool(h, "plan_add", { title: "lazy", verify: "the user eyeballs the output" }, cwd);
  assert.equal(free.isError, undefined, free.content[0].text); // verify is free text; nothing is rejected
  const noVerify = await tool(h, "stage_done", { done: true, needs_user_input: false, summary: "x" }, cwd);
  assert.ok(!noVerify.isError, noVerify.content[0].text); // a missing verify no longer blocks the stage
  await tool(h, "plan_update", { id: "WI-2", verify: "user compares with the mockup" }, cwd);
  assert.match(readFileSync(join(dir, "plan.md"), "utf8"), /^# Plan: Add a verbose flag to the CLI parser\n/); // title from the README
  const worse = await tool(h, "plan_add", { title: "third", deps: ["WI-9"] }, cwd);
  assert.equal(worse.isError, true);
  assert.match(worse.content[0].text, /unknown item WI-9/);

  const ok = await tool(h, "stage_done", { done: true, needs_user_input: false, summary: "spec + 2 items" }, cwd);
  assert.ok(!ok.isError, ok.content[0].text);
  assert.equal(ok.terminate, true);
  assert.equal(readState(cwd).active?.phase, "awaiting_approval");
});

test("settle: a question is posted (no dialog); the user's next normal message is the answer and the run restarts with it", async () => {
  const { cwd, h } = await started();
  await tool(h, "stage_done", { done: false, needs_user_input: true, question: "Which parser library?" }, cwd);
  assert.equal(readState(cwd).active?.pendingQuestion, "Which parser library?");
  let dialogs = 0;
  const dlg = async () => (dialogs++, undefined);
  const r = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd, { input: dlg, confirm: dlg }));
  assert.equal(dialogs, 0); // the editor is never blocked
  assert.equal(r.continue, undefined); // the run ends and waits for the user
  assert.match(r.entries.at(-1).content, /Question from the agent[\s\S]*Which parser library\?[\s\S]*normal message/);
  assert.equal(readState(cwd).active?.pendingQuestion, "Which parser library?"); // still open

  // a slash command is not an answer
  await h.fire("input", { text: "/memory", source: "interactive" }, ctxOf(cwd));
  assert.equal(readState(cwd).active?.pendingQuestion, "Which parser library?");
  // an extension-sent message is not an answer either
  await h.fire("input", { text: "Continue the plan stage.", source: "extension" }, ctxOf(cwd));
  assert.equal(readState(cwd).active?.pendingQuestion, "Which parser library?");

  const ans = await h.fire("input", { text: "commander\nor yargs if it is smaller", source: "interactive" }, ctxOf(cwd));
  assert.equal(ans.action, "transform");
  assert.match(ans.text, /Answer to your question "Which parser library\?": commander\nor yargs/); // multi-line text survives
  assert.equal(readState(cwd).active?.pendingQuestion, null);
  assert.equal(readState(cwd).active?.mode, "auto"); // the engine keeps the stage going
  const s = await sectionsOf(h, cwd);
  assert.match(s.flow ?? "", /Q: Which parser library\?\n {2}A: commander/);
});

test("/flow continue while a question is open re-shows it instead of restarting the stage", async () => {
  const { cwd, h, ctx } = await started();
  await tool(h, "stage_done", { done: false, needs_user_input: true, question: "q?" }, cwd);
  await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd));
  const before = h.sentUser.length;
  await h.commands.get("flow").handler("continue", ctx);
  assert.equal(h.sentUser.length, before); // no new run was started
  assert.match(h.sent.at(-1).content, /waiting for your reply:\n\nq\?/);
  assert.equal(readState(cwd).active?.pendingQuestion, "q?");
});

test("settle: approval ends the stage; rejection sends feedback and continues", async () => {
  const { cwd, h, dir } = await started();
  put(dir, { "spec.md": SPEC });
  await tool(h, "plan_add", { title: "only item", spec: "spec.md#requirements", verify: "node --test t.test.ts" }, cwd);
  await tool(h, "stage_done", { done: true, needs_user_input: false, summary: "ready" }, cwd);

  let shown = "";
  const no = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd, { confirm: async (_t: string, body: string) => ((shown = body), false), input: async () => assert.fail("feedback must not use a blocking input") }));
  assert.match(shown, /WI-1 only item\n\s+verify: node --test t\.test\.ts/); // the user approves the checks
  assert.equal(no.continue, undefined);
  assert.match(no.entries.at(-1).content, /not approved\. What should change\?/);
  assert.equal(readState(cwd).active?.phase, "awaiting_reply");
  const fbk = await h.fire("input", { text: "split the item", source: "interactive" }, ctxOf(cwd));
  assert.match(fbk.text, /Feedback on your plan: split the item/);
  assert.equal(readState(cwd).active?.phase, "working");
  assert.match((await sectionsOf(h, cwd)).flow ?? "", /Feedback from the user[^\n]*\n- split the item/);

  await tool(h, "stage_done", { done: true, needs_user_input: false, summary: "revised" }, cwd);
  const yes = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd, { confirm: async () => true }));
  // approval starts the implement loop: code picks WI-1, makes it active, and the run continues with it
  assert.equal(yes.continue, true);
  assert.match(yes.entries.at(-1).content, /Start work item WI-1: only item/);
  const st = readState(cwd).active!;
  assert.deepEqual([st.stage, st.phase, st.item], ["implement", "working", "WI-1"]);
  assert.match(readFileSync(join(dir, "plan.md"), "utf8"), /## WI-1 only item\nstatus: active/);
  const sec = (await sectionsOf(h, cwd)).flow ?? "";
  assert.match(sec, /implement stage/);
  assert.match(sec, /Current work item: WI-1 only item/);
  assert.match(sec, /How it will be verified[\s\S]*node --test t\.test\.ts/);
  // the plan stays flexible while implementing: a reasoned change becomes a proposal the user approves
  const prop = await tool(h, "plan_update", { id: "WI-1", status: "done", reason: "the change was trivial and complete" }, cwd);
  assert.equal(prop.isError, undefined, prop.content[0].text);
  assert.equal(prop.terminate, true);
  assert.equal(readState(cwd).active?.pendingOp?.tool, "plan_update");
  const verdict = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd, { input: async () => "ok" }));
  assert.equal(verdict.continue, true);
  assert.match(verdict.entries.at(-1).content, /approved the plan change/);
  assert.equal(readState(cwd).active?.pendingOp, null);
  assert.match(readFileSync(join(dir, "plan.md"), "utf8"), /## WI-1 only item\nstatus: done/);
  // without a reason it is refused outright
  const noReason = await tool(h, "plan_update", { id: "WI-1", status: "todo" }, cwd);
  assert.equal(noReason.isError, true);
  assert.match(noReason.content[0].text, /reason/);
});

test("settle: a run that ends without stage_done is re-prompted, then paused after MAX_RETRIES", async () => {
  const { cwd, h } = await started();
  for (let i = 0; i < MAX_RETRIES; i++) {
    const r = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd));
    assert.equal(r.continue, true, `retry ${i}`);
    assert.match(r.entries.at(-1).content, /not finished/);
  }
  const last = await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd));
  assert.equal(last, undefined);
  assert.equal(readState(cwd).active?.phase, "paused");
});

test("conversation: a user message in a stage switches to conversation mode (no forced continuation)", async () => {
  const { cwd, h } = await started();
  const r = await h.fire("input", { text: "actually make it a short flag too", source: "interactive" }, ctxOf(cwd));
  assert.equal(r.action, "continue");
  assert.equal(readState(cwd).active?.mode, "conversation");
  assert.equal(await h.fire("agent_before_settle", { entries: [] }, ctxOf(cwd)), undefined); // waits for the user
  // slash commands and extension-sent messages do not change the mode
  await h.commands.get("flow").handler("continue", ctxOf(cwd));
  await h.fire("input", { text: "Continue the plan stage.", source: "extension" }, ctxOf(cwd));
  assert.equal(readState(cwd).active?.mode, "auto");
});

test("lock-down is active in the extension; FLOW_UNLOCK lifts it; /flow off stops the flow", async () => {
  const { cwd, h, ctx } = await started();
  const ev = { toolName: "write", input: { path: join(cwd, "work/add-a-verbose-flag-to-the-cli-parser/plan.md") } };
  assert.equal((await h.fire("tool_call", ev, ctx))?.block, true);
  process.env.FLOW_UNLOCK = "1";
  try {
    assert.equal(await h.fire("tool_call", ev, ctx), undefined);
  } finally {
    delete process.env.FLOW_UNLOCK;
  }
  await h.commands.get("flow").handler("off", ctx);
  assert.equal(readState(cwd).active, null);
  assert.ok(!h.active().includes("stage_done"));
  assert.equal((await tool(h, "plan_add", { title: "x" }, cwd)).isError, true); // no flow in progress
});

test("tool names are unique and registered", () => {
  assert.deepEqual(createTools().map((t) => t.name), ["stage_done", "plan_add", "plan_update", "plan_remove"]);
});
