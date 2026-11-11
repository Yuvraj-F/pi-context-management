/**
 * Thinker extension — every prompt runs in a sub-agent that reports back.
 *
 * Single path: each round spawns a headless `pi` child process
 * (normal discovery: project AGENTS.md + extensions, e.g. memory), streams
 * its JSON event output into a live widget (tool lines, latest text, usage),
 * and persists the round's transcript as a `thinker-activity` custom entry —
 * rendered like a normal agent session but NOT sent to the LLM context.
 * Only the child's final `report` findings enter the router context, as a
 * `thinker-turn` custom entry (rendered with markdown).
 *
 * Multi-round: if the child hands off before finishing, the parent re-prompts
 * a fresh child with the previous round's findings-so-far + handoff notes.
 * A round counts as a handoff when ANY of these is true:
 *   - the child's `report` carries a non-empty `handoff`
 *   - the child exited without calling `report`
 *   - the child was hard-killed after the deadline + grace period
 * The conversation history (previous final findings, raw user prompts) is
 * re-injected each round: the last few turns are kept (generously capped),
 * older turns are truncated and included while the history stays under budget.
 *
 * The child runs with a deadline (default 600s). When it's near, the child
 * extension steers it to hand off. Once the child has called `report`, the
 * deadline can no longer fire. The parent additionally hard-kills a child that
 * is still running after deadline + grace.
 *
 * Commands: /think [on|off|stop], /thinker
 *
 * Env: PI_THINKER_MAX_ROUNDS (4), PI_THINKER_TIME_LIMIT_MS (600000),
 *      PI_THINKER_WARN_AT (0.75), PI_THINKER_KILL_GRACE_MS (60000),
 *      PI_THINKER_HISTORY_CHARS (24000), PI_THINKER_HISTORY_TURNS (8),
 *      PI_THINKER_HISTORY_RECENT (2), PI_THINKER_HISTORY_TURN_CHARS (4000),
 *      PI_THINKER_TRANSCRIPT_CHARS (100000).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { Box, Text, Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";

const SELF = fileURLToPath(import.meta.url);
const MAX_ROUNDS = envNumber("PI_THINKER_MAX_ROUNDS", 4);
const TIME_LIMIT_MS = envNumber("PI_THINKER_TIME_LIMIT_MS", 600_000);
const WARN_AT = Math.min(envNumber("PI_THINKER_WARN_AT", 0.75), 0.95);
const KILL_GRACE_MS = envNumber("PI_THINKER_KILL_GRACE_MS", 60_000);
const HISTORY_BUDGET_CHARS = envNumber("PI_THINKER_HISTORY_CHARS", 24_000);
const HISTORY_MAX_TURNS = envNumber("PI_THINKER_HISTORY_TURNS", 8);
const HISTORY_RECENT_TURNS = envNumber("PI_THINKER_HISTORY_RECENT", 2);
const HISTORY_TURN_CHARS = envNumber("PI_THINKER_HISTORY_TURN_CHARS", 4_000);
const TRANSCRIPT_MAX_CHARS = envNumber("PI_THINKER_TRANSCRIPT_CHARS", 100_000);

// Safety caps. The prompt is passed as a single argv entry; Linux limits one
// argument to 128 KiB (MAX_ARG_STRLEN), so keep the whole prompt well below it.
const RECENT_TURN_CHARS = 40_000;
const CARRY_FINDINGS_CHARS = 30_000;
const PROMPT_MAX_CHARS = 90_000;

function envNumber(name: string, fallback: number): number {
	const v = Number(process.env[name]);
	return Number.isFinite(v) && v > 0 ? v : fallback;
}

type Turn = { prompt: string; summary: string };
type Report = { findings: string; handoff?: string };
type ActivityBlock =
	| { type: "text"; text: string }
	| { type: "tool"; name: string; isError: boolean };
type Activity = { blocks: ActivityBlock[] };
type Result =
	| { kind: "done"; findings: string }
	| { kind: "handoff"; findings: string; notes: string }
	| { kind: "error"; error: string };

const REPORT_RULES = `
CRITICAL: You MUST call the \`report\` tool with your final findings before ending your turn.
Your findings are only delivered to the user through that tool call — any text you write is discarded.
Keep findings focused and complete; there is no length limit.
If the task is finished, leave \`handoff\` out entirely: a non-empty \`handoff\` starts another round.
If you must stop before the task is finished, put your partial results in \`findings\` and what remains in \`handoff\`.
`;

const DEADLINE_RULES = `
You have limited time and a deadline.
When you receive a deadline warning, you cannot do any more research or investigation.
Instead shift your entire focus to organising a report:
- findings: what you have so far, complete and self-contained
- handoff: what remains, what you were doing, and any and all context needed to continue
Do NOT keep working after the warning.
`;

const WARN_TEXT =
	`⏰ DEADLINE WARNING: you have used ${Math.round(WARN_AT * 100)}% of your total available time.\n` +
	`Immediately call report with findings (what you have so far, complete and self-contained) and handoff (what remains, what you were doing, and any and all context needed to continue). Do NOT keep working after this warning.`;
const FINAL_TEXT = `🛑 DEADLINE: your time limit is up. Call report NOW with your findings and handoff notes.`;

const CHILD_RULES = REPORT_RULES + DEADLINE_RULES + ` After calling report, stop — the session ends.\n`;

function envBool(name: string, fallback: boolean): boolean {
	const v = process.env[name];
	if (v === undefined || v === "") return fallback;
	return ["1", "true", "yes", "on"].includes(v.toLowerCase());
}

function thinkerDir(cwd: string): string {
	return join(cwd, ".pi", "think");
}
function thinkerEnabled(cwd: string): boolean {
	return envBool("PI_THINKER", false) || existsSync(join(thinkerDir(cwd), "enabled"));
}

function normalizeReport(raw: unknown): Report | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const findings = typeof o.findings === "string" ? o.findings.trim() : "";
	const handoff = typeof o.handoff === "string" ? o.handoff.trim() : "";
	if (!findings && !handoff) return null;
	return { findings, handoff: handoff || undefined };
}

function fmtTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function clip(s: string, max: number): string {
	return s.length > max ? s.slice(0, max) + "\n…[truncated]" : s;
}

function renderTurn(t: Turn, maxChars: number): string {
	return `User: ${t.prompt}\nAssistant: ${clip(t.summary, maxChars)}`;
}

/**
 * Format history. The last `recentCount` turns are always included (each
 * capped at RECENT_TURN_CHARS as a safety net); older turns are truncated to
 * HISTORY_TURN_CHARS and included newest-first while the total stays under
 * HISTORY_BUDGET_CHARS.
 */
