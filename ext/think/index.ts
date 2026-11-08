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
 * Multi-round: if the child hands off before finishing (deadline), the parent
 * re-prompts it with the previous round's handoff notes. The conversation
 * history (previous final findings) is re-injected each round: the last
 * `round` turns are kept untruncated; older turns are truncated and included
 * while the history stays under the budget (default 24k chars).
 *
 * The child runs with a deadline (default 600s). When it's near, the child
 * extension steers it to hand off. Once the child has called `report`, the
 * deadline can no longer fire.
 *
 * Env: PI_THINKER_MAX_ROUNDS (4), PI_THINKER_TIME_LIMIT_MS (600000),
 *      PI_THINKER_WARN_AT (0.75), PI_THINKER_HISTORY_CHARS (24000),
 *      PI_THINKER_TRANSCRIPT_CHARS (100000).
 */

import { spawn } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { Box, Text, Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";

const SELF = fileURLToPath(import.meta.url);
const MAX_ROUNDS = envNumber("PI_THINKER_MAX_ROUNDS", 4);
const TIME_LIMIT_MS = envNumber("PI_THINKER_TIME_LIMIT_MS", 600_000);
const WARN_AT = envNumber("PI_THINKER_WARN_AT", 0.75);
const HISTORY_BUDGET_CHARS = envNumber("PI_THINKER_HISTORY_CHARS", 24_000);
const HISTORY_MAX_TURNS = envNumber("PI_THINKER_HISTORY_TURNS", 8);
const TRANSCRIPT_MAX_CHARS = envNumber("PI_THINKER_TRANSCRIPT_CHARS", 100_000);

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
type Result = { ok: true; report: Report } | { ok: false; error: string };

const LIMIT_LABEL = Math.round(TIME_LIMIT_MS / 1000) + "s";

const REPORT_RULES = `
CRITICAL: You MUST call the \`report\` tool with your final findings before ending your turn.
Your findings are only delivered to the user through that tool call — any text you write is discarded.
Keep findings focused and complete; there is no length limit.
If you need to stop before the task is finished, put your notes in the \`handoff\` field instead of \`findings\`.
`;

const DEADLINE_RULES = `
You have limited time and a deadline.
When you receive a deadline warning, you cannot do anymore research or investigation. 
Instead shift your entire focus to organising a report:  
- findings: what you have so far, complete and self-contained
- handoff: what remains, what you were doing, and any and all context needed to continue
Do NOT keep working after the warning.
`;

const WARN_TEXT = `⏰ DEADLINE WARNING: you have used ${(1 - WARN_AT)*100}% of your total available time limit.
` +
	`Immediately call report with findings (what you have so far, complete and self-contained) and handoff (what remains, what you were doing, and any and all context needed to continue). Do NOT keep working after this warning.`;
const FINAL_TEXT = `🛑 DEADLINE: your time limit is up. Call report NOW with your findings and handoff notes.`;

const CHILD_RULES = REPORT_RULES + DEADLINE_RULES +
	` After calling report, stop — the session ends.\n`;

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
	return { findings: findings || "(no findings)", handoff: handoff || undefined };
}

