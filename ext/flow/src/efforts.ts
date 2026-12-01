/**
 * Several efforts in one project: list them, switch between them, adopt an older one.
 *
 *   listEfforts   scan work/<slug>/ (+ parked state) → one line each: items done/total, stage, active/parked/idle
 *   openEffort    make <slug> the active effort. The effort that was active is PARKED (its item, round and branch stay in
 *                 state.json), a parked one resumes where it stopped, an effort with no saved state is ADOPTED: its plan
 *                 decides the stage (no plan → plan stage; plan → implement loop after the user confirms it is approved),
 *                 missing `verify:` checks are asked for, and its git branch is created or checked out.
 *
 * Nothing is changed until every question is answered and the git preflight passed (clean tree, a branch to be on).
 * User interaction goes through `LoopUi`, so this is testable without pi.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beginImplement, start } from "./engine.ts";
import { branchExists, branchFor, checkout, commitAll, createBranch, currentBranch, dirtyFiles, ensureRepo, repoState } from "./git.ts";
import type { LoopUi } from "./loop.ts";
import { verifyProblems, type Plan } from "./plan.ts";
import { applyPlanOp, loadPlan, taskTitle } from "./planfile.ts";
import { readState, writeState, type ActiveFlow } from "./state.ts";
import { WORK_DIR } from "./task.ts";

export interface EffortInfo {
  slug: string;
  items: number;
  done: number;
  /** active = the running one · parked = set aside, position saved · idle = a work/ directory flow has no state for */
  status: "active" | "parked" | "idle";
  detail: string;
}

const where = (a: ActiveFlow) => `${a.stage} stage${a.item ? ` (${a.item}, round ${a.round})` : ""}, ${a.phase}`;

export function listEfforts(cwd: string): EffortInfo[] {
  const st = readState(cwd);
  const slugs = new Set<string>(Object.keys(st.parked));
  if (st.active) slugs.add(st.active.slug);
  try {
    for (const d of readdirSync(join(cwd, WORK_DIR), { withFileTypes: true })) if (d.isDirectory()) slugs.add(d.name);
  } catch {
    // no work/ yet
  }
  const out: EffortInfo[] = [];
  for (const slug of [...slugs].sort()) {
    const dir = join(cwd, WORK_DIR, slug);
    if (!existsSync(dir) && !st.parked[slug] && st.active?.slug !== slug) continue;
    const { plan, exists } = loadPlan(dir, slug);
    const flow = st.active?.slug === slug ? st.active : st.parked[slug];
    const status = st.active?.slug === slug ? "active" : st.parked[slug] ? "parked" : "idle";
    const detail = flow ? where(flow) : exists ? "no flow state (adopt with /flow open)" : "no plan yet";
    out.push({ slug, items: plan.items.length, done: plan.items.filter((i) => i.status === "done").length, status, detail: existsSync(dir) ? detail : `${detail}; directory missing` });
  }
  return out;
}

export const listText = (cwd: string): string => {
  const l = listEfforts(cwd);
  if (!l.length) return "flow: no efforts yet. `/flow plan <goal>` starts one.";
  return ["flow efforts:", ...l.map((e) => `${e.status === "active" ? "*" : " "} ${e.slug} — ${e.done}/${e.items} items · ${e.status} · ${e.detail}`)].join("\n");
};

export type Opened = { ok: true; flow: ActiveFlow; message: string } | { ok: false; message: string };

/** Ask for a check for every unfinished item that has none. Blank = `review` (the user judges the diff). null = gave up. */
async function collectVerifies(plan: Plan, ui: LoopUi): Promise<Record<string, string> | null> {
  const got: Record<string, string> = {};
  for (const it of plan.items) {
    if (it.status === "done" || it.verify) continue;
    let v: string | null = null;
    for (let tries = 0; tries < 3 && v === null; tries++) {
      const typed = (await ui.input(`How is ${it.id} "${it.title}" verified? (shell command, one line; blank = review: you judge the diff)`, "e.g. node --test test/x.test.ts"))?.trim();
      if (typed === undefined) return null; // dialog dismissed
      const cand = typed === "" ? "review" : typed;
      const bad = verifyProblems(cand);
      if (bad.length) ui.notify(`flow: ${bad.join("; ")}`, "warning");
      else v = cand;
    }
    if (v === null) return null;
    got[it.id] = v;
  }
  return got;
}

const mainBranch = (cwd: string) => ["main", "master"].find((b) => branchExists(cwd, b)) ?? null;

