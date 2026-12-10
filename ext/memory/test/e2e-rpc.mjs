// Manual end-to-end check (NOT part of `node --test`): drives a real pi session over RPC with the
// local model, in a fresh empty dir. Tests the file-tied memory loop end to end:
//   Run 1: the agent creates notes/a.txt and stores a pitfall bound to it (memory_add paths).
//   Run 2: the agent reads the file -> a memory-bind injection must fire (visible in chat).
//   Run 3: the agent edits the file -> the edit must be blocked once with the packet; the re-send passes.
// Verdict from the store: (P-1 | bind: ...) marker, bindings.json (with hash), injection-log.jsonl.
// Needs the local llama server. This exercises the full hop the unit tests miss (tool registration,
// ajv validation, execute) — the layer where the dropped-cwd bug lived.
// Run 1: agent creates notes/a.txt and stores a pitfall bound to it (memory_add paths).
// Run 2: agent reads the file -> expect a non-blocking memory-bind injection (visible in chat now).
// Run 3: agent edits the file -> expect ONE block with the packet, re-send passes.
// Verdict from the store: bindings.json, (P-1 | bind: ...) marker, injection-log.jsonl lines.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const cwd = resolve("tmp/smoke-memory-rpc");
rmSync(cwd, { recursive: true, force: true });
mkdirSync(join(cwd, ".pi/memory"), { recursive: true });

const pi = spawn("pi", ["--mode", "rpc", "--no-session", "-nc"], { cwd, stdio: ["pipe", "pipe", "inherit"] });
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const t0 = Date.now();
const log = (s) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s] ${s}`);
let buf = "";
let run = 0;
let settledAt = 0;
let pending = [];
const prompts = [
  `Create the file notes/a.txt with exactly: hello. Then store a pitfall in project memory with memory_add: kind "pitfall", title "a.txt trap", text "Symptom: boom. Cause: X. Fix: Y.", provenance "user", paths ["notes/a.txt"], retryWhen "after X is fixed". Confirm the saved text includes the (P-1 marker or an ID like P-1.`,
  `Read the file notes/a.txt and tell me what it says.`,
  `Edit notes/a.txt: change hello to hello world (send the edit; if a note about the file appears, re-send the same edit once).`,
];
let events = [];

pi.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).replace(/\r$/, "");
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "extension_ui_request") {
      log(`ui: ${String(e.message ?? e.method).slice(0, 140)}`);
      send({ type: "extension_ui_response", id: e.id, cancelled: true });
    } else if (e.type === "message_end" && e.message?.role === "assistant") {
      const t = (Array.isArray(e.message.content) ? e.message.content.map((c) => c?.text ?? "").join(" ") : "").slice(0, 200);
      if (t.trim()) log(`assistant: ${t.replace(/\n/g, " ")}`);
    } else if (e.type?.startsWith("tool_") || e.type === "agent_start") {
      const nm = e.toolName ?? e.name ?? e.type;
      if (!/end$/.test(e.type)) log(`tool: ${nm}`);
      if (e.type === "tool_call") events.push(nm);
    } else if (e.type === "agent_settled") {
      log(`settled (run ${run + 1})`);
      settledAt = Date.now();
    }
  }
});

const waitSettle = () => new Promise((res) => {
  const iv = setInterval(() => {
    if (settledAt && Date.now() - settledAt > 5000) { clearInterval(iv); res(); }
  }, 500);
});

(async () => {
  await new Promise((r) => setTimeout(r, 2000));
  for (let k = 0; k < prompts.length; k++) {
    run = k;
    settledAt = 0;
    log(`--- sending run ${k + 1}`);
    send({ type: "prompt", message: prompts[k] });
    await waitSettle();
  }
  log("=== verdict ===");
  const show = (p) => { try { console.log(`--- ${p}:\n${readFileSync(join(cwd, p), "utf8").slice(0, 900)}`); } catch { console.log(`--- ${p}: MISSING`); } };
  show("notes/a.txt");
  show(".pi/memory/pitfalls.md");
  show(".pi/memory/bindings.json");
  show(".pi/memory/injection-log.jsonl");
  pi.kill();
  process.exit(0);
})();
const timeout = setTimeout(() => { log("TIMEOUT"); pi.kill(); process.exit(1); }, 900_000);
