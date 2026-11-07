/**
 * think.ts — offloaded thinking via child process.
 *
 * The main session intercepts interactive input and spawns a child Pi process
 * that runs a full agent loop with tools plus a `report` tool. Two modes:
 *
 *  - interactive (default when this session runs inside tmux): the child is
 *    launched in a new tmux pane split BELOW this pane, so the user can watch
 *    the sub-agent's thinking live (and type into it). The result is delivered
 *    as soon as the child calls `report` — or if the user closes the pane
 *    first — and the turn is persisted. The child pane is left open for
 *    reading; the window has tmux mouse enabled so clicking a pane focuses it,
 *    and C-b & closes it.
 *  - headless (LEGACY / UNUSED; only with PI_THINKER_HEADLESS=1): the
 *    child runs `pi --mode json -p` and its JSON stream is parsed for the
 *    report tool result. Without the opt-in, no tmux = error.
 *
 * Deadline (interactive): each round has a budget (PI_THINKER_TIME_LIMIT_MS,
 * default 3 min). The child's own copy of this extension steers a strict
 * TIME WARNING at PI_THINKER_WARN_AT of the budget (default 0.75 = 25% left)
 * and a TIME IS UP message at 100%; the child then reports either done
 * (conclusions) or done=false + `handoff`. done=false starts a fresh round
 * seeded with the handoff (up to MAX_ROUNDS). There is no deadline kill: if
 * no report arrives within PI_THINKER_GRACE_MS after the budget, we simply
 * keep waiting for the report or the pane to die (the child's two deadline
 * warnings steer it; a mid-write kill would lose in-flight work).
 *
 * The `report` tool carries the agent's FINAL conclusions and findings only
 * (no length limit, no reasoning/exploration). Thinking blocks are never
 * captured: only assistant `text` blocks and the report arguments are read.
 *
 * Headless runs have no deadline kill either (0 disables the limit): the
 * child settles via its report or exit, and `deadline` only drives the
 * widget countdown.
 *
 * Each turn is persisted via appendEntry("thinker-turn") and rendered by a
 * custom renderer. History of previous turns (last HISTORY_MAX_TURNS, each
 * truncated to HISTORY_MAX_CHARS) is passed into every new run.
 *
 * Child session files and launch scripts are written under .pi/thinker/
 * (project-local, nothing in /tmp).
 *
 * GLOBAL USE: install once with ext/think/install.sh (symlink into
 * ~/.pi/agent/extensions). The extension is inert in a project until
 * `/think init` creates `.pi/thinker/` there. `/think off` / `/think on`
 * pause/resume (marker file `.pi/thinker/disabled`); `/think` shows status.
 * The child loads the project's AGENTS.md/CLAUDE.md (context files) and the
 * memory extension when the project has a store, so project rules and the
 * memory contract/guards apply to the sub-agent. `/think init` creates a terse
 * AGENTS.md from AGENTS.template.md if the project has none (never overwrites).
 */
