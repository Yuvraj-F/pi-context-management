// Manual end-to-end check (NOT part of `node --test`): drives a real pi session over RPC with a local model
// through the seed graph (plan → plan-approval → pick-item → implement → verify → commit → … → finish).
//   node ext/flow-graphs/test/e2e-rpc.mjs [goal]
// The model comes from GRAPH_MODEL (default "strata/inkling-2-mini-sq-10"); pi-local-router starts the server
// on the first prompt, so nothing else needs to run beforehand. The flow-graphs extension is loaded with
// `pi -e <repo>/ext/flow-graphs/index.ts` — NOT installed globally, no copying, no symlinks (sibling-import pitfall).
//
// Scratch setup (recreated every run, tmp/smoke-graph-rpc):
//   .pi/graph/nodes/graph.json   the seed graph (inlined here; seed.ts is TS, this script is plain mjs)
//   .pi/graph/nodes/pick-item.js / commit.js   no-op code nodes (scan forbids fs/child_process imports)
//   .pi/graph/records/approved-hashes.json     hashes computed here = graph pre-approved, so `/graph run` works
//
// Plays the user across the whole run:
//   /graph run → approval nodes answered from APPROVALS ("|"-separated, last sticks; default ok/repeat)
//   → user nodes answered from ANSWERS
//   → LLM nodes: the model works and exits via the node_done tool; the run advances at agent_before_settle
//   → completion: run-state.json node=null → script reports the walk and finishes
//   POST=1: afterwards mutate graph.json and try /graph run again — must be refused by the hash gate.
//   EDIT=1: afterwards drive a full improvement cycle — prompt the agent to propose a graph edit, approve the
//     confirm dialog, wait for version 2, then /graph run again; asserts runs.jsonl has records at versions
//     1 and 2 and edits.jsonl carries rootCauseId + structured predictions.
// Any 120s event gap is a STALL failure; RPC failures fail fast. Streaming deltas logged (throttled).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const goal = process.argv[2] ?? "Write a tiny hello.py command line tool that greets a name";
const model = process.env.GRAPH_MODEL ?? "strata/inkling-2-mini-sq-10";
const repo = resolve(fileURLToPath(new URL("..", import.meta.url))); // node <20.11 safe (no import.meta.dirname)
const cwd = resolve("tmp/smoke-graph-rpc");

// --- scratch setup --------------------------------------------------------------------------------------------
rmSync(cwd, { recursive: true, force: true });
mkdirSync(join(cwd, ".pi/graph/nodes"), { recursive: true });
mkdirSync(join(cwd, ".pi/graph/records"), { recursive: true });
const graph = {
  name: "flow",
  start: "plan",
  nodes: [
    { name: "plan", type: "llm", outputs: ["done", "question"] },
    { name: "plan-approval", type: "approval", outputs: ["approved", "rejected"] },
    { name: "answer", type: "user", outputs: ["answered"] },
    { name: "pick-item", type: "code", file: "pick-item.js", outputs: ["item", "complete"] },
    { name: "implement", type: "llm", outputs: ["done", "question"] },
    { name: "user-answer", type: "user", outputs: ["answered"] },
    { name: "verify", type: "approval", outputs: ["ok", "rework", "stop"] },
    { name: "commit", type: "code", file: "commit.js", outputs: ["committed"] },
    { name: "finish", type: "llm", outputs: ["done"] },
  ],
  edges: [
    { from: "plan", to: "plan-approval", label: "done" },
    { from: "plan", to: "answer", label: "question" },
    { from: "answer", to: "plan", label: "answered" },
    { from: "plan-approval", to: "pick-item", label: "approved" },
    { from: "plan-approval", to: "plan", label: "rejected" },
    { from: "pick-item", to: "implement", label: "item" },
    { from: "pick-item", to: "finish", label: "complete" },
    { from: "implement", to: "verify", label: "done" },
    { from: "implement", to: "user-answer", label: "question" },
    { from: "user-answer", to: "implement", label: "answered" },
    { from: "verify", to: "commit", label: "ok" },
    { from: "verify", to: "implement", label: "rework" },
    { from: "verify", to: "finish", label: "stop" },
    { from: "commit", to: "pick-item", label: "committed" },
  ],
};
const put = (rel, content) => writeFileSync(join(cwd, rel), content);
put(".pi/graph/nodes/graph.json", JSON.stringify(graph, null, 2));
put(
  ".pi/graph/nodes/pick-item.js",
  `// e2e no-op: first visit picks an item (walk continues through implement/verify/commit and loops back
// here); only after the loop has run (steps >= 6: plan, approval, pick, implement, verify, commit)
// does it complete, so the e2e actually exercises every node type.
export async function run({ state }) {
  if (state.steps >= 6) return { output: "complete", note: "e2e: all items done" };
  return { output: "item", note: "e2e: picked item #" + state.steps };
}
`,
);
put(
  ".pi/graph/nodes/commit.js",
  `// e2e no-op commit: cannot touch git from node code (import scan forbids child_process).
export async function run() {
  return { output: "committed", note: "e2e: commit skipped" };
}
`,
);
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const graphDir = join(cwd, ".pi/graph/nodes");
put(
  ".pi/graph/records/approved-hashes.json",
  JSON.stringify(
    { version: 1, files: { "graph.json": sha(join(graphDir, "graph.json")), "pick-item.js": sha(join(graphDir, "pick-item.js")), "commit.js": sha(join(graphDir, "commit.js")) } },
    null,
    2,
  ) + "\n",
);
writeFileSync(join(cwd, "GOAL.txt"), goal + "\n");

