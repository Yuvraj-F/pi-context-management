/**
 * The flow engine: pure state transitions, no I/O, no pi. index.ts feeds it events (the agent called
 * stage_done, the run settled, the user answered) and performs the action it returns.
 *
 *   working ──stage_done(needs_user_input)──▶ ask the user ──answer──▶ working
 *   working ──stage_done(done, valid)──────▶ awaiting_approval ──yes──▶ approved
 *                                                          └──no (feedback)──▶ working
 *   implement stage (per work item, after plan approval):
 *   working ──stage_done(done)──▶ verifying ──code runs the check──▶ pass: commit, next item · fail: back to working (MAX_ROUNDS, then ask)
 *   working ──run ended without stage_done──▶ (auto) re-prompt, up to MAX_RETRIES, then paused
 *                                            (conversation) wait for the user
 */
import type { ActiveFlow } from "./state.ts";

export const MAX_RETRIES = 3;

export const MAX_ROUNDS = 3;

export function start(slug: string, dir: string, git: ActiveFlow["git"] = null): ActiveFlow {
  return { slug, dir, stage: "plan", phase: "working", mode: "auto", pendingQuestion: null, summary: null, answers: [], feedback: [], retries: 0, item: null, round: 0, failure: null, git };
}

/** The plan was approved: the effort moves on to the per-item implement loop (code picks the first item). */
export function beginImplement(a: ActiveFlow): ActiveFlow {
  return { ...a, stage: "implement", phase: "working", mode: "auto", pendingQuestion: null, summary: null, answers: [], feedback: [], retries: 0, item: null, round: 0, failure: null };
}

export interface StageDoneArgs {
  done?: boolean;
  needs_user_input?: boolean;
  question?: string;
  summary?: string;
}
export interface StageDoneOutcome {
  flow: ActiveFlow;
  text: string;
  isError: boolean;
  /** end the run right after this tool call (the engine takes over at the settle boundary) */
  terminate: boolean;
}

/** The agent called stage_done. `problems` = the stage's own validation of its outputs (only used when done). */
export function stageDone(a: ActiveFlow, args: StageDoneArgs, problems: string[]): StageDoneOutcome {
  const done = args.done === true;
  const ask = args.needs_user_input === true;
  if (done && ask) return { flow: a, text: "Set either done=true or needs_user_input=true, not both.", isError: true, terminate: false };
  if (ask) {
    const q = (args.question ?? "").trim();
    if (!q) return { flow: a, text: "needs_user_input=true requires a non-empty `question`.", isError: true, terminate: false };
    return { flow: { ...a, pendingQuestion: q.slice(0, 1000), retries: 0 }, text: "Question recorded. The user will be asked; you will continue with their answer.", isError: false, terminate: true };
  }
  if (!done) return { flow: a, text: "Noted. The stage is not finished: keep working, then call stage_done with done=true (or needs_user_input=true with a question).", isError: false, terminate: false };
  const summary = (args.summary ?? "").trim();
  if (!summary) return { flow: a, text: "done=true requires a `summary` of what the stage produced.", isError: true, terminate: false };
  if (problems.length) {
    return { flow: a, text: `The stage cannot be finished yet:\n${problems.map((p) => `- ${p}`).join("\n")}\nFix these, then call stage_done again.`, isError: true, terminate: false };
  }
  if (a.stage === "implement") return { flow: { ...a, phase: "verifying", summary: summary.slice(0, 2000), retries: 0 }, text: "Work item reported done. Code now runs its check; you will hear the result.", isError: false, terminate: true };
  return { flow: { ...a, phase: "awaiting_approval", summary: summary.slice(0, 2000), retries: 0 }, text: "Stage complete. The user will now be asked to approve it.", isError: false, terminate: true };
}

export type Action =
  | { kind: "none" }
  | { kind: "ask"; question: string }
  | { kind: "approve"; summary: string }
  | { kind: "verify" }
  | { kind: "plan_change"; op: NonNullable<ActiveFlow["pendingOp"]> }
  | { kind: "continue"; message: string }
  | { kind: "pause"; reason: string };

/** What to do when a run has settled. */
export function nextAction(a: ActiveFlow): Action {
  if (a.phase === "approved" || a.phase === "paused" || a.phase === "complete" || a.phase === "awaiting_reply") return { kind: "none" };
  if (a.pendingOp) return { kind: "plan_change", op: a.pendingOp };
  if (a.pendingQuestion) return { kind: "ask", question: a.pendingQuestion };
  if (a.phase === "verifying") return { kind: "verify" };
  if (a.phase === "awaiting_approval") return { kind: "approve", summary: a.summary ?? "(no summary)" };
  if (a.mode === "conversation") return { kind: "none" };
  if (a.retries >= MAX_RETRIES) return { kind: "pause", reason: `the agent ended ${MAX_RETRIES} runs in a row without calling stage_done` };
  return {
    kind: "continue",
    message: `The ${a.stage} stage is not finished. Continue working. When the stage outputs are complete call stage_done(done=true, summary=...); if you need information from the user call stage_done(needs_user_input=true, question=...). Do not just stop.`,
  };
}

export const bumpRetry = (a: ActiveFlow): ActiveFlow => ({ ...a, retries: a.retries + 1 });
export const pause = (a: ActiveFlow): ActiveFlow => ({ ...a, phase: "paused" });
export const resume = (a: ActiveFlow): ActiveFlow => ({ ...a, phase: "working", mode: "auto", retries: 0 });
export const toConversation = (a: ActiveFlow): ActiveFlow => (a.phase === "approved" || a.phase === "complete" ? a : { ...a, mode: "conversation", phase: a.phase === "paused" ? "working" : a.phase, retries: 0 });

/** The user's typed reply to the agent's question (questions never block the editor: the next normal message is the answer). */
export function recordAnswer(a: ActiveFlow, answer: string): ActiveFlow {
  return { ...a, answers: [...a.answers, { q: a.pendingQuestion ?? "", a: answer }], pendingQuestion: null, mode: "auto", retries: 0 };
}

/** The user's verdict on a proposed plan change: approved (applied elsewhere) or rejected with free-text feedback. */
export function recordPlanVerdict(a: ActiveFlow, applied: boolean, feedback?: string): ActiveFlow {
  return { ...a, pendingOp: null, mode: "auto", retries: 0, feedback: applied || !feedback?.trim() ? a.feedback : [...a.feedback, feedback.trim()] };
}

/** Wait for the user's typed feedback (a rejected result, or an item that failed its check MAX_ROUNDS times). `prompt` is shown to them. */
export const askReply = (a: ActiveFlow, prompt: string): ActiveFlow => ({ ...a, phase: "awaiting_reply", pendingQuestion: prompt, retries: 0 });

/** The user's typed feedback arrived: back to work with it recorded; an item that used up its rounds gets a fresh set. */
export function recordReply(a: ActiveFlow, text: string): ActiveFlow {
  return { ...a, phase: "working", mode: "auto", pendingQuestion: null, summary: null, feedback: [...a.feedback, text], round: a.round >= MAX_ROUNDS ? 0 : a.round, retries: 0 };
}

/** The user's verdict at the approval checkpoint. */
export function recordApproval(a: ActiveFlow, approved: boolean, feedback?: string): ActiveFlow {
  if (approved) return { ...a, phase: "approved" };
  return { ...a, phase: "working", summary: null, feedback: feedback?.trim() ? [...a.feedback, feedback.trim()] : a.feedback, retries: 0 };
}
