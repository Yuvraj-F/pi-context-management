// Manual end-to-end check (NOT part of `node --test`): drives a real pi session over RPC with a local model.
//   node ext/flow/test/e2e-rpc.mjs "<goal>" [answer1 | answer2 ...]
// The model comes from FLOW_MODEL (default "strata/inkling-2-mini-sq-10"); pi-local-router starts the server on
// the first prompt, so nothing else needs to run beforehand.
//
// Plays the user across the whole loop:
//   /flow plan <goal> → plan-stage questions (generic `answers`, then "use your best judgment")
//   → plan approval confirm (REJECT_FIRST=1 rejects the first confirm with feedback instead)
//   → per-item verify verdicts (VERDICTS queue, "|"-separated; first non-"ok" reply is a rework demand)
//   → mid-loop plan-change proposals (PLAN_CHANGES queue; non-"ok" text amends/rejects, "ok" approves)
//   → feedback prompt at plan approval (FEEDBACK env, default asks for a third work item)
//   → when the state reaches phase=complete: /flow done, merge confirm answered yes (DONE=0 skips)
//   PRELUDE="text": send that ordinary prompt first, so the flow starts in a session with history.
//   GIT=1: git-init the scratch repo (with an initial commit on main) so the /flow done merge runs.
//   MEMORY=1: create a memory store first so the effort is registered as a memory task.
// Streaming: assistant text/thinking deltas are logged (throttled); any 120s event gap is a STALL failure,
// RPC command failures and early pi exit fail fast (exit code 1). Prints a compact timeline and the
// resulting files. Scratch dir tmp/smoke-flow-rpc, recreated each run.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const goal = process.argv[2] ?? "Write a tiny hello.py command line tool that greets a name, with a --shout option";
const answers = (process.argv[3] ?? "").split("|").map((s) => s.trim()).filter(Boolean);
const verdicts = (process.env.VERDICTS ?? "ok").split("|").map((s) => s.trim()).filter(Boolean); // "Is <id> done?" inputs
const planChanges = (process.env.PLAN_CHANGES ?? "ok").split("|").map((s) => s.trim()).filter(Boolean); // plan-change inputs
const model = process.env.FLOW_MODEL ?? "strata/inkling-2-mini-sq-10";
const doDone = process.env.DONE !== "0";
const cwd = resolve("tmp/smoke-flow-rpc"); // gitignored scratch dir, recreated on every run
rmSync(cwd, { recursive: true, force: true });
mkdirSync(cwd, { recursive: true });
if (process.env.MEMORY === "1") mkdirSync(join(cwd, ".pi/memory"), { recursive: true });
if (process.env.GIT === "1") { // exercise the merge confirm path: flow needs a repo to merge
  const { execFileSync } = await import("node:child_process");
  execFileSync("git", ["init", "-q", "-b", "main", cwd]);
  execFileSync("git", ["-C", cwd, "config", "user.email", "e2e@test"], { cwd });
  execFileSync("git", ["-C", cwd, "config", "user.name", "e2e"], { cwd });
  execFileSync("git", ["-C", cwd, "commit", "--allow-empty", "-q", "-m", "init"], { cwd }); // main must exist for /flow done to merge into it
}
let confirms = 0;
let mergeAsked = false;

