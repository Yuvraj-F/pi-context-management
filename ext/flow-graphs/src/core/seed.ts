/** Seed graph: a working plan → approval → implement → verify → commit loop (also the validator test fixture).
 * Per item: pick-item (code) hands out the next item, implement (llm) builds it, verify (approval) shows the agent's
 * report and asks the user, rework goes through a feedback node so the agent learns what to fix, commit (llm) commits. */
import type { GraphFile } from "./types.ts";

export const seedGraph = (name = "flow"): GraphFile => ({
  name,
  start: "plan",
  nodes: [
    {
      name: "plan", type: "llm", outputs: ["done"], produces: ["items"], inputsOptional: ["plan-feedback.response"],
      prompt:
        "If plan-feedback.response is present, it is the user's reason for rejecting your last plan: revise accordingly. Read the user's goal (or the session context) and explore the project as needed. Break the work into a short list of SMALL work items, each independently buildable, checkable and committable, in a sensible order (foundations first). " +
        "Pass them as the `items` artifact: a list of strings, each one self-contained (what to build and how to tell it works). Keep it to what the goal needs. " +
        'If the goal is unclear, use the reserved "ask" exit to ask the user before planning.',
    },
    { name: "plan-approval", type: "approval", outputs: ["approved", "rejected"], inputs: ["plan.items"] },
    { name: "plan-feedback", type: "user", outputs: ["answered"] },
    { name: "pick-item", type: "code", file: "pick-item.js", outputs: ["item", "complete"], inputs: ["plan.items"], produces: ["item", "index"] },
    {
      name: "implement", type: "llm", outputs: ["done"], inputs: ["pick-item.item"], inputsOptional: ["feedback.response"],
      prompt:
        "Implement the current item (pick-item.item) in the project with your normal tools. Touch only what this item needs. Run the project's tests or otherwise check that it works, and fix what fails. " +
        "If feedback.response is present and was produced AFTER the current item was picked, it is the user's rework request: address it first. " +
        "When done, your final message before exiting is the report the user judges: what you changed (files), how you checked it, and anything left undone.",
    },
    { name: "verify", type: "approval", outputs: ["ok", "rework", "stop"], inputs: ["implement.response"] },
    { name: "feedback", type: "user", outputs: ["answered"] },
    {
      name: "commit", type: "llm", outputs: ["committed"], inputs: ["pick-item.item"],
      prompt: "Commit the work for the current item with git: stage the changes for this item and commit with a short, specific message. Do not push. If there is nothing to commit, say so and exit anyway.",
    },
    {
      name: "finish", type: "llm", outputs: ["done"],
      prompt: "Write a short summary of what the run accomplished (this becomes the run's outcome in your node_done summary).",
    },
  ],
  edges: [
    { from: "plan", to: "plan-approval", label: "done" },
    { from: "plan-approval", to: "pick-item", label: "approved" },
    { from: "plan-approval", to: "plan-feedback", label: "rejected" },
    { from: "plan-feedback", to: "plan", label: "answered" },
    { from: "pick-item", to: "implement", label: "item" },
    { from: "pick-item", to: "finish", label: "complete" },
    { from: "implement", to: "verify", label: "done" },
    { from: "verify", to: "commit", label: "ok" },
    { from: "verify", to: "feedback", label: "rework" },
    { from: "verify", to: "finish", label: "stop" },
    { from: "feedback", to: "implement", label: "answered" },
    { from: "commit", to: "pick-item", label: "committed" },
  ],
});

/** Node code installed by /graph init. Code nodes cannot import modules (see scan.ts), so they only compute. */
export const seedNodeFiles: Record<string, string> = {
  "pick-item.js":
    `// Hand out the next plan item, one per visit. Exit "item" (artifacts: item, index) or "complete" when none are left.\n` +
    `export function run({ inputs, state }) {\n` +
    `  const items = inputs["plan.items"]?.value;\n` +
    `  if (!Array.isArray(items)) return { output: "ask", note: "plan.items is not a list — what should be built?" };\n` +
    `  const prev = state.artifacts?.["pick-item.index"]?.value;\n` +
    `  const index = typeof prev === "number" ? prev + 1 : 0;\n` +
    `  if (index >= items.length) return { output: "complete", note: "all " + items.length + " items done" };\n` +
    `  return { output: "item", note: "item " + (index + 1) + "/" + items.length, artifacts: { item: items[index], index } };\n` +
    `}\n`,
};
