/**
 * flow extension — a code-driven workflow engine. Code owns the state and the routing; the agent does the work
 * inside a stage and ends it with a tool call that code validates.
 *
 *   /flow plan <goal>    start an effort: work/<slug>/ + README, memory task, effort branch, plan stage; after approval the implement loop
 *   /flow list | open    list efforts · switch to / adopt one (the running effort is parked with its position; src/efforts.ts)
 *   /flow done           complete a finished effort: memory task done, state cleared, merge offered
 *   input                a user message during a stage goes to that stage (conversation mode); while a question or feedback prompt is open it IS the reply
 *                        (questions never block the editor; slash commands still work)
 *   before_agent_start   stage context (instructions, README, spec, plan, answers) → system prompt; tools on/off
 *   stage_done / plan_*  tools (src/tools.ts); plan.md changes only through them (src/lockdown.ts)
 *   agent_before_settle  the engine step: ask the user, approval checkpoint, verify + commit a work item, re-prompt, pause (src/engine.ts, src/loop.ts)
 *
 * Composed by ext/context-management (it imports ../memory for task registration). See README.md.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { askReply, beginImplement, bumpRetry, nextAction, pause, recordAnswer, recordReply, resume, start, toConversation } from "./src/engine.ts";
import { branchExists, branchFor, commitAll, createBranch, currentBranch, dirtyFiles, ensureRepo } from "./src/git.ts";
import { flowCompletions } from "./src/complete.ts";
import { completeEffort } from "./src/done.ts";
import { listText, openEffort } from "./src/efforts.ts";
import { startNextItem, resolveProposal, verifyItem, type LoopUi, type Step } from "./src/loop.ts";
import { flowBashReason, flowPathReason } from "./src/lockdown.ts";
import { approvalText, flowSection } from "./src/stages.ts";
import { flowDirExists, readState, setActive, type ActiveFlow } from "./src/state.ts";
import { createTask } from "./src/task.ts";
import { TOOL_NAMES, createTools } from "./src/tools.ts";

const inProgress = (a: ActiveFlow | null): a is ActiveFlow => !!a && a.phase !== "approved" && a.phase !== "complete";

export default function (pi: ExtensionAPI) {
  const unlocked = () => process.env.FLOW_UNLOCK === "1";
  for (const t of createTools()) pi.registerTool(t as any);

  const names = TOOL_NAMES as readonly string[];
  let toolsOn: boolean | null = null;
  const syncTools = (on: boolean) => {
    if (toolsOn === on) return;
    toolsOn = on;
    const cur = pi.getActiveTools().filter((t: string) => !names.includes(t));
    pi.setActiveTools(on ? [...cur, ...names] : cur);
  };
  const save = (cwd: string, a: ActiveFlow | null) => setActive(cwd, a);

  let cwdNow = process.cwd(); // getArgumentCompletions gets no ctx; session_start records the project dir
  pi.on("session_start", (_e, ctx) => {
    cwdNow = ctx.cwd;
    toolsOn = null;
    const a = readState(ctx.cwd).active;
    syncTools(inProgress(a));
    if (inProgress(a)) ctx.ui.notify(a.pendingQuestion ? `flow: ${a.dir} is waiting for your reply: ${a.pendingQuestion}` : `flow: ${a.dir} is in the ${a.stage} stage (${a.phase}). \`/flow continue\` to resume, \`/flow off\` to stop.`, "info");
  });

  const replyHint = "Type your answer as a normal message (slash commands and other work are fine meanwhile; `/flow continue` shows this again, `/flow off` stops the flow).";
  const post = (text: string) => pi.sendMessage({ customType: "flow", content: text, display: true });

  // A message the user types during a stage is input to that stage, not a new flow.
  pi.on("input", (event, ctx) => {
    const a = readState(ctx.cwd).active;
    if (!inProgress(a) || event.source === "extension" || event.text.trim().startsWith("/")) return { action: "continue" };
    const text = event.text.trim();
    if (a.phase === "awaiting_reply" && a.pendingQuestion) {
      save(ctx.cwd, recordReply(a, text));
      return { action: "transform", text: `Feedback on your ${a.stage === "implement" ? `work item ${a.item ?? ""}`.trim() : "plan"}: ${text}` };
    }
    if (a.phase === "working" && a.pendingQuestion) {
      const q = a.pendingQuestion;
      save(ctx.cwd, recordAnswer(a, text));
      return { action: "transform", text: `Answer to your question "${q}": ${text}` };
    }
    const next = toConversation(a);
    if (next !== a) save(ctx.cwd, next);
    return { action: "continue" };
  });

  pi.on("before_agent_start", (event, ctx) => {
    const sections = event.systemPromptOptions.sections;
    const a = readState(ctx.cwd).active;
    if (!inProgress(a)) {
      delete sections.flow;
      syncTools(false);
      return;
    }
    syncTools(true);
    sections.flow = flowSection(ctx.cwd, a);
  });

  pi.on("tool_call", (event, ctx) => {
    try {
      if (unlocked() || !flowDirExists(ctx.cwd)) return;
      let reason: string | null = null;
      if (event.toolName === "bash") {
        const cmd = (event.input as { command?: unknown })?.command;
        reason = typeof cmd === "string" ? flowBashReason(cmd) : null;
      } else {
        const path = (event.input as { path?: unknown })?.path;
        reason = typeof path === "string" ? flowPathReason(ctx.cwd, event.toolName, path) : null;
      }
      if (reason) return { block: true, reason };
    } catch {
      // guard must never break a tool call
    }
  });

  /** Run a loop step (pick an item / verify one), save the new state, and turn the result into what the settle hook returns. */
  const advance = async (cwd: string, a: ActiveFlow, ctx: any, entries: any[], step: (f: ActiveFlow, ui: LoopUi) => Promise<Step>) => {
    const r = await step(a, ctx.ui as LoopUi);
    save(cwd, r.flow);
    if (r.end === null) return { entries: [...entries, { type: "custom_message" as const, customType: "flow", content: r.message!, display: true }], continue: true };
    if (r.end === "waiting") return { entries: [...entries, { type: "custom_message" as const, customType: "flow", content: `${r.note}`, display: true }] };
    syncTools(false);
    if (r.end === "complete") ctx.ui.notify(`flow: ${r.note} Branch ${r.flow.git?.branch ?? "(no git)"} holds one commit per item.`, "info");
    else ctx.ui.notify(`flow: paused — ${r.note}`, "warning");
  };

  // The engine step: runs when a run has finished. Code decides what happens next.
  pi.on("agent_before_settle", async (event, ctx) => {
    const cwd = ctx.cwd;
    let a = readState(cwd).active;
    if (!inProgress(a)) return;
    try {
      const act = nextAction(a);
      const say = (content: string) => ({ type: "custom_message" as const, customType: "flow", content, display: true });
      if (act.kind === "plan_change") return await advance(cwd, a, ctx, event.entries, (f, u) => resolveProposal(cwd, f, u));
      if (act.kind === "ask") {
        // Not a dialog: the question is posted and the run ends; the user's next normal message is the answer (the input hook).
        return { entries: [...event.entries, say(`Question from the agent (${a.dir}):\n\n${act.question}\n\n${replyHint}`)] };
      }
      if (act.kind === "approve") {
        const ok = await ctx.ui.confirm(`Approve the ${a.stage} stage? (${a.dir})`, approvalText(cwd, a, act.summary));
        if (ok && a.stage === "plan") {
          ctx.ui.notify(`flow: plan approved. Spec and plan are in ${a.dir}/. Starting the implement loop.`, "info");
          if (a.git) {
            const c = commitAll(cwd, `plan: ${a.slug} approved`);
            if (!c.ok) ctx.ui.notify(`flow: could not commit the plan files (${c.out.slice(0, 200)}); continuing without that commit.`, "warning");
          }
          return await advance(cwd, beginImplement(a), ctx, event.entries, (f, u) => startNextItem(cwd, f, u));
        }
        const prompt = `The ${a.stage} result was not approved. What should change? Type your feedback as a normal message: the agent gets it and revises. (Slash commands still work meanwhile; \`/flow off\` stops the flow.)`;
        save(cwd, askReply(a, prompt));
        return { entries: [...event.entries, say(prompt)] };
      }
      if (act.kind === "verify") return await advance(cwd, a, ctx, event.entries, (f, u) => verifyItem(cwd, f, u));
      if (act.kind === "continue") {
        a = bumpRetry(a);
        save(cwd, a);
        return { entries: [...event.entries, say(act.message)], continue: true };
      }
      if (act.kind === "pause") {
        save(cwd, pause(a));
        ctx.ui.notify(`flow: paused — ${act.reason}. \`/flow continue\` to resume.`, "warning");
      }
    } catch (e) {
      ctx.ui.notify(`flow: engine error (${(e as Error).message}); flow paused.`, "error");
      if (a) save(cwd, pause(a));
    }
  });

  /** Resume an effort in its stage: the plan stage gets a nudge, the implement stage picks up its item. */
  const resumeActive = async (ctx: any, a: ActiveFlow) => {
    if (a.pendingQuestion) {
      syncTools(true);
      return void post(`${a.dir} is waiting for your reply:\n\n${a.pendingQuestion}\n\n${a.phase === "awaiting_reply" ? "Type your feedback as a normal message." : replyHint}`);
    }
    save(ctx.cwd, resume(a));
    syncTools(true);
    if (a.stage === "implement") {
      const r = a.pendingOp ? await resolveProposal(ctx.cwd, resume(a), ctx.ui as LoopUi) : await startNextItem(ctx.cwd, resume(a), ctx.ui as LoopUi);
      save(ctx.cwd, r.flow);
      if (r.end === null) return void pi.sendUserMessage(r.message!);
      syncTools(false);
      return void ctx.ui.notify(r.end === "complete" ? `flow: ${r.note}` : `flow: paused — ${r.note}`, r.end === "complete" ? "info" : "warning");
    }
    pi.sendUserMessage("Continue the plan stage.");
  };

  pi.registerCommand("flow", {
    getArgumentCompletions: (prefix: string) => flowCompletions(prefix, cwdNow),
    description: "Flow: `/flow` status · `plan <goal>` start a planned effort (then implements it item by item) · `list` efforts · `open <slug>` switch to or adopt an effort (the current one is parked) · `continue` resume · `done` complete a finished effort · `off` stop the flow (files stay).",
    handler: async (args, ctx) => {
      const [sub = "", ...rest] = (args ?? "").trim().split(/\s+/);
      const goal = rest.join(" ").trim();
      const a = readState(ctx.cwd).active;
      if (sub === "plan") {
        if (inProgress(a)) return void ctx.ui.notify(`flow: ${a.dir} is already in progress (${a.phase}). \`/flow continue\`, \`/flow open <slug>\` (parks it) or \`/flow off\` first.`, "warning");
        if (goal.length < 5) return void ctx.ui.notify("Usage: /flow plan <goal — what the effort should achieve>", "warning");
        let base: string | null = null;
        const repo = ensureRepo(ctx.cwd);
        if (repo.on) {
          base = currentBranch(ctx.cwd);
          if (!base) return void ctx.ui.notify("flow: not starting: the repo is on a detached HEAD (check out a branch first).", "warning");
          const dirty = dirtyFiles(ctx.cwd);
          if (dirty.length) return void ctx.ui.notify(`flow: not starting: uncommitted changes (${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? ", …" : ""}). Commit or stash them: each effort works on its own branch and commits per work item.`, "warning");
        }
        const t = createTask(ctx.cwd, goal);
        let gitInfo: ActiveFlow["git"] = null;
        let gitNote = repo.note;
        if (base) {
          const branch = branchFor(t.slug);
          const b = branchExists(ctx.cwd, branch) ? { ok: false, out: "branch already exists" } : createBranch(ctx.cwd, branch);
          if (b.ok) {
            gitInfo = { base, branch };
            gitNote = `${repo.note ? `${repo.note}; ` : ""}branch ${branch} (from ${base})`;
          } else gitNote = `git integration OFF: could not create ${branch} (${b.out.slice(0, 120)}); no commits will be made`;
        }
        save(ctx.cwd, start(t.slug, t.dir, gitInfo));
        syncTools(true);
        ctx.ui.notify(`flow: started ${t.dir}/ (${t.memory}; ${gitNote}). Plan stage running.`, "info");
        pi.sendUserMessage("Begin the plan stage now. The goal and the stage instructions are in your system prompt.");
      } else if (sub === "continue") {
        if (!inProgress(a)) return void ctx.ui.notify("flow: nothing to continue.", "info");
        await resumeActive(ctx, a);
      } else if (sub === "list") {
        ctx.ui.notify(listText(ctx.cwd), "info");
      } else if (sub === "open") {
        if (!goal) return void ctx.ui.notify(`${listText(ctx.cwd)}\nUsage: /flow open <slug>`, "info");
        const r = await openEffort(ctx.cwd, goal, ctx.ui as LoopUi);
        ctx.ui.notify(r.message, r.ok ? "info" : "warning");
        if (!r.ok) return;
        if (r.flow.phase === "complete") {
          syncTools(false);
          return void ctx.ui.notify(`flow: ${r.flow.dir} has every item done. \`/flow done\` completes it.`, "info");
        }
        await resumeActive(ctx, r.flow);
      } else if (sub === "done") {
        if (!a) return void ctx.ui.notify("flow: no effort to complete.", "info");
        if (a.phase !== "complete") return void ctx.ui.notify(`flow: ${a.dir} is not finished (${a.stage} stage, ${a.phase}). Every work item must be done first; \`/flow off\` abandons it.`, "warning");
        const r = await completeEffort(ctx.cwd, a, ctx.ui as LoopUi);
        save(ctx.cwd, null);
        syncTools(false);
        ctx.ui.notify(`flow: ${a.dir} complete.\n- ${r.report.join("\n- ")}`, "info");
      } else if (sub === "off") {
        save(ctx.cwd, null);
        syncTools(false);
        ctx.ui.notify("flow: stopped. Files in work/ are untouched; memory task status is unchanged.", "info");
      } else if (sub === "" || sub === "status") {
        ctx.ui.notify(
          a ? `flow: ${a.dir} — ${a.stage} stage${a.item ? ` (${a.item}, round ${a.round})` : ""}, ${a.phase}, ${a.mode} mode${a.git ? `, branch ${a.git.branch}` : ""}${a.pendingQuestion ? `, waiting for your reply: ${a.pendingQuestion}` : ""}` : "flow: no effort in progress. `/flow plan <goal>` starts one.",
          "info",
        );
      } else ctx.ui.notify("Usage: /flow [status | plan <goal> | list | open <slug> | continue | done | off]", "warning");
    },
  });
}
