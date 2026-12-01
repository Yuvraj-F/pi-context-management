/**
 * workspace extension — general rules for any project, enforced in code instead of prose:
 *   tool_call           sandbox: writes outside the project are blocked, reads are allowed  (src/sandbox.ts)
 *   before_agent_start  root README.md (capped) + READMEs it does not link, in the prompt    (src/readme.ts)
 *   tool_result/turn_end  advisory README lint after a run                                   (src/readmelint.ts)
 *   /workspace          status
 * Escape hatch: `/workspace unlock` (session) or WORKSPACE_UNLOCK=1 lifts the sandbox. See README.md.
 */
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { buildReadmeSection, README_CAP_BYTES } from "./src/readme.ts";
import { readmeFindings, unitOf } from "./src/readmelint.ts";
import { sandboxBashCheck, sandboxPathCheck } from "./src/sandbox.ts";

const CAP_PER_SIGNATURE = 2; // per distinct finding, per session

/** A completed assistant turn with text and no tool calls = the run's answer. */
function isFinalAnswer(msg: any): boolean {
  if (msg?.role !== "assistant" || msg.stopReason !== "stop" || !Array.isArray(msg.content)) return false;
  const hasTool = msg.content.some((b: any) => b?.type === "toolCall");
  const hasText = msg.content.some((b: any) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== "");
  return !hasTool && hasText;
}

export default function (pi: ExtensionAPI) {
  // Sandbox lifted by the user: `/workspace unlock` (this session only) or WORKSPACE_UNLOCK=1.
  let unlockedNow = false;
  const unlocked = () => unlockedNow || process.env.WORKSPACE_UNLOCK === "1";
  const touched = new Map<string, number>(); // absolute path -> time (ms) written/edited with write/edit during the current run
  const sent = new Map<string, number>();

  pi.on("session_start", () => {
    unlockedNow = false; // a new session starts locked
    touched.clear();
    sent.clear();
  });

  pi.on("before_agent_start", (event, ctx) => {
    touched.clear();
    const sections = event.systemPromptOptions.sections;
    let text: string | null = null;
    try {
      text = buildReadmeSection(ctx.cwd);
    } catch {
      // never break a prompt over the README
    }
    if (text) sections.workspace = text;
    else delete sections.workspace;
  });

  pi.on("tool_call", (event, ctx) => {
    try {
      if (unlocked()) return;
      let reason: string | null = null;
      if (event.toolName === "bash") {
        const cmd = (event.input as { command?: unknown })?.command;
        reason = typeof cmd === "string" ? sandboxBashCheck(ctx.cwd, cmd) : null;
      } else {
        const path = (event.input as { path?: unknown })?.path;
        reason = typeof path === "string" ? sandboxPathCheck(ctx.cwd, event.toolName, path) : null;
      }
      if (reason) return { block: true, reason };
    } catch {
      // guard must never break a tool call
    }
  });

  pi.on("tool_result", (event, ctx) => {
    try {
      if (event.isError || (event.toolName !== "write" && event.toolName !== "edit")) return;
      const path = (event.input as { path?: unknown })?.path;
      if (typeof path === "string") {
        const abs = resolve(ctx.cwd, path.replace(/^@/, ""));
        if (!touched.has(abs)) touched.set(abs, Date.now());
      }
    } catch {
      // tracking must never break a turn
    }
  });

  // A unit's README counts as updated when it was modified on disk after the unit's first tracked file change in this run
  // (covers READMEs edited through bash, which write/edit tracking cannot see).
  const readmeUpdated = (cwd: string) => (unit: string) => {
    try {
      let first = Infinity;
      for (const [abs, at] of touched) if (unitOf(cwd, abs) === unit) first = Math.min(first, at);
      return statSync(join(cwd, unit, "README.md")).mtimeMs >= first - 1000;
    } catch {
      return false;
    }
  };

  // After the run's final answer: advisory README notes (each finding at most twice per session). The run is over, so the
  // touched set is cleared whether or not a note was sent: a run started by a note must not re-flag the earlier run's files.
  pi.on("turn_end", (event, ctx) => {
    try {
      if (!isFinalAnswer((event as any).message)) return;
      const found = readmeFindings(ctx.cwd, new Set(touched.keys()), readmeUpdated(ctx.cwd));
      touched.clear();
      const fresh = found.filter((f) => (sent.get(`${f.code}|${f.unit}`) ?? 0) < CAP_PER_SIGNATURE);
      if (!fresh.length) return;
      for (const f of fresh) sent.set(`${f.code}|${f.unit}`, (sent.get(`${f.code}|${f.unit}`) ?? 0) + 1);
      pi.sendMessage({ customType: "workspace-readme", content: `README check (advisory, computed from file changes this run):\n${fresh.map((f) => `- ${f.message}`).join("\n")}`, display: true });
    } catch {
      // lint must never break a turn
    }
  });

  pi.registerCommand("workspace", {
    getArgumentCompletions: (prefix: string) => {
      const hits = [["lock", "restore the sandbox"], ["unlock", "lift the sandbox (this session)"]].filter(([w]) => w!.startsWith(prefix)).map(([w, d]) => ({ value: w!, label: w!, description: d }));
      return hits.length ? hits : null;
    },
    description: "Workspace: `/workspace` status (sandbox + README injection) · `unlock`/`lock` lift or restore the sandbox for this session.",
    handler: async (args, ctx) => {
      const sub = (args ?? "").trim();
      if (sub === "unlock" || sub === "lock") {
        unlockedNow = sub === "unlock";
        ctx.ui.notify(unlockedNow ? "workspace: sandbox LIFTED for this session — the agent may write outside the project. `/workspace lock` restores it." : "workspace: sandbox ON — writes outside the project are blocked.", "info");
        return;
      }
      if (sub !== "") {
        ctx.ui.notify("Usage: /workspace [lock | unlock]", "warning");
        return;
      }
      const section = buildReadmeSection(ctx.cwd);
      ctx.ui.notify(
        [
          `Sandbox: ${unlocked() ? "LIFTED (`/workspace lock` restores it)" : "ON — writes outside the project are blocked, reads are allowed"}`,
          section ? `README.md injected (${Buffer.byteLength(section, "utf8")} bytes in the prompt, cap ${README_CAP_BYTES} for the file)` : "No root README.md — nothing injected.",
        ].join("\n"),
        "info",
      );
    },
  });
}
