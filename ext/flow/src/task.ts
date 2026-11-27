/**
 * Starting an effort: create `work/<slug>/` with a README (the single home of "what this is"), and register the
 * effort in project memory as an active task (lifecycle status only; no progress is mirrored there).
 * Memory is optional: when its store is not active the effort is simply not registered.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inactiveReason } from "../../memory/src/enabled.ts";
import { setTask } from "../../memory/src/ops.ts";
import { localDate, storeRootOf } from "../../memory/src/store.ts";

export const WORK_DIR = "work";

export function slugify(goal: string): string {
  const words = goal.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  let slug = "";
  for (const w of words) {
    if ((slug ? `${slug}-${w}` : w).length > 40) break;
    slug = slug ? `${slug}-${w}` : w;
  }
  return slug || "effort";
}

/** First sentence/line of the goal, used as the README title. */
export function titleOf(goal: string): string {
  const first = goal.trim().split(/\n|(?<=[.!?])\s/)[0].replace(/\s+/g, " ");
  return first.length > 80 ? `${first.slice(0, 77)}…` : first;
}

export function readmeText(slug: string, goal: string): string {
  return [
    `# ${titleOf(goal)}`,
    "",
    goal.trim(),
    "",
    "## Files",
    "",
    "- [spec.md](spec.md) — what and why, requirements, constraints",
    "- [plan.md](plan.md) — work items with status and dependencies (managed by the plan tools; not edited by hand)",
    "",
    "## Notes",
    "",
    `Decisions, facts and pitfalls for this effort are kept in project memory (task \`${slug}\`); they are not repeated here.`,
    "",
  ].join("\n");
}

export interface Started {
  slug: string;
  dir: string; // relative
  memory: string; // what happened with memory registration
}

export function createTask(cwd: string, goal: string): Started {
  const base = slugify(goal);
  let slug = base;
  for (let n = 2; existsSync(join(cwd, WORK_DIR, slug)); n++) slug = `${base}-${n}`;
  const dir = `${WORK_DIR}/${slug}`;
  mkdirSync(join(cwd, dir), { recursive: true });
  writeFileSync(join(cwd, dir, "README.md"), readmeText(slug, goal));

  let memory = "memory not active in this project: effort not registered";
  if (inactiveReason(cwd) === null) {
    const r = setTask(
      storeRootOf(cwd),
      { slug, status: "active", goal: titleOf(goal), state: `Managed by the flow in ${dir}/ — see README.md and plan.md there.` },
      localDate(),
    );
    memory = r.ok ? `registered as memory task "${slug}"` : `memory task not created (${r.message})`;
  }
  return { slug, dir, memory };
}
