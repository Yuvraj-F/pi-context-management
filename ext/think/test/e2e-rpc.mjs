// Manual end-to-end check (NOT part of `node --test`): drives a real pi session over RPC with the local model.
//   node ext/think/test/e2e-rpc.mjs
// Tests the thinker's ledger + snippets + recall loop end to end:
//   Run 1: the agent does real tool work (writes a file with a distinctive codeword), then settles — the run
//          collapses and its tool results are saved verbatim to .pi/think/snippets/<runId>/.
//   Run 2: the agent is asked for a fact that only exists in run 1's (now dropped) tool results / snippets.
//          The acceptance question: does it call `recall` (or use the ledger) instead of redoing the work?
// Prints a compact timeline, whether recall was called, the snippets dir and a verdict. Needs the local llama server
// (default model, e.g. Inkling 2 Mini). Env: GOAL1 / GOAL2 override the prompts, CODEWORD overrides the codeword.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const codeword = process.env.CODEWORD ?? "LUMEN-47";
const goal1 = process.env.GOAL1 ?? `Create a file notes/entry.txt whose first line is exactly the codeword ${codeword} and whose second line briefly says it was written by the first run. Then tell me the codeword in your final answer.`;
const goal2 = process.env.GOAL2 ?? `What was the codeword from your previous run? Do NOT redo that work and do NOT read the project files first: use your recall tool (or your run ledger) to look it up, then tell me the codeword.`;

const cwd = resolve("tmp/smoke-think-rpc"); // gitignored scratch dir, recreated on every run
rmSync(cwd, { recursive: true, force: true });
mkdirSync(join(cwd, ".pi/think"), { recursive: true });
mkdirSync(join(cwd, ".pi/memory"), { recursive: true });
writeFileSync(join(cwd, ".pi/think/enabled"), "");

const pi = spawn("pi", ["--mode", "rpc", "--no-session", "-nc"], {
	cwd,
	stdio: ["pipe", "pipe", "inherit"],
	env: { ...process.env, PI_THINKER_VERBOSE: "1" },
});
const send = (o) => pi.stdin.write(JSON.stringify(o) + "\n");
const t0 = Date.now();
const log = (s) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s] ${s}`);
let buf = "";
let run = 1;
let settledCount = 0;
let recallCalls = 0;
let toolCalls = [];
let answers = [];
let settledAt = 0;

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
			if (e.method === "notify") log(`notify: ${String(e.message).slice(0, 160)}`);
			else send({ type: "extension_ui_response", id: e.id, cancelled: true });
		} else if (/tool_execution_start|tool_call/.test(e.type)) {
			const name = e.toolName ?? e.name ?? e.tool ?? "?";
			toolCalls.push(`${run}:${name}`);
			if (name === "recall") recallCalls++;
			log(`tool: ${name}`);
		} else if (e.type === "message_end" && e.message?.role === "assistant") {
			const textOf = (m) => (Array.isArray(m?.content) ? m.content.map((c) => c?.text ?? "").join("\n") : String(m?.content ?? ""));
			answers.push(textOf(e.message).slice(0, 200));
		} else if (e.type === "agent_start") log(`agent_start (run ${run})`);
		else if (e.type === "agent_settled") {
			settledCount++;
			log(`agent_settled (run ${run}, aborted=${e.aborted})`);
			if (run === 1 && !e.aborted) {
				run = 2;
				log("run 1 settled (collapsed); sending run 2 (recall question)");
				send({ type: "prompt", message: goal2 });
			} else settledAt = Date.now();
		}
	}
});

send({ type: "prompt", message: goal1 });

const timeout = setTimeout(() => finish("TIMEOUT"), 540_000);
const poll = setInterval(() => {
	if (settledAt && Date.now() - settledAt > 6000) finish("both runs settled");
}, 1000);
function finish(why) {
	clearTimeout(timeout);
	clearInterval(poll);
	log(`FINISH: ${why}`);
	pi.kill();
	console.log("\n=== verdict ===");
	console.log(`tool calls: ${toolCalls.join(", ") || "(none)"}`);
	console.log(`recall calls in run 2: ${toolCalls.filter((t) => t.startsWith("2:recall")).length}`);
	console.log(`run 2 final answer: ${answers.at(-1)?.slice(0, 300) ?? "(none)"}`);
	console.log(`answer contains codeword: ${answers.at(-1)?.includes(codeword) ? "YES" : "NO"}`);
	const snippets = join(cwd, ".pi/think/snippets");
	if (existsSync(snippets)) {
		for (const r of readdirSync(snippets)) {
			console.log(`snippets: .pi/think/snippets/${r} -> ${readdirSync(join(snippets, r)).join(", ")}`);
			for (const f of readdirSync(join(snippets, r))) {
				const body = readFileSync(join(snippets, r, f), "utf8");
				if (body.includes(codeword)) console.log(`  codeword found verbatim in ${f}`);
			}
		}
	} else console.log("snippets: (no .pi/think/snippets dir — run 1 did not collapse with snippets)");
	if (toolCalls.some((t) => t.startsWith("2:write") || t.startsWith("2:edit")) && answers.at(-1)?.includes(codeword))
		console.log("REDO SUSPECTED: run 2 wrote/edited instead of recalling");

	const failures = [];
	if (!toolCalls.some((t) => t.startsWith("2:recall"))) failures.push("run 2 did not use recall");
	if (!answers.at(-1)?.includes(codeword)) failures.push("run 2 answer does not contain the codeword");
	if (toolCalls.some((t) => t.startsWith("2:write") || t.startsWith("2:edit"))) failures.push("run 2 wrote/edited instead of recalling");
	if (!existsSync(snippets) || !readdirSync(snippets).length) failures.push("no snippets were saved in run 1");

	if (failures.length) {
		console.log(`FAIL: ${failures.join("; ")}`);
		process.exit(1);
	}
	console.log("PASS");
	process.exit(0);
}
