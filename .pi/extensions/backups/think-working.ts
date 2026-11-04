/**
 * think.ts — offloaded thinking via child process.
 *
 * Main session intercepts input before the agent loop starts.
 * The child process runs a full Pi agent with built-in tools and a
 * `report` tool. The child's JSON stream is parsed for the report
 * tool result. Handoff notes carry across rounds. Each turn is
 * persisted via appendEntry.
 */
import { spawn } from "node:child_process";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "@earendil-works/pi-ai";
import {
	defineTool,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

const SELF =
	"/home/yuvraj/projects/pi_test/.pi/extensions/think.ts";
const MAX_ROUNDS = 6;
const CHILD_RULES =
	"Finish by calling `report` once, alone. Keep `summary` short and human-facing.";

type Report = { summary: string; handoff?: string; done: boolean };
type Turn = { prompt: string; summary: string };
type Result = { ok: true; report: Report } | { ok: false; error: string };

export default function (pi: ExtensionAPI) {
	// ---- child process: register report tool ----
	if (process.env.PI_THINKER_CHILD === "1") {
		const reportTool = defineTool({
			name: "report",
			label: "Report",
			description:
				"Call once, alone, when finished or when you want a fresh context.",
			parameters: Type.Object({
				summary: Type.String({
					description:
						"What the human needs to know. ~100 words max.",
				}),
				handoff: Type.Optional(
					Type.String({
						description:
							"Notes for the next round. Hidden from human.",
					}),
				),
				done: Type.Boolean({
					description:
						"Set to true if the task is complete.",
				}),
			}),
			async execute(_toolCallId, params) {
				return {
					content: [{ type: "text", text: "ok" }],
					details: params,
					terminate: true,
				};
			},
		});
		pi.registerTool(reportTool);
		return;
	}

	// ---- main session: intercept input ----
	let turns: Turn[] = [];

	pi.on("session_start", (_e, ctx) => {
		turns = ctx.sessionManager
			.getEntries()
			.filter(
				(e: { type: string; customType?: string }) =>
					e.type === "custom" && e.customType === "thinker-turn",
			)
			.map((e: { data?: Turn }) => e.data!)
			.filter(Boolean);
	});

	pi.registerEntryRenderer<Turn>(
		"thinker-turn",
		(entry, _o, theme) => {
			const t = entry.data as Turn;
			const box = new Box(
				1,
				1,
				(s: string) => theme.bg("customMessageBg", s),
			);
			box.addChild(
				new Text(
					`${theme.fg("dim", "› " + t.prompt)}\n\n${t.summary}`,
					0,
					0,
				),
			);
			return box;
		},
	);

	pi.on("input", async (event, ctx) => {
		if (event.source !== "interactive" || event.text.startsWith("/")) {
			return { action: "continue" };
		}

		let carry: string | undefined;

		for (let round = 1; round <= MAX_ROUNDS; round++) {
			const history = turns
				.map((t) => `User: ${t.prompt}\nAssistant: ${t.summary}`)
				.join("\n\n");
			const prompt =
				(history
					? `Conversation so far (condensed):\n${history}\n\n`
					: "") +
				`Current request:\n${event.text}` +
				(carry ? `\n\nNotes from your previous round:\n${carry}` : "");

			const r = await runThinker(prompt, ctx);
			if (!r.ok) {
				ctx.ui.notify(`thinker failed: ${r.error}`, "error");
				return { action: "handled" };
			}

			const turn: Turn = {
				prompt: round === 1 ? event.text : "(continuing)",
				summary: r.report.summary,
			};
			turns.push(turn);
			pi.appendEntry<Turn>("thinker-turn", turn);

			if (r.report.done) break;
			carry = r.report.handoff ?? r.report.summary;
		}

		return { action: "handled" };
	});
}

function runThinker(
	prompt: string,
	ctx: ExtensionContext,
): Promise<Result> {
	return new Promise((resolve) => {
		const child = spawn(
			"pi",
			[
				"--mode",
				"json",
				"-p",
				"--no-session",
				"-ne",
				"-e",
				"builtin:llama.cpp",
				"-e",
				SELF,
				"-nc",
				"--tools",
				"read,bash,edit,write,grep,find,ls,report",
				"--provider",
				"llama.cpp",
				"--model",
				"HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P",
				"--append-system-prompt",
				CHILD_RULES,
			],
			{
				cwd: ctx.cwd,
				env: {
					...process.env,
					PI_THINKER_CHILD: "1",
				},
			},
		);

		let buf = "";
		let report: Report | undefined;
		let lastText = "";
		let stderr = "";

		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (d: string) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, i).replace(/\r$/, "");
				buf = buf.slice(i + 1);
				try {
					const ev = JSON.parse(line);
					if (
						ev.type === "tool_execution_end" &&
						ev.toolName === "report" &&
						!ev.isError
					) {
						report = ev.result.details;
					}
					if (ev.type === "message_end" && ev.message?.role === "assistant") {
						const t = (ev.message.content ?? [])
							.filter((b: { type: string }) => b.type === "text")
							.map((b: { text: string }) => b.text)
							.join("\n")
							.trim();
						if (t) lastText = t;
					}
				} catch {
					// ignore non-JSON lines
				}
			}
		});

		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (d: string) => {
			stderr += d;
		});

		child.on("close", (code: number | null) => {
			if (report) {
				resolve({ ok: true, report });
			} else if (code === 0 && lastText) {
				resolve({ ok: true, report: { summary: lastText, done: true } });
			} else {
				resolve({
					ok: false,
					error: `exit ${code}: ${stderr.slice(-800).trim() || "no report emitted"}`,
				});
			}
		});

		child.stdin.end(prompt);
	});
}