import { spawn, execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "@earendil-works/pi-ai";
import {
	defineTool,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

// Path of this file, so the child can load it as an extension. Override with
// PI_THINKER_SELF if auto-detection ever picks the wrong path.
function detectSelf(): string {
	if (process.env.PI_THINKER_SELF) return process.env.PI_THINKER_SELF;
	if (typeof __filename === "string") {
		try {
			return realpathSync(__filename); // resolve the global symlink
		} catch {
			return __filename;
		}
	}
	return "";
}
const SELF = detectSelf();
// Sibling memory extension (ext/memory/index.ts next to ext/think/).
const MEMORY_EXT = join(dirname(SELF), "..", "memory", "index.ts");

function envNumber(name: string, fallback: number): number {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === "") return fallback;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const MAX_ROUNDS = Math.max(1, envNumber("PI_THINKER_MAX_ROUNDS", 16));
// Per-round time budget. 0 = no time limit.
const TIME_LIMIT_MS = envNumber("PI_THINKER_TIME_LIMIT_MS", 240_000);
const LIMIT_LABEL = Math.round(TIME_LIMIT_MS / 1000);
// Fraction of the budget after which the child gets the strict warning
// (0.75 = warning when 25% of the time is left).
const WARN_AT = Math.min(0.95, envNumber("PI_THINKER_WARN_AT", 0.75));
// After the budget is spent, the parent keeps waiting this long extra for
// the forced report (the old code then killed the pane; that kill was removed).
const GRACE_MS = envNumber("PI_THINKER_GRACE_MS", 180_000);
// Headless mode is legacy/unused: only used when PI_THINKER_HEADLESS=1.
const HEADLESS_ENABLED = process.env.PI_THINKER_HEADLESS === "1";
const CHILD_PROVIDER = "llama.cpp";
const CHILD_MODEL =
	"HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P";
const CHILD_TOOLS = "read,bash,edit,write,grep,find,ls,report";
const REPORT_RULES =
	"Finish by calling `report` once, alone. Put your complete final conclusions " +
	"and findings in `findings`: there is no length limit, so include everything " +
	"the user needs (answers, results, file paths, code, commands, numbers). " +
	"Include ONLY what you concluded and found — never your reasoning, " +
	"exploration, step-by-step narration, or dead ends.";
const HEADLESS_RULES = REPORT_RULES;
const DEADLINE_RULES =
	TIME_LIMIT_MS > 0
		? ` Time budget: about ${LIMIT_LABEL}s for this round. When ${Math.round(
				(1 - WARN_AT) * 100,
			)}% of it is left you will get a TIME WARNING message. When you get it, ` +
			"stop exploring and decide immediately: if the request is answered, call " +
			"`report` with your conclusions (done defaults to true); if not, call " +
			"`report` with done=false, the findings so far in `findings`, " +
			"and in `handoff` everything a fresh continuation round needs (what is " +
			"verified, what remains, exact next steps, relevant paths). The next " +
			"round starts with fresh context and sees only the request plus your " +
			"handoff. If the round runs out without a report, your work is lost."
		: "";
const INTERACTIVE_RULES =
	"You are running in an interactive tmux pane that the user can watch. " +
	REPORT_RULES +
	DEADLINE_RULES +
	" After calling report, stop and wait — the user is reading this pane, " +
	"may type in it for follow-ups, and will close it when done.";
const WARN_TEXT =
	`⏱ TIME WARNING: only ~${Math.round(
		TIME_LIMIT_MS * (1 - WARN_AT) / 1000,
	)}s of your ${LIMIT_LABEL}s budget are left. Stop exploring now. ` +
	"Decide: if the request is answered, call `report` with your conclusions. " +
	"If not, call `report` with done=false, findings in `findings`, " +
	"and continuation notes in `handoff` (verified facts, what remains, next steps, code). " +
	"You may now use only two tools: write and report." +
    "1. Call write zero or more times to save any unsaved work to files. " + 
    "2. Then call report exactly once. The report ends the session. " +
    "Do not call any other tool. Do not reply with plain text. Your final action must be the report call. ";

const FINAL_TEXT =
	"⏱ TIME IS UP. Call `report` now as your very next action — no other tool " +
	"calls. Use done=false with a `handoff` if the work is incomplete.";
const TRACE_MAX_LINES = 30;
const HISTORY_MAX_TURNS = envNumber("PI_THINKER_HISTORY_TURNS", 10);
const HISTORY_MAX_CHARS = envNumber("PI_THINKER_HISTORY_CHARS", 4000);
// Total history budget. When exceeded, the OLDEST turns are dropped down to
// 60% of it in one step (hysteresis) so the prompt prefix stays byte-stable
// between compactions and llama.cpp's prompt cache keeps hitting.
const HISTORY_BUDGET_CHARS = envNumber("PI_THINKER_HISTORY_BUDGET", 24_000);
const KEEP_SESSIONS = envNumber("PI_THINKER_KEEP_SESSIONS", 20);

// Pane of the most recent interactive thinker, so the next run can close the
// previous one instead of letting panes pile up.
let activeThinkerPane: string | undefined;

type Report = { findings: string; handoff?: string; done: boolean };
// `summary` holds the report's findings (field name kept so turns saved by
// earlier versions still load).
type Turn = { prompt: string; summary: string };
type Result =
	| { ok: true; report: Report }
	| { ok: false; error: string }
	| { ok: false; timeout: true; progress: string };

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

/** Validate raw `report` tool arguments. Returns undefined if unusable. */
function normalizeReport(raw: any): Report | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	if (typeof raw.findings !== "string" || !raw.findings.trim()) {
		return undefined;
	}
	return {
		findings: raw.findings,
		handoff: typeof raw.handoff === "string" ? raw.handoff : undefined,
		done: raw.done !== false,
	};
}

function renderTurn(t: Turn): string {
	const s =
		t.summary.length > HISTORY_MAX_CHARS
			? t.summary.slice(0, HISTORY_MAX_CHARS) + "\n…[truncated]"
			: t.summary;
	return `User: ${t.prompt}\nAssistant: ${s}`;
}

// Index of the first turn to include. Stateless but stable: it only moves
// when the budget is exceeded, then jumps (see HISTORY_BUDGET_CHARS).
function historyStart(turns: Turn[]): number {
	const sizes = turns.map((t) => renderTurn(t).length + 2);
	const total = (from: number) => sizes.slice(from).reduce((a, b) => a + b, 0);
	let start = Math.max(0, turns.length - HISTORY_MAX_TURNS);
	// Align to a block boundary so the start only changes every few turns.
	start = Math.floor(start / 5) * 5;
	if (total(start) > HISTORY_BUDGET_CHARS) {
		const target = HISTORY_BUDGET_CHARS * 0.6;
		while (start < turns.length - 1 && total(start) > target) start++;
	}
	return start;
}

function formatHistory(turns: Turn[]): string {
	return turns.slice(historyStart(turns)).map(renderTurn).join("\n\n");
}

// ---- project opt-in + housekeeping ----

const thinkerDir = (cwd: string) => join(cwd, ".pi", "thinker");
const thinkerEnabled = (cwd: string) =>
	existsSync(thinkerDir(cwd)) && !existsSync(join(thinkerDir(cwd), "disabled"));

function initThinker(cwd: string): string {
	const dir = thinkerDir(cwd);
	const had = existsSync(dir);
	mkdirSync(dir, { recursive: true });
	// Self-contained ignore: session logs are runtime state, not project content.
	const gi = join(dir, ".gitignore");
	if (!existsSync(gi)) writeFileSync(gi, "*\n");
	rmSync(join(dir, "disabled"), { force: true });
	let note = "";
	const hasRules = ["AGENTS.md", "CLAUDE.md"].some((f) => existsSync(join(cwd, f)));
	const tpl = join(dirname(SELF), "AGENTS.template.md");
	if (!hasRules && existsSync(tpl)) {
		writeFileSync(join(cwd, "AGENTS.md"), readFileSync(tpl));
		note = " Created AGENTS.md with terse scope rules (edit freely).";
	}
	return (
		(had
			? "thinker: already initialized here; enabled."
			: "thinker: enabled for this project. Every prompt now runs in a sub-agent that reports back (`/think off` to pause).") + note
	);
}

/** Keep only the newest KEEP_SESSIONS child session files. */
function pruneSessions(cwd: string) {
	try {
		const dir = thinkerDir(cwd);
		const files = readdirSync(dir)
			.filter((f) => /^thinker-.*\.jsonl$/.test(f))
			.map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
			.sort((a, b) => b.t - a.t);
		for (const x of files.slice(KEEP_SESSIONS)) rmSync(join(dir, x.f), { force: true });
	} catch {
		// best-effort
	}
}

function childExtArgs(cwd: string): string[] {
	// Load the memory extension in the child when this project has a store.
	if (existsSync(join(cwd, ".pi", "memory")) && existsSync(MEMORY_EXT)) {
		return ["-e", MEMORY_EXT];
	}
	return [];
}

// ---- tmux helpers (interactive mode) ----

let tmuxBinaryKnown: boolean | null = null;

function hasTmuxBinary(): boolean {
	if (tmuxBinaryKnown === null) {
		try {
			execFileSync("tmux", ["-V"], { stdio: "ignore" });
			tmuxBinaryKnown = true;
		} catch {
			tmuxBinaryKnown = false;
		}
	}
	return tmuxBinaryKnown;
}

function tmuxAvailable(): boolean {
	return !!process.env.TMUX && !!process.env.TMUX_PANE && hasTmuxBinary();
}

function tmuxExec(args: string[]): string {
	return execFileSync("tmux", args, { encoding: "utf8" });
}

function shellEscape(s: string): string {
	return "'" + s.replace(/'/g, "'\\''") + "'";
}

function paneAlive(pane: string): boolean {
	try {
		tmuxExec(["list-panes", "-t", pane]);
		return true;
	} catch {
		return false;
	}
}

function paneLastLine(pane: string): string {
	try {
		const lines = tmuxExec(["capture-pane", "-p", "-t", pane]).split("\n");
		for (let i = lines.length - 1; i >= 0; i--) {
			const line = lines[i].trim();
			if (line) return line.slice(0, 100);
		}
	} catch {
		// pane gone
	}
	return "";
}

/**
 * Launch the child in a new tmux pane split below this pane and wait until
 * it reports (or the user closes the pane). The result is read from the
 * child's session file. Throws only for pre-launch failures, so the caller
 * can fall back to headless mode; no pane is created in that case.
 */
async function runThinkerInteractive(
	prompt: string,
	provider: string,
	modelId: string,
	ctx: ExtensionContext,
	round: number,
	onLateReport?: (r: Report) => void,
): Promise<Result> {
	// Session file + launch script live under .pi/thinker/ (project-local).
	// Prepared BEFORE the pane exists so a failure here can't orphan a pane.
	const workDir = join(ctx.cwd, ".pi", "thinker");
	mkdirSync(workDir, { recursive: true });
	const stamp = Date.now().toString(36);
	const sessionFile = join(workDir, `thinker-${stamp}.jsonl`);
	const scriptFile = join(workDir, `cmd-${stamp}.sh`);

	// Hard deadline: budget + grace. The old code killed the pane here — that
	// kill was removed; the value now only drives the widget countdown.
	const hardDeadline =
		TIME_LIMIT_MS > 0
			? Date.now() + TIME_LIMIT_MS + GRACE_MS
			: Number.POSITIVE_INFINITY;
	const roundLabel = round > 1 ? ` (round ${round}/${MAX_ROUNDS})` : "";

	const parts: string[] = ["pi", "--session", shellEscape(sessionFile)];
	if (provider === "llama.cpp") parts.push("-e", "builtin:llama.cpp");
	parts.push(
		"-ne",
		"-e",
		shellEscape(SELF),
		...childExtArgs(ctx.cwd).map(shellEscape),
		"--tools",
		CHILD_TOOLS,
		"--provider",
		shellEscape(provider),
		"--model",
		shellEscape(modelId),
		"--append-system-prompt",
		shellEscape(INTERACTIVE_RULES),
		"--",
		shellEscape(prompt),
	);
	// The script deletes itself, and keeps the pane open on a non-zero exit so
	// launch errors (e.g. `pi` not found) stay readable.
	writeFileSync(
		scriptFile,
		[
			"#!/bin/bash",
			'rm -f -- "$0"',
			"export PI_THINKER_CHILD=1",
			// tmux panes inherit the tmux server env, not ours: pass knobs explicitly.
			`export PI_THINKER_TIME_LIMIT_MS=${TIME_LIMIT_MS}`,
			`export PI_THINKER_WARN_AT=${WARN_AT}`,
			parts.join(" "),
			"code=$?",
			'if [ "$code" -ne 0 ]; then',
			"  echo",
			'  echo "thinker exited with code $code — press Enter to close"',
			"  read -r",
			"fi",
			"",
		].join("\n"),
		{ mode: 0o755 },
	);

	// Split a pane below this pane without stealing focus. The command is
	// passed to split-window directly (no send-keys), which avoids racing the
	// pane's shell startup; -c makes the child start in the project directory.
	const pane = tmuxExec([
		"split-window",
		"-d",
		"-v",
		"-t",
		process.env.TMUX_PANE!,
		"-c",
		ctx.cwd,
		"-P",
		"-F",
		"#{pane_id}",
		`bash ${shellEscape(scriptFile)}`,
	])
		.trim()
		.split("\n")
		.pop()!;
	if (!pane.startsWith("%")) {
		throw new Error(`unexpected tmux pane id: ${pane}`);
	}

	// Close the previous thinker pane (its result was already delivered) so
	// panes don't accumulate across prompts.
	if (activeThinkerPane) {
		try {
			tmuxExec(["kill-pane", "-t", activeThinkerPane]);
		} catch {
			// already closed
		}
	}
	activeThinkerPane = pane;

	// Enable click-to-focus for this window (window-scoped, not global), so
	// the user can click a pane to focus it and reach it with C-b &. Without
	// this, panes can only be reached via C-b o / select-pane keybindings.
	// Set PI_THINKER_TMUX_MOUSE=0 to opt out.
	if (process.env.PI_THINKER_TMUX_MOUSE !== "0") {
		try {
			const windowId = tmuxExec(["display-message", "-p", "#{window_id}"])
				.trim();
			tmuxExec(["set-window-option", "-t", windowId, "mouse", "on"]);
		} catch {
			// best-effort
		}
	}

	ctx.ui.setWidget("thinker", [
		`🧠 Thinker pane ${pane} — ${provider}/${modelId}${roundLabel}`,
		"   child starting...",
		"   Type into the pane to steer it · C-b & closes the pane",
	]);

	// Focus the child pane: keystrokes go to the subagent, so the user can
	// type follow-ups into it while it thinks.
	try {
		tmuxExec(["select-pane", "-t", pane]);
	} catch {
		// best-effort
	}

	// Watch the pane: deliver as soon as the child reports (or fall back to
	// the session file if the child exits / the user closes the pane first).
	let completed: Report | undefined;
	while (paneAlive(pane)) {
		await sleep(750);
		const rep = readSession(sessionFile)?.report;
		if (rep) {
			completed = rep;
			break;
		}
		// REMOVED (deadline kill): this killed the pane at the hard deadline and
		// salvaged the last assistant text. Why removed: the child is steered
		// by its two deadline warnings, and `report` only registers after its
		// full argument stream completes — a mid-write kill could lose in-flight
		// work, so we just wait for the report or the pane to die.
		/* if (Date.now() > hardDeadline) {
			// Child ignored the warnings: kill it and salvage what it wrote.
			try {
				tmuxExec(["kill-pane", "-t", pane]);
			} catch {
				// already closed
			}
			if (activeThinkerPane === pane) activeThinkerPane = undefined;
			const last = readSession(sessionFile)?.lastAssistantText ?? "";
			return {
				ok: false,
				timeout: true,
				progress:
					`⏱ time limit (${LIMIT_LABEL}s + ${Math.round(GRACE_MS / 1000)}s grace) reached without a report. Last output:\n` +
					(last ? last.slice(-HISTORY_MAX_CHARS) : "(none)"),
			};
		} */
		const tail = paneLastLine(pane);
		const left = Number.isFinite(hardDeadline)
			? ` · ⏱ ${Math.max(0, Math.ceil((hardDeadline - GRACE_MS - Date.now()) / 1000))}s left`
			: "";
		ctx.ui.setWidget("thinker", [
			`🧠 Thinker pane ${pane} — ${provider}/${modelId}${roundLabel}${left}`,
			tail ? `   ▶ ${tail}` : "   (no output yet)",
			"   Type into the pane to steer it · C-b & closes the pane",
		]);
	}

	if (completed) {
		// Return focus to this pane and leave the child open for reading.
		try {
			tmuxExec(["select-pane", "-t", process.env.TMUX_PANE!]);
		} catch {
			// best-effort
		}
		ctx.ui.setWidget("thinker", [
			`🧠 Thinker done — child pane ${pane} left open`,
			"   Click the pane (or C-b o) to focus it · C-b & to close",
		]);
		// The pane stays open and the user may keep typing into it. Keep
		// watching the session file so later reports are delivered too.
		if (onLateReport) {
			let seen = readSession(sessionFile)?.reports.length ?? 1;
			void (async () => {
				while (paneAlive(pane)) {
					await sleep(1500);
					const all = readSession(sessionFile)?.reports ?? [];
					while (seen < all.length) {
						try {
							onLateReport(all[seen]);
						} catch {
							// best-effort
						}
						seen++;
					}
				}
			})();
		}
		return { ok: true, report: completed };
	}

	return extractFromSessionFile(sessionFile);
}

/**
 * Read the child's session JSONL. Returns the last VALID `report` tool call
 * (non-empty findings, and not rejected by the tool) plus the last assistant
 * text. Thinking blocks are ignored. Returns null if the file is
 * missing/unreadable.
 */
function readSession(
	sessionFile: string,
): { report?: Report; reports: Report[]; lastAssistantText: string } | null {
	let lines: string[];
	try {
		lines = readFileSync(sessionFile, "utf8").split("\n");
	} catch {
		return null;
	}
	const reportCalls: { id?: string; report: Report }[] = [];
	const failedIds = new Set<string>();
	let lastAssistantText = "";
	for (const line of lines) {
		if (!line.trim()) continue;
		let entry: any;
		try {
			entry = JSON.parse(line);
		} catch {
			continue; // partial line still being written
		}
		if (entry.type !== "message") continue;
		const m = entry.message;
		if (!m) continue;
		if (m.role === "toolResult") {
			if (m.toolName === "report" && m.isError && m.toolCallId) {
				failedIds.add(m.toolCallId);
			}
			continue;
		}
		if (m.role !== "assistant") continue;
		let text = "";
		for (const block of m.content ?? []) {
			if (block.type === "text") text += block.text ?? "";
			if (block.type === "toolCall" && block.name === "report") {
				const r = normalizeReport(block.arguments);
				if (r) reportCalls.push({ id: block.id, report: r });
			}
		}
		if (text.trim()) lastAssistantText = text.trim();
	}
	let report: Report | undefined;
	for (let i = reportCalls.length - 1; i >= 0; i--) {
		const c = reportCalls[i];
		if (!c.id || !failedIds.has(c.id)) {
			report = c.report;
			break;
		}
	}
	const reports = reportCalls
		.filter((c) => !c.id || !failedIds.has(c.id))
		.map((c) => c.report);
	return { report, reports, lastAssistantText };
}

function extractFromSessionFile(sessionFile: string): Result {
	const parsed = readSession(sessionFile);
	if (!parsed) {
		return {
			ok: false,
			error: "child pane closed, but the session file is missing or unreadable",
		};
	}
	if (parsed.report) return { ok: true, report: parsed.report };
	if (parsed.lastAssistantText) {
		return {
			ok: true,
			report: { findings: parsed.lastAssistantText, done: true },
		};
	}
	return { ok: false, error: "child pane closed with no assistant output" };
}

// ---- headless child run (fallback) ----

function runThinker(
	prompt: string,
	provider: string,
	modelId: string,
	ctx: ExtensionContext,
	deadline: number,
): Promise<Result> {
	return new Promise((resolve) => {
		let settled = false;
		const settle = (r: Result) => {
			if (settled) return;
			settled = true;
			resolve(r);
		};
		let timer: ReturnType<typeof setTimeout> | undefined;
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		// Kept as no-ops: the deadline-kill timers were removed (see below);
		// these are now only ever cleared in the error/close handlers.

		let buf = "";
		let report: Report | undefined;
		let lastText = "";
		let stderr = "";
		const toolTraces: string[] = [];

		// REMOVED (deadline kill): progress digest for the timeout settle.
		// Why removed: only the commented-out timeout paths below used it.
		/* const digest = () => {
			const lines = [
				`⏱ time limit (${LIMIT_LABEL}s) reached — progress so far:`,
				...toolTraces.slice(-(TRACE_MAX_LINES - 2)),
			];
			if (lastText) {
				const tail = lastText.replace(/\s+/g, " ").trim();
				lines.push("   " + (tail.length > 300 ? tail.slice(-300) : tail));
			}
			if (toolTraces.length === 0 && !lastText) {
				lines.push("   (no activity captured yet)");
			}
			return lines.join("\n");
		}; */

		const showWidget = () => {
			const limited = Number.isFinite(deadline);
			const secsLeft = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
			const lines: string[] = [
				`🧠 Thinker — ${provider}/${modelId} (${
					limited ? `⏱ ${secsLeft}s left` : "no time limit"
				})`,
			];
			lines.push(...toolTraces.slice(-(TRACE_MAX_LINES - 2)));
			if (lastText) {
				lines.push("   " + (lastText.split("\n").pop() ?? ""));
			}
			ctx.ui.setWidget("thinker", lines);
		};

		// REMOVED (deadline kill): early-timeout settle before spawn.
		// Why removed: no hard kills anymore — the child settles via its
		// report or exit, steered by its deadline warnings. (`remaining` is
		// gone with it; `deadline` still drives showWidget().)
		/* // Check the budget BEFORE spawning, otherwise the child would be
		// started and never killed.
		const remaining = deadline - Date.now();
		if (remaining < 1000) {
			ctx.ui.setWidget("thinker", undefined);
			settle({ ok: false, timeout: true, progress: digest() });
			return;
		} */

		const args = ["--mode", "json", "-p", "--no-session"];
		if (provider === "llama.cpp") args.push("-e", "builtin:llama.cpp");
		args.push(
			"-ne",
				"-e",
			SELF,
			...childExtArgs(ctx.cwd),
			"--tools",
			CHILD_TOOLS,
			"--provider",
			provider,
			"--model",
			modelId,
			"--append-system-prompt",
			HEADLESS_RULES,
		);

		// detached: child gets its own process group so the timeout can kill
		// it plus any tool subprocesses it spawned.
		const child = spawn("pi", args, {
			cwd: ctx.cwd,
			env: {
				...process.env,
				PI_THINKER_CHILD: "1",
			},
			detached: true,
		});

		// REMOVED (deadline kill): SIGTERM/SIGKILL helper for the timeout timer
		// below. Why removed: no hard kills anymore.
		/* const killChild = (sig: "SIGTERM" | "SIGKILL") => {
			try {
				if (child.pid) process.kill(-child.pid, sig);
				else child.kill(sig);
			} catch {
				try {
					child.kill(sig);
				} catch {
					// already dead
				}
			}
		}; */

		const handleLine = (raw: string) => {
			const line = raw.replace(/\r$/, "").trim();
			if (!line) return;
			let ev: any;
			try {
				ev = JSON.parse(line);
			} catch {
				return; // ignore non-JSON lines
			}
			if (ev.type === "tool_execution_end") {
				toolTraces.push(
					ev.isError
						? `   ✗ ${ev.toolName ?? "tool"}`
						: `   ✓ ${ev.toolName ?? "tool"}`,
				);
				if (ev.toolName === "report" && !ev.isError) {
					const r = normalizeReport(ev.result?.details);
					if (r) report = r;
				}
			}
			// Only `text` blocks: thinking blocks are deliberately excluded.
			if (ev.type === "message_end" && ev.message?.role === "assistant") {
				const t = (ev.message.content ?? [])
					.filter((b: { type: string }) => b.type === "text")
					.map((b: { text: string }) => b.text)
					.join("\n")
					.trim();
				if (t) lastText = t;
			}
		};

		child.stdout?.setEncoding("utf8");
		child.stdout?.on("data", (d: string) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				const line = buf.slice(0, i);
				buf = buf.slice(i + 1);
				handleLine(line);
			}
			showWidget();
		});

		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (d: string) => {
			stderr += d;
		});

		child.on("error", (err: Error) => {
			if (timer) clearTimeout(timer);
			ctx.ui.setWidget("thinker", undefined);
			settle({ ok: false, error: err.message });
		});

		child.on("close", (code: number | null) => {
			if (timer) clearTimeout(timer);
			if (killTimer) clearTimeout(killTimer);
			// Process a final line that had no trailing newline.
			if (buf.trim()) handleLine(buf);
			buf = "";
			ctx.ui.setWidget("thinker", undefined);
			if (report) {
				settle({ ok: true, report });
			} else if (code === 0 && lastText) {
				settle({ ok: true, report: { findings: lastText, done: true } });
			} else {
				settle({
					ok: false,
					error: `exit ${code}: ${stderr.slice(-800).trim() || "no report emitted"}`,
				});
			}
		});

		// REMOVED (deadline kill): hard-kill timer (SIGTERM, then SIGKILL after
		// 1.5s). Why removed: the child is steered by its two deadline
		// warnings and settles via report/exit; killing at the limit could lose
		// in-flight work.
		/* if (Number.isFinite(remaining)) {
			timer = setTimeout(() => {
				if (settled) return;
				ctx.ui.setWidget("thinker", [
					`⏱ Thinker time limit (${LIMIT_LABEL}s) reached — saving progress`,
					...toolTraces.slice(-(TRACE_MAX_LINES - 2)),
				]);
				killChild("SIGTERM");
				killTimer = setTimeout(() => killChild("SIGKILL"), 1500);
				killTimer.unref();
				settle({ ok: false, timeout: true, progress: digest() });
			}, remaining);
		} */

		showWidget();
		// Child may die before reading stdin; an unhandled EPIPE would crash us.
		child.stdin.on("error", () => {});
		child.stdin.end(prompt);
	});
}

