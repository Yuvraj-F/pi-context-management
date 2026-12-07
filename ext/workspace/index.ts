/**
 * workspace extension — general rules for any project, enforced in code instead of prose:
 *   tool_call           sandbox: writes outside the allowlist are blocked, reads are allowed   (src/sandbox.ts)
 *                       a blocked write opens a Yes/No dialog; Yes allowlists the path and lets
 *                       the call through, No blocks it
 *   before_agent_start  root README.md (capped) + READMEs it does not link, in the prompt     (src/readme.ts)
 *   tool_result/turn_end  advisory README lint after a run                                    (src/readmelint.ts)
 *   /workspace          status · allow <path> · deny <path> · lock · unlock · allowlist
 * State lives in project files (.pi/workspace/): `unlock` marker → nothing blocked; `lock` marker →
 * project dir only; otherwise `.pi/workspace/allowlist.json` (seeded with ["."]). WORKSPACE_UNLOCK=1
 * lifts the sandbox for a whole process. See README.md.
 */
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { allowAdd, allowList, allowRemove, mode, setMode, WS_DIR } from "./src/allowlist.ts";
import { buildReadmeSection, README_CAP_BYTES } from "./src/readme.ts";
import { readmeFindings, unitOf } from "./src/readmelint.ts";
import { blockMessage, sandboxBashCheck, sandboxPathCheck } from "./src/sandbox.ts";

const CAP_PER_SIGNATURE = 2; // per distinct finding, per session