function formatHistory(turns: Turn[], recentCount: number): string {
	const n = turns.length;
	if (n === 0) return "";
	const start = Math.max(0, n - HISTORY_MAX_TURNS);
	const recentStart = Math.max(start, n - recentCount);
	const recent: string[] = [];
	let total = 0;
	for (let i = n - 1; i >= recentStart; i--) {
		const s = renderTurn(turns[i], RECENT_TURN_CHARS);
		recent.push(s);
		total += s.length + 2;
	}
	const older: string[] = [];
	for (let i = recentStart - 1; i >= start; i--) {
		const s = renderTurn(turns[i], HISTORY_TURN_CHARS);
		if (total + s.length + 2 > HISTORY_BUDGET_CHARS) break;
		total += s.length + 2;
		older.push(s);
	}
	older.reverse();
	return [...older, ...recent.reverse()].join("\n\n");
}

function lastLine(text: string): string {
	const lines = text.trim().split("\n");
	return lines[lines.length - 1] ?? "";
}

function transcriptTail(blocks: ActivityBlock[], current: string, max = 3000): string {
	const parts: string[] = [];
	for (const b of blocks) if (b.type === "text") parts.push(b.text);
	if (current.trim()) parts.push(current.trim());
	const text = parts.join("\n\n").trim();
	if (!text) return "(no output)";
	return text.length > max ? "…" + text.slice(-max) : text;
}

function carryText(findings: string, notes: string): string {
	return (
		(findings ? `Findings so far:\n${clip(findings, CARRY_FINDINGS_CHARS)}\n\n` : "") +
		`Remaining work / handoff notes:\n${notes}`
	);
}

function incompleteSummary(p: { findings: string; notes: string }, rounds: number): string {
	return (
		`${p.findings || "(no findings yet)"}\n\n` +
		`> ⚠️ **Incomplete after ${rounds} round(s).** Remaining work / notes:\n> ` +
		p.notes.replace(/\n/g, "\n> ")
	);
}