function fmtTokens(n: number): string {
	return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/**
 * Render one turn. `untruncated` keeps the full findings; otherwise findings
 * are capped (prompt is always kept).
 */
function renderTurn(t: Turn, untruncated: boolean): string {
	const s = !untruncated && t.summary.length > HISTORY_BUDGET_CHARS
		? t.summary.slice(0, HISTORY_BUDGET_CHARS) + "\n…[truncated]"
		: t.summary;
	return `User: ${t.prompt}\nAssistant: ${s}`;
}

/**
 * Format history: the last `untruncCount` turns are always kept untruncated
 * (the current request is re-appended separately, so for round n this is the
 * previous prompt's turn plus the n-1 handoff turns); older turns are
 * truncated and included newest-first while the total stays under the budget.
 */
function formatHistory(turns: Turn[], untruncCount: number): string {
	const n = turns.length;
	if (n === 0) return "";
	const start = Math.max(0, n - HISTORY_MAX_TURNS);
	const recentStart = Math.max(start, n - untruncCount);
	const recent: string[] = [];
	let total = 0;
	for (let i = n - 1; i >= recentStart; i--) {
		const s = renderTurn(turns[i], true);
		recent.push(s);
		total += s.length + 2;
	}
	const older: string[] = [];
	for (let i = recentStart - 1; i >= start; i--) {
		const s = renderTurn(turns[i], false);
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

// Child extension can be loaded twice (global symlink + `-e`); arm timers once.
let childArmed = false;

export default function (pi: ExtensionAPI) {
	// ── Child mode: the child process loads this extension too; register only
	// the report tool and deadline steering, then bail out.
	if (process.env.PI_THINKER_CHILD === "1") {
		let reported = false;
		const timers: NodeJS.Timeout[] = [];
		const clearTimers = () => {
			for (const t of timers) clearTimeout(t);
			timers.length = 0;
		};
		const steer = (content: string) => {
			if (reported) return;
			pi.sendMessage({ customType: "thinker-deadline", content, display: true }, { deliverAs: "steer", triggerTurn: true });
		};
		pi.on("agent_start", () => {
			if (childArmed || reported || TIME_LIMIT_MS <= 0) return;
			childArmed = true;
			const start = Date.now();
			timers.push(setTimeout(() => steer(WARN_TEXT), Math.max(0, TIME_LIMIT_MS * WARN_AT - (Date.now() - start))));
			timers.push(setTimeout(() => steer(FINAL_TEXT), Math.max(0, TIME_LIMIT_MS - (Date.now() - start))));
		});
		// Arm the deadline once, for the whole child process (not per turn).
		pi.on("message_update", (event: any) => {
			if (reported || timers.length === 0) return;
			const content = event?.message?.content;
			if (Array.isArray(content) && content.some((b: any) => b.type === "toolCall" && b.name === "report")) {
				reported = true;
				clearTimers();
			}
		});
		pi.registerTool({
			name: "report",
			label: "Report",
			description: "Report your final findings to the router. Call this exactly once at the end of your work.",
			parameters: Type.Object({
				findings: Type.String({ description: "Your final findings and conclusions (complete, self-contained)" }),
				handoff: Type.Optional(Type.String({ description: "Notes if you are stopping before finishing" })),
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

	let turns: Turn[] = [];

	pi.on("session_start", (_event, ctx) => {
		turns = ctx.sessionManager
			.getEntries()
			.filter((e: any) => e.type === "custom" && e.customType === "thinker-turn" && e.data?.summary)
			.map((e: any) => ({ prompt: String(e.data.prompt ?? ""), summary: String(e.data.summary) }));
	});

	pi.registerCommand("think", {
		description: "Toggle the thinker for this project, or show status",
		handler: async (args: string, ctx) => {
			const arg = args.trim();
			if (!arg) {
				const enabled = thinkerEnabled(ctx.cwd);
				ctx.ui.notify(
					enabled
						? `thinker: ON for ${ctx.cwd} — every prompt runs in a sub-agent that reports back (${turns.length} turn(s) in history). \`/think off\` to pause.`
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
			} else {
				ctx.ui.notify("Usage: /think [on|off]", "warning");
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
			const history = formatHistory(turns, Math.max(1, 1));
			ctx.ui.notify(`Thinker history (${turns.length} turn(s), ~${history.length} chars):\n\n${history}`, "info");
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

	let busy = false;

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive" || event.text.startsWith("/")) return { action: "continue" };
		if (!thinkerEnabled(ctx.cwd)) return { action: "continue" };
		if (busy) {
			ctx.ui.notify("Thinker is already running. Wait for it to finish before sending the next prompt.", "warning");
			return { action: "handled" };
		}
		const provider = ctx.model?.provider ?? "";
		const modelId = ctx.model?.id ?? "";
		if (!provider || !modelId) {
			ctx.ui.notify("Thinker needs a model to match; none is set.", "error");
			return { action: "handled" };
		}

		busy = true;
		const usage = { input: 0, output: 0, cacheRead: 0 };

		try {
			let carry: string | undefined;
			let gotReport = false;
			for (let round = 1; round <= MAX_ROUNDS; round++) {
				const history = formatHistory(turns, Math.max(1, round));
				const prompt =
					(history ? `Conversation so far (previous final findings):\n${history}\n\n` : "") +
					`Current request:\n${event.text}` +
					(carry ? `\n\nContinuation — round ${round} of max ${MAX_ROUNDS}. Your previous round ran out of time and handed off these notes. Continue from them; do not redo work they mark as done:\n${carry}` : "");
				const blocks: ActivityBlock[] = [];
				const r = await runThinker(prompt, provider, modelId, ctx, round, usage, blocks);

				applyResult(r, prompt, blocks, ctx);
				if (r.ok) { gotReport = true; break; }
				if (!r.ok && r.error.startsWith("HANDOFF:")) {
					carry = r.error.replace(/^HANDOFF:\s*/, "");
					ctx.ui.notify(`Round ${round} handed off — starting round ${round + 1}`, "info");
					continue;
				}
				break;
			}
			if (!gotReport) {
				ctx.ui.notify("Thinker finished without findings.", "error");
			}
		} finally {
			busy = false;
			ctx.ui.setWidget("thinker", undefined);
		}
		return { action: "handled" };
	});

	function applyResult(r: Result, prompt: string, blocks: ActivityBlock[], ctx: any) {
		if (blocks.length > 0) {
			pi.appendEntry("thinker-activity", { blocks });
		}
		if (r.ok) {
			turns.push({ prompt, summary: r.report.findings });
			pi.appendEntry("thinker-turn", { prompt, summary: r.report.findings });
		} else if (!r.error.startsWith("HANDOFF:")) {
			ctx.ui.notify(`Thinker error: ${r.error}`, "error");
		}
		// Handoff rounds: transcript is persisted above; no turn entry.
	}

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

		let report: Report | null = null;
		let stderr = "";
		let currentText = "";
		let currentTool: string | undefined;
		let transcriptChars = 0;
		const toolLines: string[] = [];
		const roundStart = Date.now();

		const showWidget = () => {
			const left = Math.max(0, Math.ceil((roundStart + TIME_LIMIT_MS - Date.now()) / 1000));
			const lines = [
				`🧠 Thinker — ${provider}/${modelId} (round ${round}/${MAX_ROUNDS}) · ⏱ ${left}s left`,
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
				resolve({ ok: false, error: `spawn error: ${err.message}` });
			});
			child.on("close", (code: number | null) => {
				if (report) {
					resolve({ ok: true, report });
					return;
				}
				if (code === 0 || code === null) {
					resolve({
						ok: false,
						error: `HANDOFF: child exited without a report (round ${round}/${MAX_ROUNDS}).`,
					});
					return;
				}
				resolve({ ok: false, error: `child exited with code ${code}. stderr: ${stderr.slice(-500)}` });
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