export default function (pi: ExtensionAPI) {
  const touched = new Map<string, number>(); // absolute path -> time (ms) written/edited with write/edit during the current run
  const sent = new Map<string, number>();
  let askedThisPrompt = false;

  pi.on("session_start", () => {
    touched.clear();
    sent.clear();
  });

  pi.on("before_agent_start", (event, ctx) => {
    touched.clear();
    askedThisPrompt = false;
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

  pi.on("tool_call", async (event, ctx) => {
    try {
      const m = mode(ctx.cwd);
      if (m === "unlock" || process.env.WORKSPACE_UNLOCK === "1") return;
      let paths: string[] = [];
      if (event.toolName === "bash") {
        const cmd = (event.input as { command?: unknown })?.command;
        paths = typeof cmd === "string" ? sandboxBashCheck(ctx.cwd, cmd) : [];
      } else {
        const path = (event.input as { path?: unknown })?.path;
        paths = typeof path === "string" ? sandboxPathCheck(ctx.cwd, event.toolName, path) : [];
      }
      if (!paths.length) return;
      if (ctx.hasUI === false) return { block: true, reason: blockMessage(paths) }; // no one to ask (print/JSON mode)
      // one Yes/No dialog per violating path; Yes allowlists it permanently and lets the call through
      const denied: string[] = [];
      for (const p of paths) {
        const yes = await ctx.ui.confirm(
          "Allow a write outside the workspace?",
          `${p}\n\nYes = allow this path from now on (added to ${WS_DIR}/allowlist.json) and run the call. No = block it.`,
        );
        if (!yes) denied.push(p);
        else allowAdd(ctx.cwd, p);
      }
      if (denied.length) return { block: true, reason: blockMessage(denied) };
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

  // When the run is about to settle: advisory README notes (each finding at most twice per session, one ask per prompt).
  // The note is appended to the run itself and asks for one continuation, so the agent still has its thinking and tool calls
  // in context when it answers (the thinker collapses the run only after the last settle). The touched set is cleared whether
  // or not a note was sent, so a continuation does not re-flag the earlier files.
  pi.on("agent_before_settle", (event: any, ctx) => {
    try {
      if (event.outcome !== "completed") return;
      const found = readmeFindings(ctx.cwd, new Set(touched.keys()), readmeUpdated(ctx.cwd));
      touched.clear();
      if (askedThisPrompt) return;
      const fresh = found.filter((f) => (sent.get(`${f.code}|${f.unit}`) ?? 0) < CAP_PER_SIGNATURE);
      if (!fresh.length) return;
      askedThisPrompt = true;
      for (const f of fresh) sent.set(`${f.code}|${f.unit}`, (sent.get(`${f.code}|${f.unit}`) ?? 0) + 1);
      const content = `README check (advisory, computed from file changes this run):\n${fresh.map((f) => `- ${f.message}`).join("\n")}\nYour work from this run is still in your context. Update the README if what it describes changed; if it is still accurate, reply "README is current".`;
      return { entries: [...event.entries, { type: "custom_message" as const, customType: "workspace-readme", content, display: true }], continue: true };
    } catch {
      // lint must never break a run
    }
  });

  pi.registerCommand("workspace", {
    getArgumentCompletions: (prefix: string) => {
      const hits = [
        ["allow", "allow a path (added to .pi/workspace/allowlist.json)"],
        ["deny", "remove a path from the allowlist"],
        ["lock", "sandbox mode: project dir only"],
        ["unlock", "sandbox off: nothing is blocked"],
        ["allowlist", "sandbox mode: use the allowlist (default)"],
      ]
        .filter(([w]) => w!.startsWith(prefix))
        .map(([w, d]) => ({ value: w!, label: w!, description: d }));
      return hits.length ? hits : null;
    },
    description:
      "Workspace: `/workspace` status (mode, allowlist, README) · `allow <path>`/`deny <path>` · `lock`/`unlock`/`allowlist` set the sandbox mode.",
    handler: async (args, ctx) => {
      const [sub, ...rest] = (args ?? "").trim().split(/\s+/);
      const arg = rest.join(" ");
      if (sub === "allow" || sub === "deny") {
        if (!arg) {
          ctx.ui.notify(`Usage: /workspace ${sub} <path>`, "warning");
          return;
        }
        if (sub === "allow") {
          const e = allowAdd(ctx.cwd, arg);
          ctx.ui.notify(`workspace: allowed ${e.display}`, "info");
        } else {
          ctx.ui.notify(allowRemove(ctx.cwd, arg) ? `workspace: removed ${arg} from the allowlist` : `workspace: ${arg} is not on the allowlist`, "info");
        }
        return;
      }
      if (sub === "lock" || sub === "unlock" || sub === "allowlist") {
        setMode(ctx.cwd, sub);
        const msg = sub === "unlock" ? "sandbox LIFTED — nothing is blocked. `/workspace allowlist` restores the allowlist." : sub === "lock" ? "sandbox LOCKED — only the project dir is writable. `/workspace allowlist` restores the allowlist." : "sandbox ALLOWLIST — writes are allowed in the project and the allowlisted paths.";
        ctx.ui.notify(`workspace: ${msg}`, "info");
        return;
      }
      if (sub !== "" && sub !== undefined) {
        ctx.ui.notify("Usage: /workspace [allow <path> | deny <path> | lock | unlock | allowlist]", "warning");
        return;
      }
      const m = mode(ctx.cwd);
      const envUnlock = process.env.WORKSPACE_UNLOCK === "1";
      const state = envUnlock ? "OFF (WORKSPACE_UNLOCK=1)" : m === "unlock" ? "OFF (unlock marker)" : m === "lock" ? "LOCKED — project dir only" : "ON — project dir + allowlist";
      const list = m === "lock" && !envUnlock ? ["(project dir)"] : allowList(ctx.cwd).map((e) => e.display);
      const section = buildReadmeSection(ctx.cwd);
      ctx.ui.notify(
        [
          `Sandbox: ${state}`,`Allowlist (${WS_DIR}/allowlist.json):\n${list.map((l) => `  ${l}`).join("\n")}`,
          section ? `README.md injected (${Buffer.byteLength(section, "utf8")} bytes in the prompt, cap ${README_CAP_BYTES} for the file)` : "No root README.md — nothing injected.",
        ].join("\n"),
        "info",
      );
    },
  });
}