const pi = spawn("pi", ["--mode", "rpc", "--no-session", "-nc", "--model", model], { cwd, stdio: ["pipe", "pipe", "inherit"] });
pi.on("error", (err) => { console.error(`pi spawn error: ${err.message}`); process.exit(1); });
pi.on("exit", (code, signal) => {
  if (!exiting) { console.error(`pi exited early (code=${code} signal=${signal}) after ${Math.round((Date.now() - t0) / 1000)}s`); process.exit(1); }
});
const statePath = join(cwd, ".pi/flow/state.json");
const readActive = () => {
  try {
    return JSON.parse(readFileSync(statePath, "utf8")).active;
  } catch {
    return null;
  }
};
const pendingPrompt = () => {
  const a = readActive();
  return a?.pendingQuestion ? a : null;
};
let exiting = false;
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const next = (queue, fallback) => queue.length > 1 ? queue.shift() : (queue[0] ?? fallback); // last entry sticks
const t0 = Date.now();
const log = (s) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s] ${s}`);
let buf = "";
let uiCount = 0;
let answered = 0;
let settledAt = 0;
let approved = false;
let flowStarted = !process.env.PRELUDE;
let doneSent = false;
let reworks = 0;
let planOps = 0;
let lastEventAt = Date.now(); // inactivity watchdog: any event counts as progress
let streamLine = "";
let streamFlushedAt = 0;
const logStream = (kind, s) => {
  streamLine += s;
  const now = Date.now();
  if (now - streamFlushedAt > 1500 && streamLine.trim()) { // throttled streaming progress
    log(`${kind}: …${streamLine.trim().slice(-140).replace(/\n/g, " ")}`);
    streamLine = "";
    streamFlushedAt = now;
  }
};

pi.stdout.on("data", (d) => {
  buf += d.toString("utf8");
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
    if (e.type === "message_update") {
      lastEventAt = Date.now();
      const a = e.assistantMessageEvent ?? {};
      if (a.type === "text_delta") logStream("text", a.delta ?? "");
      else if (a.type === "thinking_delta") logStream("think", a.delta ?? "");
      else if (a.type) log(`stream: ${a.type}`);
    } else if (e.type === "extension_ui_request") {
      lastEventAt = Date.now();
      uiCount++;
      if (e.method === "input") {
        const title = String(e.title ?? "");
        let a;
        if (/^Approve this plan change/.test(title)) {
          a = next(planChanges, "ok"); // non-"ok" = amendment/rejection, "ok" = approve
          planOps++;
        } else if (/^Is .* done\?/.test(title)) {
          a = next(verdicts, "ok"); // non-"ok" = rework demand, "ok" = approved
          if (!/^(y|yes|ok|okay|pass|done|approve|approved|lgtm|go)\b/i.test(a)) reworks++;
        } else if (/^How will it be known/.test(title)) {
          a = next(answers, "none because the user will check the result by hand"); // plan-stage verify questions
        } else {
          a = next(answers, "use your best judgment"); // remaining blocking inputs
        }
        log(`UI input: "${title.slice(0, 70)}" -> "${a}"`);
        send({ type: "extension_ui_response", id: e.id, value: a });
      } else if (e.method === "confirm") {
        confirms++;
        const title = String(e.title ?? "");
        if (/^Merge /.test(title)) mergeAsked = true;
        const yes = !(process.env.REJECT_FIRST === "1" && confirms === 1 && !mergeAsked);
        log(`UI confirm: "${title.slice(0, 70)}" -> ${yes ? "yes" : "NO"}`);
        if (yes && !mergeAsked) approved = true;
        send({ type: "extension_ui_response", id: e.id, confirmed: yes });
      } else if (e.method === "notify") log(`notify: ${String(e.message).slice(0, 160)}`);
      else send({ type: "extension_ui_response", id: e.id, cancelled: true });
    } else if (e.type === "response") {
      lastEventAt = Date.now();
      log(`response ${e.command}: ${e.success ? "ok" : "FAIL " + e.error} ${JSON.stringify(e.data ?? {}).slice(0, 80)}`);
      if (!e.success) finish(`RPC command failed: ${e.command}: ${e.error}`); // fail fast
    } else {
      lastEventAt = Date.now();
      if (/tool_execution_start|tool_call/.test(e.type)) log(`tool: ${e.toolName ?? e.name ?? e.tool ?? "?"}`);
      else if (e.type === "agent_start" || e.type === "agent_end") log(e.type);
      else if (e.type === "agent_settled" && !flowStarted) {
        log("prelude settled; starting the flow");
        flowStarted = true;
        send({ type: "prompt", message: `/flow plan ${goal}` });
      } else if (e.type === "agent_settled") {
        log(`agent_settled (aborted=${e.aborted})`);
        // Questions and feedback prompts no longer block: the flow waits for a normal message. Play the user and reply.
        const a = readActive();
        const f = pendingPrompt();
        if (f && !e.aborted) {
          const feedback = f.phase === "awaiting_reply";
          const q = String(f.pendingQuestion);
          const reply = feedback
            ? (process.env.FEEDBACK ?? "Add a third work item for writing a README for the tool")
            : /not approved/.test(q)
              ? (process.env.PLAN_FEEDBACK ?? "yes — the plan looks good, re-present it unchanged") // rejected plan approval: yes re-presents it
              : (answers[answered++] ?? "use your best judgment");
          log(`reply to ${feedback ? "feedback prompt" : "question"} "${q.slice(0, 60)}" -> "${reply}"`);
          send({ type: "prompt", message: reply });
        } else if (doDone && !doneSent && !e.aborted && a?.phase === "complete") {
          doneSent = true;
          log("phase=complete; sending /flow done");
          send({ type: "prompt", message: "/flow done" });
        } else {
          settledAt = Date.now();
          if (e.aborted || a?.pendingQuestion) log(`settled idle: aborted=${e.aborted} pendingQuestion=${a?.pendingQuestion ? String(a.pendingQuestion).slice(0, 60) : null} phase=${a?.phase}`);
        }
      }
    }
  }
});

send({ type: "prompt", message: process.env.PRELUDE ?? `/flow plan ${goal}` });

const timeout = setTimeout(() => finish("TIMEOUT"), 900_000); // cold model load can take minutes
const poll = setInterval(() => {
  const a = readActive();
  if (doneSent && (!a || a.phase !== "complete")) {
    // /flow done archived the state (readActive() -> null) or moved it; finish shortly
    settledAt = settledAt ?? Date.now();
    if (Date.now() - settledAt > 3000) finish(mergeAsked ? "done: merged" : "done: archived" + (mergeAsked ? "" : " (no merge confirm — no git repo?)"));
  } else if (doneSent) settledAt = null;
  if (settledAt && Date.now() - settledAt > 6000 && !doneSent) finish("settled without /flow done");
  if (Date.now() - lastEventAt > 120_000) { // no events at all for 2 minutes: dump state and bail
    log(`STALL: no pi events for 120s; phase=${a?.phase} pendingQuestion=${a?.pendingQuestion ? String(a.pendingQuestion).slice(0, 80) : null} doneSent=${doneSent} mergeAsked=${mergeAsked}`);
    finish("STALL (no events for 120s)");
  }
}, 1000);
async function finish(why) {
  if (exiting) return;
  exiting = true;
  clearTimeout(timeout);
  clearInterval(poll);
  if (/RPC command failed|STALL/.test(why)) process.exitCode = 1;
  if (streamLine.trim()) log(`text (final): …${streamLine.trim().slice(-300).replace(/\n/g, " ")}`);
  log(`FINISH: ${why} (ui requests: ${uiCount}, confirms: ${confirms}, rework verdicts: ${reworks}, plan-change answers: ${planOps}, merge asked: ${mergeAsked})`);
  pi.kill();
  if (existsSync(statePath)) {
    const a = readActive();
    console.log("state:", a ? { phase: a.phase, mode: a.mode, retries: a.retries, answers: a.answers.length, feedback: a.feedback.length, pendingOp: a.pendingOp?.tool ?? null } : null);
  }
  const memTask = join(cwd, ".pi/memory/tasks");
  if (existsSync(memTask)) for (const t of readdirSync(memTask)) console.log(`memory task: ${t}`, readFileSync(join(memTask, t, "overview.md"), "utf8").split("\n").slice(0, 4).join(" | "));
  const work = join(cwd, "work");
  const isDir = (p) => { try { return existsSync(p) && statSync(p).isDirectory(); } catch { return false; } };
  for (const slug of isDir(work) ? readdirSync(work) : []) {
    if (!isDir(join(work, slug))) { console.log(`file: work/${slug}`); continue; }
    for (const f of readdirSync(join(work, slug))) console.log(`file: work/${slug}/${f}`);
    for (const f of ["spec.md", "plan.md"]) {
      const p = join(work, slug, f);
      if (existsSync(p)) console.log(`--- ${f}\n${readFileSync(p, "utf8").slice(0, 1500)}`);
    }
  }
  if (existsSync(join(cwd, ".git"))) {
    const { execFileSync } = await import("node:child_process");
    try {
      console.log("commits:", execFileSync("git", ["-C", cwd, "log", "--oneline", "-8"], { encoding: "utf8" }).trim());
      console.log("branch:", execFileSync("git", ["-C", cwd, "branch", "--show-current"], { encoding: "utf8" }).trim());
    } catch { /* not a repo (plan never approved) */ }
  }
  process.exit(0);
}