// --- run the session -------------------------------------------------------------------------------------------
const runStatePath = join(cwd, ".pi/graph/records/run-state.json");
const readRun = () => {
  try {
    return JSON.parse(readFileSync(runStatePath, "utf8"));
  } catch {
    return null;
  }
};
const approvals = (process.env.APPROVALS ?? "approved|ok").split("|").map((s) => s.trim()); // select answers, last sticks
const answers = (process.env.ANSWERS ?? "use your best judgment").split("|").map((s) => s.trim());
let exiting = false;
let started = false; // saw a non-null run state
let nodeDones = 0;
let uiCount = 0;
let settledAt = 0;
let postAttempted = false;
let editStarted = false; // EDIT=1: first edit-cycle prompt sent
let editPhase = "idle"; // proposing → (version 2 seen) → run2
const editVersion = () => {
  try {
    return JSON.parse(readFileSync(join(cwd, ".pi/graph/records/version.json"), "utf8")).version ?? 0;
  } catch {
    return 0;
  }
};
let sawModel = null; // model/provider reported by pi itself (self-verify against the requested model)
const t0 = Date.now();
const log = (s) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s] ${s}`);
let lastEventAt = Date.now();
let streamLine = "";
let streamFlushedAt = 0;
const logStream = (kind, s) => {
  streamLine += s;
  const now = Date.now();
  if (now - streamFlushedAt > 1500 && streamLine.trim()) {
    log(`${kind}: …${streamLine.trim().slice(-140).replace(/\n/g, " ")}`);
    streamLine = "";
    streamFlushedAt = now;
  }
};

const pi = spawn("pi", ["--mode", "rpc", "--no-session", "-nc", "-ne", "--model", model, "-e", join(repo, "index.ts"), "-e", join(homedir(), ".pi/agent/extensions/pi-local-router")], { cwd, stdio: ["pipe", "pipe", "inherit"] });
pi.on("error", (err) => { console.error(`pi spawn error: ${err.message}`); process.exit(1); });
pi.on("exit", (code, signal) => {
  if (!exiting) { console.error(`pi exited early (code=${code} signal=${signal}) after ${Math.round((Date.now() - t0) / 1000)}s`); process.exit(1); }
});
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");

pi.stdout.on("data", (d) => {
  let buf = d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, "");
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    lastEventAt = Date.now();
    if (e.type === "message_update") {
      const a = e.assistantMessageEvent ?? {};
      if (a.type === "text_delta") logStream("text", a.delta ?? "");
      else if (a.type === "thinking_delta") logStream("think", a.delta ?? "");
      else if (a.type) log(`stream: ${a.type}`);
    } else if (e.type === "extension_ui_request") {
      uiCount++;
      if (e.method === "select") {
        const a = approvals.length > 1 ? approvals.shift() : (approvals[0] ?? "approved");
        log(`UI select: "${String(e.title ?? "").slice(0, 70)}" -> "${a}"`);
        send({ type: "extension_ui_response", id: e.id, value: a });
      } else if (e.method === "input") {
        const a = answers.length > 1 ? answers.shift() : (answers[0] ?? "use your best judgment");
        log(`UI input: "${String(e.title ?? "").slice(0, 70)}" -> "${a}"`);
        send({ type: "extension_ui_response", id: e.id, value: a });
      } else if (e.method === "confirm") {
        uiCount++;
        const yes = editStarted; // approve graph-edit proposals during the edit cycle; otherwise decline
        log(`UI confirm: "${String(e.title ?? "").slice(0, 70)}" -> ${yes ? "YES" : "no"}`);
        send({ type: "extension_ui_response", id: e.id, value: yes });
      } else if (e.method === "notify") {
        const m = String(e.message ?? "");
        log(`notify: ${m.slice(0, 160)}`);
        if (/changes since approval|not approved yet/.test(m) && postAttempted) finish("HASH GATE REFUSED POST-EDIT RUN (expected)");
        if (/cannot run|refus/i.test(m) && postAttempted) finish(`unexpected refusal: ${m}`);
        if (editStarted && editPhase === "proposing" && /INVALID|not submitted/.test(m))
          finish("EDIT CYCLE FAILED: agent staged an invalid graph — the validation gate refused it (model-authoring quality, not a pipeline bug)");
      } else {
        log(`ui ${e.method}: cancelled`);
        send({ type: "extension_ui_response", id: e.id, cancelled: true });
      }
    } else if (e.type === "response") {
      log(`response ${e.command}: ${e.success ? "ok" : "FAIL " + e.error}`);
      if (!e.success) finish(`RPC command failed: ${e.command}: ${e.error}`);
    } else if (/tool_execution_start|tool_call/.test(e.type)) {
      if ((e.toolName ?? e.name ?? e.tool) === "node_done") nodeDones++;
      log(`tool: ${e.toolName ?? e.name ?? e.tool ?? "?"}`);
    } else if (e.type === "agent_start" || e.type === "agent_end") {
      log(e.type);
    } else if (e.type === "extension_error") {
      log(`EXTENSION_ERROR: ${JSON.stringify(e).slice(0, 400)}`);
    } else if (e.type === "message_start" && e.message?.role === "assistant" && e.message.model) {
      sawModel = `${e.message.provider ?? "?"}/${e.message.model}`;
    } else if (e.model || e.provider) {
      sawModel = `${e.provider ?? "?"}/${e.model}`;
      log(`pi reports model: ${sawModel}`);
    } else if (e.type === "agent_settled") {
      log(`agent_settled (aborted=${e.aborted})`);
      const r = readRun();
      if (postAttempted) settledAt = Date.now(); // give the refusal notify a moment, then finish
      else if (r?.node) settledAt = Date.now(); // paused mid-run (dismissed dialog or paused node): report and stop
    } else {
      log(`event: ${e.type}`);
    }
    // watch run state regardless of event stream
    const r = readRun();
    if (!postAttempted && r?.node) started = true;
    if (!postAttempted && started && r && !r.node && settledAt) finish(editPhase === "run2" ? "EDIT CYCLE COMPLETE" : "GRAPH RUN COMPLETE");
  }
});

log(`scratch: ${cwd} (graph pre-approved; extension loaded via -e)`);
send({ type: "prompt", message: "/graph run" });

const timeout = setTimeout(() => finish("TIMEOUT"), 900_000); // cold model load can take minutes
const EDIT_PROMPT =
  "Propose an edit to the workflow graph (graph_edit_propose): the finish node has no summary of the run. " +
  "Change its work so it summarizes the run, and add a structured prediction (e.g. metric run-completes, direction up). " +
  "Use a root_cause_id like rc-finish-no-summary. Edit the staging copy, then graph_edit_submit.";
const poll = setInterval(() => {
  const r = readRun();
  if (!postAttempted && started && r && !r.node && Date.now() - (settledAt || t0) > 6000) finish("GRAPH RUN COMPLETE");
  if (editStarted && editPhase === "proposing" && editVersion() >= 2) {
    editPhase = "run2";
    log("version 2 recorded — edit applied; starting second /graph run");
    settledAt = 0;
    started = false;
    send({ type: "prompt", message: "/graph run" });
  }
  if (editStarted && editPhase === "run2" && started && r && !r.node && Date.now() - (settledAt || t0) > 6000) finish("EDIT CYCLE COMPLETE");
  if (Date.now() - lastEventAt > 45_000) { // load + one response measured < 30s; 120s idle = something broke
    log(`STALL: no pi events for 45s; run state: ${JSON.stringify(r)} (edit phase: ${editPhase}, version: ${editVersion()})`);
    finish("STALL (no events for 45s)");
  }
}, 1000);

async function finish(why) {
  if (exiting) return;
  // EDIT=1: after the first complete run, drive the improvement cycle instead of exiting
  if (process.env.EDIT === "1" && why === "GRAPH RUN COMPLETE" && !editStarted) {
    editStarted = true;
    editPhase = "proposing";
    log("EDIT: prompting the agent to propose a graph edit (script will approve the confirm dialog)");
    send({ type: "prompt", message: EDIT_PROMPT });
    return;
  }
  exiting = true;
  clearTimeout(timeout);
  clearInterval(poll);
  let fail2 = false;
  const fail = /TIMEOUT|STALL|failed|unexpected/.test(why) || (editStarted && why === "GRAPH RUN COMPLETE");
  // EDIT=1 assertions: two run records at versions 1 and 2; edit record with rootCauseId + structured predictions
  if (editStarted) {
    try {
      // run records ride on run-end events (no runs.jsonl)
      const events = existsSync(join(cwd, ".pi/graph/records/events.jsonl"))
        ? readFileSync(join(cwd, ".pi/graph/records/events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [];
      const runs = events.filter((e) => e.type === "run-end" && e.record).map((e) => e.record);
      const edits = existsSync(join(cwd, ".pi/graph/records/edits.jsonl"))
        ? readFileSync(join(cwd, ".pi/graph/records/edits.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
        : [];
      const versions = runs.map((r) => r.version);
      log(`events.jsonl: ${runs.length} run record(s) at versions [${versions}]; edits.jsonl: ${edits.length} record(s)`);
      if (editPhase === "run2" || why === "EDIT CYCLE COMPLETE") {
        if (versions.join(",") !== "1,2") { console.error(`ASSERT FAIL: expected run versions [1,2], got [${versions}]`); fail2 = true; }
        else log("assert ok: run records at versions 1 and 2");
        const e = edits[edits.length - 1];
        if (!e?.rootCauseId || !String(e.rootCauseId).trim()) { console.error("ASSERT FAIL: edit record has no rootCauseId"); fail2 = true; }
        else if (!Array.isArray(e.predictions) || !e.predictions.length) { console.error("ASSERT FAIL: edit record has no structured predictions"); fail2 = true; }
        else log(`assert ok: edit record ${e.id} rootCause=${e.rootCauseId} predictions=[${e.predictions.map((p) => p.metric).join(",")}]`);
        if (editVersion() !== 2) { console.error(`ASSERT FAIL: version.json is ${editVersion()}, expected 2`); fail2 = true; }
      }
    } catch (err) {
      console.error(`ASSERT FAIL reading records: ${err.message}`);
      fail2 = true;
    }
  }
  if (!sawModel) { console.error(`MODEL CHECK FAIL: pi never reported a model/provider (fallback pitfall undetectable)`); fail2 = true; }
  else if (!sawModel.includes(model.split("/").pop())) { console.error(`MODEL CHECK FAIL: asked for ${model}, pi ran ${sawModel}`); fail2 = true; }
  else log(`model check ok: ${sawModel}`);
  if (fail || fail2) process.exitCode = 1;
  if (streamLine.trim()) log(`text (final): …${streamLine.trim().slice(-300).replace(/\n/g, " ")}`);
  const r = readRun();
  log(`FINISH: ${why} (ui requests: ${uiCount}, node_done calls: ${nodeDones}, run state: ${r ? `node=${r.node} steps=${r.steps} lastLabel=${r.lastLabel}` : "none"})`);
  pi.kill();
  if (existsSync(join(cwd, ".pi/graph/records"))) {
    for (const f of ["run-state.json", "pending-exit.json", "approved-hashes.json", "version.json", "events.jsonl"]) {
      const p = join(cwd, ".pi/graph/records", f);
      if (existsSync(p)) console.log(`records/${f}: ${readFileSync(p, "utf8").slice(0, 300)}`);
    }
  }
  // POST=1: after a complete run, edit graph.json behind the hash gate's back and try to run again — must refuse.
  if (process.env.POST === "1" && (why === "GRAPH RUN COMPLETE" || why === "EDIT CYCLE COMPLETE")) {
    const g = JSON.parse(readFileSync(join(graphDir, "graph.json"), "utf8"));
    g.nodes.push({ name: "extra", type: "user", outputs: ["x"] });
    writeFileSync(join(graphDir, "graph.json"), JSON.stringify(g, null, 2));
    postAttempted = true;
    settledAt = 0;
    log("POST: mutated graph.json, retrying /graph run (expect hash-gate refusal)");
    send({ type: "prompt", message: "/graph run" });
    setTimeout(() => finish("TIMEOUT waiting for hash-gate refusal"), 60_000);
    return;
  }
  process.exit(0);
}
