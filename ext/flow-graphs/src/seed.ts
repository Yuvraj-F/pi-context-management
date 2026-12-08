/** Seed graph: the flow plan→approval→implement loop, ported as the first graph (also the validator test fixture). */
import type { GraphFile } from "./types.ts";

export const seedGraph = (name = "flow"): GraphFile => ({
  name,
  start: "plan",
  nodes: [
    { name: "plan", type: "llm", outputs: ["done", "question"], produces: ["items"], prompt: "Derive a short task plan from the user's goal (or the session context if a goal was given) and pass its work items as the `items` artifact (a list of short strings) when you exit \"done\". If no goal is known, exit with \"question\" to ask the user what to work on." },
    { name: "plan-approval", type: "approval", outputs: ["approved", "rejected"], inputs: ["plan.items"] },
    { name: "answer", type: "user", outputs: ["answered"] },
    { name: "pick-item", type: "code", file: "pick-item.js", outputs: ["item", "complete"], inputs: ["plan.items"] },
    { name: "implement", type: "llm", outputs: ["done", "question"], prompt: "Implement the current item from the plan. If something is genuinely blocking, exit with \"question\" to ask the user." },
    { name: "user-answer", type: "user", outputs: ["answered"] },
    { name: "verify", type: "approval", outputs: ["ok", "rework", "stop"] },
    { name: "commit", type: "code", file: "commit.js", outputs: ["committed"] },
    { name: "finish", type: "llm", outputs: ["done"], prompt: "Write a one-line summary of what the run accomplished (this becomes the run's outcome in your node_done summary)." },
  ],
  edges: [
    { from: "plan", to: "plan-approval", label: "done" },
    { from: "plan", to: "answer", label: "question" },
    { from: "answer", to: "plan", label: "answered" },
    { from: "plan-approval", to: "pick-item", label: "approved" },
    { from: "plan-approval", to: "plan", label: "rejected" },
    { from: "pick-item", to: "implement", label: "item" },
    { from: "pick-item", to: "finish", label: "complete" },
    { from: "implement", to: "verify", label: "done" },
    { from: "implement", to: "user-answer", label: "question" },
    { from: "user-answer", to: "implement", label: "answered" },
    { from: "verify", to: "commit", label: "ok" },
    { from: "verify", to: "implement", label: "rework" },
    { from: "verify", to: "finish", label: "stop" },
    { from: "commit", to: "pick-item", label: "committed" },
  ],
});

/** Stub node code installed by /graph init. Deliberately minimal: filling these in is the agent's first edit proposal. */
export const seedNodeFiles: Record<string, string> = {
  "pick-item.js":
    `// Seed stub: pick the next work item. Exit "item" with a note naming it, or "complete" when nothing is left.\n` +
    `// Expected to be replaced by a real implementation via a graph edit proposal.\n` +
    `export function run() {\n` +
    `  return { output: "complete", note: "seed stub — no item source yet" };\n` +
    `}\n`,
  "commit.js":
    `// Seed stub: commit the finished item. Exit "committed".\n` +
    `export function run() {\n` +
    `  return { output: "committed", note: "seed stub — no commit performed" };\n` +
    `}\n`,
};