export default function (pi: ExtensionAPI) {
	// ---- child process: register report tool ----
	if (process.env.PI_THINKER_CHILD === "1") {
		let started = false;
		let reported = false;
		let timers: ReturnType<typeof setTimeout>[] = [];
		const clearTimers = () => {
			for (const t of timers) clearTimeout(t);
			timers = [];
		};
		const reportTool = defineTool({
			name: "report",
			label: "Report",
			description:
				"Call once, alone, when finished or when you want a fresh context. " +
				"Delivers your final conclusions and findings to the user.",
			parameters: Type.Object({
				findings: Type.String({
					description:
						"Your complete final answer for the user: all conclusions, " +
						"findings and results, plus any concrete details they need " +
						"(file paths, code, commands, numbers). No length limit. " +
						"Do NOT include your reasoning, exploration, narration of " +
						"the steps you took, or dead ends — only what you concluded " +
						"and found. Write it as a standalone answer; markdown is fine.",
				}),
				handoff: Type.Optional(
					Type.String({
						description:
							"Notes for the next round. Hidden from human.",
					}),
				),
				done: Type.Optional(
					Type.Boolean({
						description:
							"Set to false only if more work remains and another round is needed. Defaults to true.",
					}),
				),
			}),
			async execute(_toolCallId, params) {
				reported = true;
				clearTimers();
				return {
					content: [{ type: "text", text: "ok" }],
					details: params,
					terminate: true,
				};
			},
		});
		pi.registerTool(reportTool);

		// Deadline: the budget starts with the first agent run (the delegated
		// request). Follow-ups the user types after the report are untimed.
		const steer = (content: string) =>
			pi.sendMessage(
				{ customType: "thinker-deadline", content, display: true },
				{ deliverAs: "steer", triggerTurn: true },
			);
		pi.on("agent_start", () => {
			if (started || reported || TIME_LIMIT_MS <= 0) return;
			started = true;
			const arm = (ms: number, text: string) => {
				const t = setTimeout(() => {
					if (!reported) steer(text);
				}, ms);
				t.unref?.();
				timers.push(t);
			};
			arm(TIME_LIMIT_MS * WARN_AT, WARN_TEXT);
			arm(TIME_LIMIT_MS, FINAL_TEXT);
		});
		// A report call is only executed after its (possibly long) stream ends;
		// stop the timers as soon as it starts streaming so no deadline message
		// is queued behind it (which would trigger a duplicate report).
		pi.on("message_update", (event: any) => {
			if (reported || timers.length === 0) return;
			const content = event?.message?.content;
			if (
				Array.isArray(content) &&
				content.some((b: any) => b?.type === "toolCall" && b?.name === "report")
			) {
				reported = true;
				clearTimers();
			}
		});
		return;
	}

	// ---- main session: intercept input ----
	let turns: Turn[] = [];
	let busy = false;

	// Restore turns from custom entries
	pi.on("session_start", (_e, ctx) => {
		turns = ctx.sessionManager
			.getEntries()
			.filter(
				(e: { type: string; customType?: string }) =>
					e.type === "custom" && e.customType === "thinker-turn",
			)
			.map((e: { data?: Turn }) => e.data!)
			.filter((t): t is Turn => !!t && typeof t.summary === "string");
	});

	// Register a renderer for the custom entry type (optional, TUI mode)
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
		// Skip non-interactive or slash commands
		if (
			event.source !== "interactive" ||
			event.text.startsWith("/") ||
			!thinkerEnabled(ctx.cwd)
		) {
			return { action: "continue" };
		}
		pruneSessions(ctx.cwd);
		if (busy) {
			ctx.ui.notify(
				"thinker is still running — wait for its report (or close the child pane) first",
				"warning",
			);
			// Swallow the input; "continue" would send it to the main agent.
			return { action: "handled" };
		}

		const model = ctx.model;
		const provider =
			model && model.provider !== "unknown" ? model.provider : CHILD_PROVIDER;
		const modelId = model && model.id !== "unknown" ? model.id : CHILD_MODEL;

		const history = formatHistory(turns);
		const basePrompt =
			(history
				? `Conversation so far (previous final findings):\n${history}\n\n`
				: "") +
			`Current request:\n${event.text}`;

		busy = true;
		let keepWidget = false;
		try {
			const applyResult = (r: Result, prompt: string) => {
				if (r.ok) {
					const turn: Turn = {
						prompt,
						summary: r.report.findings,
					};
					turns.push(turn);
					pi.appendEntry<Turn>("thinker-turn", turn);
				} else if ("timeout" in r) {
					const turn: Turn = {
						prompt,
						summary: r.progress,
					};
					turns.push(turn);
					pi.appendEntry<Turn>("thinker-turn", turn);
					ctx.ui.notify(
						`thinker hit the ${LIMIT_LABEL}s time limit — progress saved`,
						"warning",
					);
				} else {
					ctx.ui.notify(`thinker failed: ${r.error}`, "error");
				}
			};

			// Interactive tmux pane split below this pane. A report with
			// done=false starts a fresh round seeded with its handoff.
			if (tmuxAvailable()) {
				try {
					let carry: string | undefined;
					for (let round = 1; round <= MAX_ROUNDS; round++) {
						const prompt =
							basePrompt +
							(carry
								? `\n\nContinuation — round ${round} of max ${MAX_ROUNDS}. ` +
									"Your previous round ran out of time and handed off these notes. " +
									"Continue from them; do not redo work they mark as done:\n" +
									carry
								: "");
						const r = await runThinkerInteractive(
							prompt,
							provider,
							modelId,
							ctx,
							round,
							(late) => {
								const turn: Turn = {
									prompt: "(follow-up typed in thinker pane)",
									summary: late.findings,
								};
								turns.push(turn);
								pi.appendEntry<Turn>("thinker-turn", turn);
							},
						);
						applyResult(
							r,
							round === 1 ? event.text : `(continuing, round ${round})`,
						);
						// Keep the "done" widget up on success (it explains the pane
						// state); on failure the finally block clears it.
						keepWidget = r.ok;
						if (!r.ok || r.report.done) break;
						if (round === MAX_ROUNDS) {
							ctx.ui.notify(
								`thinker: still not done after ${MAX_ROUNDS} rounds — stopping`,
								"warning",
							);
							break;
						}
						carry = r.report.handoff?.trim() || r.report.findings;
						ctx.ui.notify(
							`thinker: round ${round} handed off — starting round ${round + 1}`,
							"info",
						);
					}
					return { action: "handled" };
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					if (!HEADLESS_ENABLED) {
						ctx.ui.notify(`interactive thinker failed (${msg})`, "error");
						return { action: "handled" };
					}
					ctx.ui.notify(
						`interactive thinker failed (${msg}); falling back to headless`,
						"warning",
					);
				}
			} else if (!HEADLESS_ENABLED) {
				ctx.ui.notify(
					"thinker needs tmux (run pi inside tmux); headless mode is disabled (PI_THINKER_HEADLESS=1 enables it)",
					"error",
				);
				return { action: "handled" };
			}

			// LEGACY / UNUSED: headless fallback, only with PI_THINKER_HEADLESS=1.
			// No hard kill at the limit — the child settles via report/exit.
			let carry: string | undefined;
			const deadline =
				TIME_LIMIT_MS > 0 ? Date.now() + TIME_LIMIT_MS : Number.POSITIVE_INFINITY;
			for (let round = 1; round <= MAX_ROUNDS; round++) {
				const prompt =
					basePrompt +
					(carry ? `\n\nNotes from your previous round:\n${carry}` : "");
				const r = await runThinker(prompt, provider, modelId, ctx, deadline);
				applyResult(r, round === 1 ? event.text : "(continuing)");
				if (!r.ok) return { action: "handled" };
				if (r.report.done) break;
				carry = r.report.handoff ?? r.report.findings;
			}
			return { action: "handled" };
		} finally {
			busy = false;
			if (!keepWidget) ctx.ui.setWidget("thinker", undefined);
		}
	});

	pi.registerCommand("think", {
		description:
			"Sub-agent mode: every prompt runs in a child pi that reports back. `/think init` enables it in this project, `/think off|on` pauses/resumes.",
		handler: async (args, ctx) => {
			const a = (args ?? "").trim();
			try {
				if (a === "init") {
					ctx.ui.notify(initThinker(ctx.cwd), "info");
				} else if (a === "off") {
					if (!existsSync(thinkerDir(ctx.cwd))) {
						ctx.ui.notify("thinker: not initialized here (run `/think init`).", "warning");
					} else {
						writeFileSync(join(thinkerDir(ctx.cwd), "disabled"), "");
						ctx.ui.notify("thinker: paused — prompts go to this session's model.", "info");
					}
				} else if (a === "on") {
					ctx.ui.notify(initThinker(ctx.cwd), "info");
				} else {
					const st = thinkerEnabled(ctx.cwd)
						? "enabled"
						: existsSync(thinkerDir(ctx.cwd))
							? "paused (`/think on`)"
							: "not initialized (`/think init`)";
					ctx.ui.notify(
						`thinker: ${st}; ${turns.length} turn(s) in history; memory ext in child: ${childExtArgs(ctx.cwd).length ? "yes" : "no"}`,
						"info",
					);
				}
			} catch (err) {
				ctx.ui.notify(`think: failed (${err instanceof Error ? err.message : String(err)})`, "error");
			}
		},
	});
}
