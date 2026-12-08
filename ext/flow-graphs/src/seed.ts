/** Seed graph: the flow plan→approval→implement loop, ported as the first graph (also the validator test fixture). */
import type { GraphFile } from "./types.ts";

export const seedGraph = (name = "flow"): GraphFile => ({
  name,
  start: "plan",
  nodes: [
    { name: "plan", type: "llm", outputs: ["done", "question"] },
    { name: "plan-approval", type: "approval", outputs: ["approved", "rejected"] },
    { name: "answer", type: "user", outputs: ["answered"] },
    { name: "pick-item", type: "code", file: "pick-item.js", outputs: ["item", "complete"] },
    { name: "implement", type: "llm", outputs: ["done", "question"] },
    { name: "user-answer", type: "user", outputs: ["answered"] },
    { name: "verify", type: "approval", outputs: ["ok", "rework", "stop"] },
    { name: "commit", type: "code", file: "commit.js", outputs: ["committed"] },
    { name: "finish", type: "llm", outputs: ["done"] },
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