function markdownThemeFor(theme: Theme): MarkdownTheme {
	return {
		heading: (t) => theme.bold(theme.fg("accent", t)),
		link: (t) => theme.fg("accent", t),
		linkUrl: (t) => theme.fg("dim", t),
		code: (t) => theme.fg("accent", t),
		codeBlock: (t) => t,
		codeBlockBorder: (t) => theme.fg("dim", t),
		quote: (t) => theme.fg("dim", t),
		quoteBorder: (t) => theme.fg("dim", t),
		hr: (t) => theme.fg("dim", t),
		listBullet: (t) => theme.fg("accent", t),
		bold: (t) => theme.bold(t),
		italic: (t) => theme.italic(t),
		strikethrough: (t) => theme.strikethrough(t),
		underline: (t) => theme.underline(t),
	};
}

// ── Process bookkeeping (parent) ────────────────────────────────────────────

// The extension can be loaded twice in the child (global symlink + `-e`).
// globalThis is shared across module instances, so guard with a global symbol.
const CHILD_GUARD = Symbol.for("pi-thinker.child-loaded");

let activeChild: ChildProcess | undefined;
let exitHookInstalled = false;

function installExitHook() {
	if (exitHookInstalled) return;
	exitHookInstalled = true;
	process.on("exit", () => {
		try { activeChild?.kill("SIGKILL"); } catch { /* already gone */ }
	});
}

function killChild(c: ChildProcess) {
	try { c.kill("SIGTERM"); } catch { /* already gone */ }
	const t = setTimeout(() => {
		try { c.kill("SIGKILL"); } catch { /* already gone */ }
	}, 5000);
	t.unref?.();
	c.once("close", () => clearTimeout(t));
}

