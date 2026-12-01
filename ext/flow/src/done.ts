/**
 * Completing an effort (`/flow done`, only when every work item is done): the memory task is marked done, the
 * flow state is cleared, and the user is OFFERED a local merge of the effort branch into the branch it started from.
 * The merge is a prompt that must be answered yes; nothing is merged otherwise. The effort branch and `work/<slug>/`
 * (spec, plan, audit) are kept: they are the record of what was done.
 */
import { join } from "node:path";
import { inactiveReason } from "../../memory/src/enabled.ts";
import { setTask } from "../../memory/src/ops.ts";
import { localDate, storeRootOf } from "../../memory/src/store.ts";
import { checkout, dirtyFiles, mergeAbort, mergeNoFf } from "./git.ts";
import type { LoopUi } from "./loop.ts";
import { loadPlan, taskTitle } from "./planfile.ts";
import type { ActiveFlow } from "./state.ts";

export interface Completed {
  /** lines for the user: what happened */
  report: string[];
}

export async function completeEffort(cwd: string, a: ActiveFlow, ui: LoopUi): Promise<Completed> {
  const report: string[] = [];
  const dir = join(cwd, a.dir);
  const { plan } = loadPlan(dir, taskTitle(dir, a.slug));
  const n = plan.items.length;

  if (inactiveReason(cwd) === null) {
    const r = setTask(
      storeRootOf(cwd),
      {
        slug: a.slug,
        status: "done",
        description: `Flow effort completed: ${n} work item${n === 1 ? "" : "s"} verified${a.git ? ` and committed on ${a.git.branch}` : ""}; spec and plan kept in ${a.dir}/`,
        state: `Completed by the flow. The spec, plan and audit log are kept in ${a.dir}/.`,
        next_steps: "(none: the effort is complete)",
      },
      localDate(),
    );
    report.push(r.ok ? `memory task "${a.slug}" marked done` : `memory task not updated (${r.message})`);
  } else report.push("memory not active: no memory task to update");

  if (a.git) {
    const { base, branch } = a.git;
    const yes = await ui.confirm(`Merge ${branch} into ${base}?`, `Local merge (--no-ff) of ${n} verified work item${n === 1 ? "" : "s"}. Nothing is merged unless you answer yes; the branch is kept either way.`);
    if (!yes) report.push(`not merged: branch ${branch} kept (you are on it); merge into ${base} when ready`);
    else if (dirtyFiles(cwd).length) report.push(`not merged: the working tree has uncommitted changes; commit them, then merge ${branch} into ${base} by hand`);
    else {
      const co = checkout(cwd, base);
      if (!co.ok) report.push(`not merged: could not check out ${base} (${co.out.slice(0, 150)})`);
      else {
        const m = mergeNoFf(cwd, branch, `Merge ${branch}: ${plan.title || a.slug}`);
        if (m.ok) report.push(`merged ${branch} into ${base} (you are on ${base}; the branch is kept)`);
        else {
          mergeAbort(cwd);
          checkout(cwd, branch);
          report.push(`merge into ${base} failed and was aborted (${m.out.slice(0, 150)}); you are back on ${branch}`);
        }
      }
    }
  }
  return { report };
}
