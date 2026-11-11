/**
 * Thinker (native) — the work happens in the MAIN session, streamed like normal
 * chat, but once a turn is finished only its final `report` findings stay in the
 * model's context.
 *
 * How it works (no child process):
 *   1. before_agent_start: while the thinker is enabled, append rules to the
 *      system prompt telling the agent to do the work normally and finish by
 *      calling `report` once, with complete self-contained findings.
 *   2. `report` tool (terminate: true): ends the turn without another LLM call.
 *      Its renderer draws the findings as plain markdown, so the final answer
 *      looks like an ordinary assistant message (and streams as the model writes
 *      the tool arguments, if pi re-renders partial tool calls).
 *   3. context event: before every LLM call, any completed turn that ended in a
 *      `report` is collapsed to [user message(s), assistant text = findings].
 *      The session file and the UI keep the full transcript untouched — only the
 *      model's view shrinks. Stateless: recomputed from the message list each
 *      call, so it survives resume, fork and tree navigation.
 *
 * If the model ends a turn WITHOUT calling `report`, nothing is collapsed and
 * the turn stays in context as normal (graceful degradation).
 *
 * Commands: /think [on|off]   Env: PI_THINKER=1 also enables it.
 *
 * NOTE: replaces the child-process version. Don't load both (same tool and
 * command names). Old version kept as index.child.ts (not auto-loaded).
 */

import { mkdirSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { Text, Markdown, type MarkdownTheme } from "@earendil-works/pi-tui";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";

const THINKER_RULES = `

## Thinker mode (ON)
Do the work exactly as you normally would: use tools and narrate progress as you go.
When the work is complete, call the \`report\` tool exactly once, on its own (no other tool calls in that step), with your complete, self-contained final answer in \`findings\`.
Everything else from this turn (tool calls, file contents, intermediate text, reasoning) is dropped from your memory once you report, so \`findings\` must contain every fact, path, decision and caveat that later turns will need.
Do not repeat the findings as prose before calling \`report\`: the report itself is shown to the user.
`;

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

/**
 * Collapse every completed `report` turn: keep non-assistant, non-toolResult
 * messages (user input, custom/bash/summary messages) and replace all the
 * assistant + tool traffic since the previous collapse with ONE assistant
 * message containing the findings. Returns undefined when nothing changed, so
 * the caller can leave the list (and the provider's cached prefix) alone.
 */
function collapseReportedTurns(messages: any[]): any[] | undefined {
    const out: any[] = [];
    let pending: any[] = [];
    let changed = false;

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        pending.push(m);
        if (m?.role !== "assistant" || !Array.isArray(m.content)) continue;

        const call = m.content.find((b: any) => b?.type === "toolCall" && b?.name === "report");
        const findings = typeof call?.arguments?.findings === "string" ? call.arguments.findings.trim() : "";
        if (!call || !findings) continue; // not a (usable) report: keep the turn as-is

        // Swallow the tool result(s) that answer this assistant message.
        let j = i + 1;
        while (j < messages.length && messages[j]?.role === "toolResult") pending.push(messages[j++]);

        out.push(...pending.filter((p) => p?.role !== "assistant" && p?.role !== "toolResult"));
        out.push({
            ...m, // reuse the real assistant message so provider/usage fields stay valid
            content: [{ type: "text", text: findings }],
            ...(m.stopReason ? { stopReason: "stop" } : {}),
        });
        pending = [];
        changed = true;
        i = j - 1;
    }

    out.push(...pending);
    return changed ? out : undefined;
}

export default function (pi: ExtensionAPI) {
    // 1. Rules for the agent while the thinker is on.
    pi.on("before_agent_start", async (event: any, ctx) => {
        if (!thinkerEnabled(ctx.cwd)) return;
        return { systemPrompt: event.systemPrompt + THINKER_RULES };
    });

    // 2. The report tool: ends the turn; rendered as a plain assistant message.
    pi.registerTool({
        name: "report",
        label: "Report",
        description:
            "Thinker mode only (when the system prompt says so): deliver your complete final answer for this request. Call exactly once, alone, when the work is finished. Never call it otherwise.",
        parameters: Type.Object({
            findings: Type.String({ description: "Complete, self-contained final answer. This is all that is remembered of the turn." }),
        }),
        renderShell: "self",
        renderCall: (args: any, theme: Theme) => {
            const findings = typeof args?.findings === "string" ? args.findings : "";
            return findings
                ? new Markdown(findings, 1, 0, markdownThemeFor(theme))
                : new Text(theme.fg("dim", "…"), 1, 0);
        },
        renderResult: () => new Text("", 0, 0),
        execute: async (_toolCallId: string, params: any) => ({
            content: [{ type: "text", text: "Report received." }],
            details: params,
            terminate: true,
        }),
    } as any);

    // 3. Shrink the model's view of finished turns (UI and session file untouched).
    pi.on("context", async (event: any) => {
        const collapsed = collapseReportedTurns(event.messages);
        return collapsed ? { messages: collapsed } : undefined;
    });

    pi.registerCommand("think", {
        description: "Toggle the thinker for this project, or show status",
        handler: async (args: string, ctx) => {
            const arg = args.trim();
            if (!arg) {
                ctx.ui.notify(
                    thinkerEnabled(ctx.cwd)
                        ? "thinker: ON — turns end with a `report`, and only the findings stay in the model's context. `/think off` to pause."
                        : "thinker: OFF for this project. `/think on` to enable.",
                    "info",
                );
            } else if (arg === "on") {
                const dir = thinkerDir(ctx.cwd);
                mkdirSync(dir, { recursive: true });
                const gi = join(dir, ".gitignore");
                if (!existsSync(gi)) writeFileSync(gi, "*\n");
                writeFileSync(join(dir, "enabled"), "");
                ctx.ui.notify("thinker: enabled for this project.", "info");
            } else if (arg === "off") {
                rmSync(join(thinkerDir(ctx.cwd), "enabled"), { force: true });
                ctx.ui.notify("thinker: disabled for this project.", "info");
            } else {
                ctx.ui.notify("Usage: /think [on|off]", "warning");
            }
        },
    });
}