export default function (pi: ExtensionAPI) {
	// ── Child mode: the child process loads this extension too; register only
	// the report tool and deadline steering, then bail out.
	if (process.env.PI_THINKER_CHILD === "1") {
		const g = globalThis as any;
		if (g[CHILD_GUARD]) return; // second load in the same process: register nothing
		g[CHILD_GUARD] = true;

		let reported = false;
		let armed = false;
		const timers: NodeJS.Timeout[] = [];
		const clearTimers = () => {
			for (const t of timers) clearTimeout(t);
			timers.length = 0;
		};
		const arm = (fn: () => void, ms: number) => {
			const t = setTimeout(fn, ms);
			t.unref?.(); // never keep the process alive just for a deadline timer
			timers.push(t);
		};
		const steer = (content: string) => {
			if (reported) return;
			pi.sendMessage({ customType: "thinker-deadline", content, display: true }, { deliverAs: "steer", triggerTurn: true });
		};
		// Arm the deadline once, for the whole child process (not per turn).
		pi.on("agent_start", () => {
			if (armed || reported) return;
			armed = true;
			arm(() => steer(WARN_TEXT), TIME_LIMIT_MS * WARN_AT);
			arm(() => steer(FINAL_TEXT), TIME_LIMIT_MS);
		});
		pi.on("message_update", (event: any) => {
			if (reported) return;
			const content = event?.message?.content;
			if (Array.isArray(content) && content.some((b: any) => b.type === "toolCall" && b.name === "report")) {
				reported = true;
				clearTimers();
			}
		});
		pi.registerTool({
			name: "report",
			label: "Report",
			description:
				"Report your findings to the router. Call this exactly once at the end of your work. Leave `handoff` out when the task is finished.",
			parameters: Type.Object({
				findings: Type.String({ description: "Your findings and conclusions (complete, self-contained)" }),
				handoff: Type.Optional(
					Type.String({ description: "Only if you are stopping before finishing: what remains and the context needed to continue" }),
				),
			}),
			execute: async (_toolCallId: string, params: any) => {
				reported = true;
				clearTimers();
				return { content: [{ type: "text", text: "Report received." }], details: params, terminate: true };
			},
		});
		return;
	}

	// ── Parent mode: the router.

	installExitHook();

	let turns: Turn[] = [];
	let busy = false;
	let stopRequested = false;

	pi.on("session_start", (_event, ctx) => {
		turns = ctx.sessionManager
			.getEntries()
			.filter((e: any) => e.type === "custom" && e.customType === "thinker-turn" && e.data?.summary)
			.map((e: any) => ({ prompt: String(e.data.prompt ?? ""), summary: String(e.data.summary) }));
	});

	pi.registerCommand("think", {
		description: "Toggle the thinker for this project (on|off), stop a running round (stop), or show status",
		handler: async (args: string, ctx) => {
			const arg = args.trim();
			if (!arg) {
				const enabled = thinkerEnabled(ctx.cwd);
				ctx.ui.notify(
					enabled
						? `thinker: ON for ${ctx.cwd} — every prompt runs in a sub-agent that reports back (${turns.length} turn(s) in history). \`/think off\` to pause, \`/think stop\` to abort a running round.`
						: "thinker: OFF for this project. `/think on` to enable.",
					"info",
				);
				return;
			}
			if (arg === "on") {
				ctx.ui.notify(enableThinker(ctx.cwd), "info");
			} else if (arg === "off") {
				rmSync(join(thinkerDir(ctx.cwd), "enabled"), { force: true });
				ctx.ui.notify("thinker: disabled for this project.", "info");
			} else if (arg === "stop") {
				if (activeChild) {
					stopRequested = true;
					killChild(activeChild);
					ctx.ui.notify("thinker: stopping the running round…", "info");
				} else {
					ctx.ui.notify("thinker: nothing is running.", "info");
				}
			} else {
				ctx.ui.notify("Usage: /think [on|off|stop]", "warning");
			}
		},
	});

	pi.registerCommand("thinker", {
		description: "Show the conversation history the thinker will re-inject",
		handler: async (_args, ctx) => {
			if (turns.length === 0) {
				ctx.ui.notify("No thinker history yet.", "info");
				return;
			}
			const history = formatHistory(turns, HISTORY_RECENT_TURNS);
			const shown = history.length > 6000 ? "…" + history.slice(-6000) : history;
			ctx.ui.notify(
				`Thinker history (${turns.length} turn(s), ${history.length} chars re-injected${history.length > 6000 ? ", showing the last 6000" : ""}):\n\n${shown}`,
				"info",
			);
		},
	});

	// Transcript of a child round (tool calls + assistant text) — rendered like
	// a normal agent session, but NOT sent to the LLM context.
	pi.registerEntryRenderer<Activity>("thinker-activity", (entry, _o, theme) => {
		const activity = entry.data as Activity;
		const box = new Box(1, 1, (s: string) => theme.bg("customMessageBg", s));
		const mdTheme = markdownThemeFor(theme);
		for (const b of activity.blocks) {
			if (b.type === "text") {
				box.addChild(new Markdown(b.text, 0, 0, mdTheme));
			} else {
				box.addChild(new Text(theme.fg("dim", `  ${b.isError ? "✗" : "✓"} ${b.name}`), 0, 0));
			}
		}
		return box;
	});

	// Final findings of a round — markdown-rendered, enters context only via
	// the history re-injection (not this entry).
	pi.registerEntryRenderer<Turn>("thinker-turn", (entry, _o, theme) => {
		const t = entry.data as Turn;
		const box = new Box(1, 1, (s: string) => theme.bg("customMessageBg", s));
		box.addChild(new Text(theme.fg("dim", "› " + t.prompt), 0, 0));
		box.addChild(new Markdown(t.summary, 0, 0, markdownThemeFor(theme)));
		return box;
	});

	function buildPrompt(request: string, round: number, carry?: string): string {
		const continuation = carry
			? `\n\nContinuation — round ${round} of max ${MAX_ROUNDS}. Your previous round ran out of time and handed off the notes below. ` +
				`Continue from them; do not redo work they mark as done. Your final \`findings\` must be complete and self-contained ` +
				`(fold in the findings so far).` +
				(round === MAX_ROUNDS ? ` This is the FINAL round: deliver complete findings now and do not hand off.` : "") +
				`\n${carry}`
			: "";
		let history = formatHistory(turns, HISTORY_RECENT_TURNS);
		const room = PROMPT_MAX_CHARS - request.length - continuation.length - 200;
		if (history.length > room) {
			history = room > 500 ? "…[earlier history trimmed]\n" + history.slice(history.length - room) : "";
		}
		return (
			(history ? `Conversation so far (previous final findings):\n${history}\n\n` : "") +
			`Current request:\n${request}` +
			continuation
		);
	}

	function saveTurn(prompt: string, summary: string) {
		turns.push({ prompt, summary });
		pi.appendEntry("thinker-turn", { prompt, summary });
	}

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive" || event.text.startsWith("/")) return { action: "continue" };
		if (!thinkerEnabled(ctx.cwd)) return { action: "continue" };
		if (busy) {
			ctx.ui.notify("Thinker is already running. Wait for it to finish (or `/think stop`) before sending the next prompt.", "warning");
			return { action: "handled" };
		}
		const provider = ctx.model?.provider ?? "";
		const modelId = ctx.model?.id ?? "";
		if (!provider || !modelId) {
			ctx.ui.notify("Thinker needs a model to match; none is set.", "error");
			return { action: "handled" };
		}

		busy = true;
		stopRequested = false;
		const usage = { input: 0, output: 0, cacheRead: 0 };
		const request = event.text; // raw user prompt — this is what goes into history

		try {
			let carry: string | undefined;
			let pending: { findings: string; notes: string } | undefined;
			let done = false;
			let roundsRun = 0;

			for (let round = 1; round <= MAX_ROUNDS; round++) {
				roundsRun = round;
				const prompt = buildPrompt(request, round, carry);
				const blocks: ActivityBlock[] = [];
				const r = await runThinker(prompt, provider, modelId, ctx, round, usage, blocks);

				if (blocks.length > 0) pi.appendEntry("thinker-activity", { blocks });

				if (r.kind === "done") {
					saveTurn(request, r.findings);
					done = true;
					break;
				}
				if (r.kind === "error") {
					ctx.ui.notify(`Thinker error: ${r.error}`, "error");
					break;
				}
				// Handoff: remember what we have and continue with a fresh child.
				pending = { findings: r.findings, notes: r.notes };
				carry = carryText(r.findings, r.notes);
				if (round < MAX_ROUNDS) ctx.ui.notify(`Round ${round} handed off — starting round ${round + 1}`, "info");
			}

			// Out of rounds (or an error after a handoff): keep whatever we have so
			// the next prompt's history knows the work was only partly done.
			if (!done && pending && !stopRequested) {
				saveTurn(request, incompleteSummary(pending, roundsRun));
				ctx.ui.notify(`Thinker stopped after ${roundsRun} round(s) with unfinished work; partial findings saved.`, "warning");
			}
		} finally {
			busy = false;
			ctx.ui.setWidget("thinker", undefined);
		}
		return { action: "handled" };
	});

	async function runThinker(
		prompt: string,
		provider: string,
		modelId: string,
		ctx: any,
		round: number,
		usage: { input: number; output: number; cacheRead: number },
		blocks: ActivityBlock[],
	): Promise<Result> {
		const args = ["--mode", "json", "-p", "--no-session"];
		if (provider === "llama.cpp") args.push("-e", "builtin:llama.cpp");
		args.push(
			"-e", SELF,
			"--provider", provider,
			"--model", modelId,
			"--append-system-prompt", CHILD_RULES,
			prompt,
		);

		const child = spawn("pi", args, {
			cwd: ctx.cwd,
			env: { ...process.env, PI_THINKER_CHILD: "1" },
			stdio: ["ignore", "pipe", "pipe"],
		});
		activeChild = child;

		let report: Report | null = null;
		let stderr = "";
		let currentText = "";
		let currentTool: string | undefined;
		let transcriptChars = 0;
		let timedOut = false;
		const toolLines: string[] = [];
		const roundStart = Date.now();

		const showWidget = () => {
			const left = Math.ceil((roundStart + TIME_LIMIT_MS - Date.now()) / 1000);
			const lines = [
				`🧠 Thinker — ${provider}/${modelId} (round ${round}/${MAX_ROUNDS}) · ⏱ ${left > 0 ? `${left}s left` : "deadline passed"}`,
			];
			lines.push(...toolLines.slice(-8).map((l) => "   " + l));
			if (currentTool) lines.push("   ⋯ " + currentTool);
			if (currentText) lines.push("   ▶ " + lastLine(currentText));
			lines.push(`   📊 in ${fmtTokens(usage.input)} · out ${fmtTokens(usage.output)}${usage.cacheRead > 0 ? ` · cache ${fmtTokens(usage.cacheRead)}` : ""}`);
			ctx.ui.setWidget("thinker", lines);
		};
		showWidget();

		return new Promise<Result>((resolve) => {
			let buf = "";
			let reportArgs: any;
			let settled = false;

			// Keep the countdown ticking even when the child is quiet.
			const ticker = setInterval(showWidget, 1000);
			// Hard stop: the steering messages are only a request.
			const hardTimer = setTimeout(() => {
				timedOut = true;
				killChild(child);
			}, TIME_LIMIT_MS + KILL_GRACE_MS);

			const finish = (r: Result) => {
				if (settled) return;
				settled = true;
				clearInterval(ticker);
				clearTimeout(hardTimer);
				if (activeChild === child) activeChild = undefined;
				resolve(r);
			};

			const handleLine = (raw: string) => {
				const line = raw.replace(/\r$/, "").trim();
				if (!line) return;
				let ev: any;
				try { ev = JSON.parse(line); } catch { return; }
				switch (ev.type) {
					case "tool_execution_start":
						currentTool = ev.toolName ?? "tool";
						if (ev.toolName === "report") reportArgs = ev.args;
						break;
					case "tool_execution_end": {
						const name = ev.toolName ?? "tool";
						if (name !== "report") {
							blocks.push({ type: "tool", name, isError: !!ev.isError });
							toolLines.push(ev.isError ? `✗ ${name}` : `✓ ${name}`);
						}
						if (name === "report" && !ev.isError) {
							const r = normalizeReport(ev.result?.details ?? reportArgs);
							if (r) report = r;
						}
						currentTool = undefined;
						break;
					}
					case "message_update":
						if (ev.assistantMessageEvent?.type === "text_delta" && ev.assistantMessageEvent.delta) {
							currentText += ev.assistantMessageEvent.delta;
						}
						break;
					case "message_end":
						if (ev.message?.role === "assistant") {
							const text = (ev.message.content ?? [])
								.filter((b: any) => b.type === "text")
								.map((b: any) => b.text ?? "")
								.join("\n")
								.trim();
							if (text && transcriptChars < TRANSCRIPT_MAX_CHARS) {
								blocks.push({ type: "text", text });
								transcriptChars += text.length;
							}
							const u = ev.message.usage;
							if (u) {
								usage.input += u.input ?? 0;
								usage.output += u.output ?? 0;
								usage.cacheRead += u.cacheRead ?? 0;
							}
							currentText = "";
						}
						break;
				}
				showWidget();
			};

			child.stdout.on("data", (chunk: Buffer) => {
				buf += chunk.toString("utf-8");
				let nl: number;
				while ((nl = buf.indexOf("\n")) !== -1) {
					handleLine(buf.slice(0, nl));
					buf = buf.slice(nl + 1);
				}
			});
			child.stderr.on("data", (chunk: Buffer) => {
				stderr += chunk.toString("utf-8");
			});

			child.on("error", (err: Error) => {
				finish({ kind: "error", error: `spawn error: ${err.message}` });
			});
			child.on("close", (code: number | null) => {
				// Flush a final line that had no trailing newline (may be the report).
				if (buf.trim()) handleLine(buf);
				buf = "";
				// If the report's tool_execution_end was lost, fall back to its start args.
				if (!report && reportArgs) report = normalizeReport(reportArgs);

				if (report) {
					const rep: Report = report;
					finish(
						rep.handoff
							? { kind: "handoff", findings: rep.findings, notes: rep.handoff }
							: { kind: "done", findings: rep.findings || "(no findings)" },
					);
					return;
				}
				if (stopRequested) {
					finish({ kind: "error", error: "stopped by user" });
					return;
				}
				if (timedOut || code === 0 || code === null) {
					const why = timedOut
						? "the round was killed after exceeding its time limit"
						: "the round ended without calling report";
					finish({
						kind: "handoff",
						findings: "",
						notes: `Previous round (${round}/${MAX_ROUNDS}): ${why}. Last output before it ended:\n${transcriptTail(blocks, currentText)}`,
					});
					return;
				}
				finish({ kind: "error", error: `child exited with code ${code}. stderr: ${stderr.slice(-500)}` });
			});
		});
	}

	function enableThinker(cwd: string): string {
		const dir = thinkerDir(cwd);
		mkdirSync(dir, { recursive: true });
		const gi = join(dir, ".gitignore");
		if (!existsSync(gi)) writeFileSync(gi, "*\n");
		writeFileSync(join(dir, "enabled"), "");
		return "thinker: enabled for this project. Every prompt now runs in a sub-agent that reports back (`/think off` to pause).";
	}
}