/** Make sure the project has a repo (running `git init` when it has none) and work out the effort's branch. Nothing about the effort is changed. */
function resolveGit(cwd: string, slug: string): { git: ActiveFlow["git"]; note: string } | { error: string } {
  const repo = ensureRepo(cwd);
  if (!repo.on) return { git: null, note: repo.note };
  let base = currentBranch(cwd);
  if (!base) return { error: "flow: not switching: the repo is on a detached HEAD (check out a branch first)." };
  if (base.startsWith("effort/")) base = mainBranch(cwd) ?? base;
  return { git: { base, branch: branchFor(slug) }, note: repo.note };
}

export async function openEffort(cwd: string, slug: string, ui: LoopUi): Promise<Opened> {
  const st = readState(cwd);
  if (st.active?.slug === slug) return { ok: true, flow: st.active, message: `flow: ${slug} is already the active effort.` };
  const dir = `${WORK_DIR}/${slug}`;
  const parked = st.parked[slug];
  if (!parked && !existsSync(join(cwd, dir))) return { ok: false, message: `flow: no effort "${slug}" (no ${dir}/). \`/flow list\` shows the efforts.` };

  // Preflight (nothing changed yet): a clean tree, because switching efforts switches git branches.
  if (repoState(cwd) === "root") {
    const dirty = dirtyFiles(cwd);
    if (dirty.length) return { ok: false, message: `flow: not switching: uncommitted changes (${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? ", …" : ""}). Commit or stash them first; the effort's position is kept either way.` };
  }

  let target: ActiveFlow;
  let how: string;
  let verifies: Record<string, string> = {};
  let gitNote = "";
  if (parked) {
    target = parked;
    how = `resuming ${slug} (${where(parked)})`;
    if (!parked.git) {
      // parked without git (e.g. before the git integration existed): give it a repo and branch now
      const g = resolveGit(cwd, slug);
      if ("error" in g) return { ok: false, message: g.error };
      gitNote = g.note;
      target = { ...parked, git: g.git };
    }
  } else {
    const { plan, errors, exists } = loadPlan(join(cwd, dir), taskTitle(join(cwd, dir), slug));
    if (errors.length) return { ok: false, message: `flow: ${dir}/plan.md is malformed (${errors.join("; ")}). Fix it first.` };
    const todo = plan.items.filter((i) => i.status !== "done").length;
    const approved = exists && plan.items.length > 0 && (await ui.confirm(`Adopt ${slug}: treat its plan as approved?`, `${plan.items.length} items (${plan.items.length - todo} done, ${todo} to do). Yes = implement the remaining items (the loop picks them in order). No = reopen the plan stage to keep refining.`));
    if (approved) {
      const got = await collectVerifies(plan, ui);
      if (got === null) return { ok: false, message: `flow: not adopting ${slug}: every unfinished item needs a verify check.` };
      verifies = got;
      const g = resolveGit(cwd, slug);
      if ("error" in g) return { ok: false, message: g.error };
      gitNote = g.note;
      target = beginImplement(start(slug, dir, g.git));
      how = `adopted ${slug}: implement loop`;
    } else {
      const g = resolveGit(cwd, slug);
      if ("error" in g) return { ok: false, message: g.error };
      gitNote = g.note;
      target = start(slug, dir, g.git);
      how = `adopted ${slug}: plan stage`;
    }
  }

  // Git: be on the effort's branch.
  if (target.git) {
    const b = target.git.branch;
    if (currentBranch(cwd) !== b) {
      const r = branchExists(cwd, b) ? checkout(cwd, b) : createBranch(cwd, b);
      if (!r.ok) return { ok: false, message: `flow: could not switch to ${b}: ${r.out.slice(0, 200)}` };
    }
  }
  if (Object.keys(verifies).length) {
    const d = join(cwd, dir);
    const r = applyPlanOp(d, taskTitle(d, slug), "adopt", { verifies }, (p) => ({ plan: { ...p, items: p.items.map((i) => (verifies[i.id] ? { ...i, verify: verifies[i.id] } : i)) } }));
    if (!r.ok) return { ok: false, message: `flow: could not write the checks: ${r.message}` };
    if (target.git) commitAll(cwd, `plan: ${slug} adopted (verify checks added)`);
  }

  // Park the effort that was running (position kept), then make the target active.
  const next: Record<string, ActiveFlow> = { ...st.parked };
  delete next[slug];
  let note = "";
  if (st.active) {
    const a = st.active;
    next[a.slug] = a.phase === "complete" ? a : { ...a, phase: "paused", mode: "auto", retries: 0 };
    note = ` ${a.slug} is parked.`;
  }
  writeState(cwd, { version: 1, active: target, parked: next });
  return { ok: true, flow: target, message: `flow: ${how}.${gitNote ? ` Git: ${gitNote}.` : ""}${note}` };
}
