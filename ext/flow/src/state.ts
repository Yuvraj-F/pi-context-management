/**
 * Flow state: where the active flow is. Small JSON file `.pi/flow/state.json`. Content (README, spec,
 * plan) lives in the task directory, never here; this file only holds position, the pending question
 * and the answers/feedback the stage still needs. Written atomically.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const STATE_REL = ".pi/flow/state.json";

/** working: the agent is in a stage · awaiting_approval: plan stage done, user decides · verifying: implement stage done, code runs the check ·
 *  awaiting_reply: waiting for the user's typed reply (feedback after a rejection or failed rounds; the prompt is in pendingQuestion) ·
 *  paused: waiting for /flow continue · complete: every work item is done · approved: legacy terminal value (plan-only flows) */
export type Phase = "working" | "awaiting_approval" | "verifying" | "awaiting_reply" | "approved" | "paused" | "complete";
export type Mode = "auto" | "conversation";

export interface ActiveFlow {
  slug: string;
  dir: string; // task directory, relative to the project (work/<slug>)
  stage: "plan" | "implement";
  phase: Phase;
  /** auto = the engine keeps the stage going; conversation = the user is talking to the agent inside the stage */
  mode: Mode;
  pendingQuestion: string | null;
  summary: string | null; // the agent's summary when it called stage_done(done=true)
  answers: Array<{ q: string; a: string }>;
  feedback: string[]; // reasons the user gave when rejecting the stage result
  retries: number; // consecutive runs that ended without stage_done
  /** implement stage: the work item being worked on (null between items) */
  item: string | null;
  /** implement stage: failed verify rounds for the current item */
  round: number;
  /** implement stage: output of the last failed verify run, shown to the agent */
  failure: string | null;
  /** git integration (only when the project dir is a repo root): the branch the effort was started from and its own branch */
  git: { base: string; branch: string } | null;
  /** implement stage: a plan_* call awaiting the user's approval (the plan stays flexible mid-loop; every change is approved) */
  pendingOp: { tool: string; args: Record<string, unknown>; reason: string } | null;
}
export interface FlowState {
  version: 1;
  active: ActiveFlow | null;
  /** efforts set aside by `/flow open <other>`: slug → their saved position (item, round, git branch, ...) */
  parked: Record<string, ActiveFlow>;
}

const withDefaults = (a: any): ActiveFlow => ({ item: null, round: 0, failure: null, git: null, pendingOp: null, ...a });

export function readState(cwd: string): FlowState {
  try {
    const s = JSON.parse(readFileSync(join(cwd, STATE_REL), "utf8"));
    if (s && s.version === 1) {
      const parked: Record<string, ActiveFlow> = {};
      for (const [k, v] of Object.entries(s.parked ?? {})) parked[k] = withDefaults(v);
      return { version: 1, active: s.active ? withDefaults(s.active) : null, parked };
    }
  } catch {
    // missing or unreadable → empty state
  }
  return { version: 1, active: null, parked: {} };
}

export function writeState(cwd: string, state: FlowState): void {
  const f = join(cwd, STATE_REL);
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  renameSync(tmp, f);
}

/** Replace the active effort; parked efforts are kept. */
export function setActive(cwd: string, active: ActiveFlow | null): void {
  writeState(cwd, { ...readState(cwd), active });
}

export function flowDirExists(cwd: string): boolean {
  return existsSync(join(cwd, ".pi", "flow"));
}
