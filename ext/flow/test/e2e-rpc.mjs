// Manual end-to-end check (NOT part of `node --test`): drives a real pi session over RPC with the local model.
//   node ext/flow/test/e2e-rpc.mjs "<goal>" [answer1 | answer2 ...]
// Plays the user: replies to the flow's questions and feedback prompts (normal messages, from the list, then "use your
// best judgment"), approves the stage on the first confirm (REJECT_FIRST=1: rejects the first confirm with feedback; MEMORY=1: creates a memory store
// first so the effort is registered as a memory task; PRELUDE="text": send that ordinary prompt first and wait for
// it to settle, so the flow starts in a session that already has history). Prints a compact timeline and the resulting files. Needs the local llama server.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const goal = process.argv[2] ?? "Write a tiny hello.py command line tool that greets a name, with a --shout option";
const answers = (process.argv[3] ?? "").split("|").map((s) => s.trim()).filter(Boolean);
const cwd = resolve("tmp/smoke-flow-rpc"); // gitignored scratch dir, recreated on every run
rmSync(cwd, { recursive: true, force: true });
mkdirSync(cwd, { recursive: true });
if (process.env.MEMORY === "1") mkdirSync(join(cwd, ".pi/memory"), { recursive: true });
let confirms = 0;

const ext = join(homedir(), ".pi/agent/extensions/context-management/index.ts");
const pi = spawn("pi", ["--mode", "rpc", "--no-session", "-ne", "-nc", "-e", ext], { cwd, stdio: ["pipe", "pipe", "inherit"] });
const pendingPrompt = () => {
  try {
    const a = JSON.parse(readFileSync(join(cwd, ".pi/flow/state.json"), "utf8")).active;
    return a?.pendingQuestion ? a : null;
  } catch {
    return null;
  }
};
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const t0 = Date.now();
const log = (s) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s] ${s}`);
let buf = "";
let uiCount = 0;
let answered = 0;
let settledAt = 0;
let approved = false;
let flowStarted = !process.env.PRELUDE;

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
    if (e.type === "extension_ui_request") {
      uiCount++;
      if (e.method === "input") {
        const a = answers[answered++] ?? "use your best judgment"; // remaining blocking inputs: a verify command, a replacement check
        log(`UI input: "${e.title}" ${e.placeholder ?? ""} -> "${a}"`);
        send({ type: "extension_ui_response", id: e.id, value: a });
      } else if (e.method === "confirm") {
        confirms++;
        const yes = !(process.env.REJECT_FIRST === "1" && confirms === 1);
        log(`UI confirm: "${e.title}" -> ${yes ? "yes" : "NO"}`);
        if (yes) approved = true;
        send({ type: "extension_ui_response", id: e.id, confirmed: yes });
      } else if (e.method === "notify") log(`notify: ${String(e.message).slice(0, 160)}`);
      else send({ type: "extension_ui_response", id: e.id, cancelled: true });
    } else if (e.type === "response") log(`response ${e.command}: ${e.success ? "ok" : "FAIL " + e.error} ${JSON.stringify(e.data ?? {}).slice(0, 80)}`);
    else if (/tool_execution_start|tool_call/.test(e.type)) log(`tool: ${e.toolName ?? e.name ?? e.tool ?? "?"}`);
    else if (e.type === "agent_start" || e.type === "agent_end") log(e.type);
    else if (e.type === "agent_settled" && !flowStarted) {
      log("prelude settled; starting the flow");
      flowStarted = true;
      send({ type: "prompt", message: `/flow plan ${goal}` });
    } else if (e.type === "agent_settled") {
      log(`agent_settled (aborted=${e.aborted})`);
      // Questions and feedback prompts no longer block: the flow waits for a normal message. Play the user and reply.
      const f = pendingPrompt();
      if (f && !e.aborted) {
        const feedback = f.phase === "awaiting_reply";
        const reply = feedback ? (process.env.FEEDBACK ?? "Add a third work item for writing a README for the tool") : (answers[answered++] ?? "use your best judgment");
        log(`reply to ${feedback ? "feedback prompt" : "question"} "${String(f.pendingQuestion).slice(0, 60)}" -> "${reply}"`);
        send({ type: "prompt", message: reply });
      } else settledAt = Date.now();
    }
  }
});

send({ type: "prompt", message: process.env.PRELUDE ?? `/flow plan ${goal}` });

const timeout = setTimeout(() => finish("TIMEOUT"), 540_000);
const poll = setInterval(() => {
  if (settledAt && Date.now() - settledAt > 6000) finish(approved ? "approved + settled" : "settled without approval");
}, 1000);
function finish(why) {
  clearTimeout(timeout);
  clearInterval(poll);
  log(`FINISH: ${why} (ui requests: ${uiCount})`);
  pi.kill();
  const state = join(cwd, ".pi/flow/state.json");
  if (existsSync(state)) {
    const a = JSON.parse(readFileSync(state, "utf8")).active;
    console.log("state:", a ? { phase: a.phase, mode: a.mode, retries: a.retries, answers: a.answers.length, feedback: a.feedback.length } : null);
  }
  const memTask = join(cwd, ".pi/memory/tasks");
  if (existsSync(memTask)) for (const t of readdirSync(memTask)) console.log(`memory task: ${t}`, readFileSync(join(memTask, t, "overview.md"), "utf8").split("\n").slice(0, 4).join(" | "));
  const work = join(cwd, "work");
  for (const slug of existsSync(work) ? readdirSync(work) : []) {
    for (const f of readdirSync(join(work, slug))) console.log(`file: work/${slug}/${f}`);
    for (const f of ["spec.md", "plan.md"]) {
      const p = join(work, slug, f);
      if (existsSync(p)) console.log(`--- ${f}\n${readFileSync(p, "utf8").slice(0, 1500)}`);
    }
  }
  process.exit(0);
}
