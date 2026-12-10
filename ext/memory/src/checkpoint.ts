/**
 * End-of-run memory checkpoint. When a run changed things but never wrote to memory, the extension asks the agent
 * (once) to decide what belongs in memory before the run settles. Pure helpers (no pi imports); wired in ../index.ts.
 */

export interface Call {
  name: string;
  /** One short line: the tool's most telling argument. */
  key: string;
}

export const MEMORY_WRITE_TOOLS = ["memory_add", "memory_fact", "memory_task", "memory_edit"] as const;

const READ_ONLY_TOOL_RE = /^(read|grep|find|ls|glob|memory_search|web_?(fetch|search)|comfy_(list|inspect|get|status|view|search|log)\w*)$/;
const MUTATING_BASH_RE = new RegExp(
  [
    String.raw`\bgit\s+(commit|add|merge|rebase|cherry-pick|reset|stash|tag|apply)\b`,
    String.raw`\bsed\s+(-\w*i|--in-place)`,
    String.raw`\b(tee|cp|mv|rm|mkdir|touch|chmod|ln|patch)\s`,
    String.raw`[^<>=|&\-\d]>{1,2}\s*(?!&|/dev/null)\S`,
    String.raw`\b(npm|pnpm|yarn)\s+(i|install|add|remove)\b`,
    String.raw`\bpip3?\s+install\b`,
    String.raw`\b(python3?|node)\s+-?\s*<<`,
  ].join("|"),
);

/** True when a (successful) tool call changed something outside memory: files, git, installs, workflows. */
export function isMutating(name: string, args: any): boolean {
  if (name.startsWith("memory_") || READ_ONLY_TOOL_RE.test(name)) return false;
  if (name === "bash") return typeof args?.command === "string" && MUTATING_BASH_RE.test(args.command);
  return true; // write, edit and any other tool (comfy_set, comfy_run, ...)
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

/** Short description of a call's most telling argument. */
export function callKey(args: any): string {
  const a = args ?? {};
  const key = a.path ?? a.file_path ?? a.command ?? a.workflow ?? Object.values(a).find((v) => typeof v === "string");
  return typeof key === "string" ? clip(key, 100) : "";
}

/**
 * Suggestion block for the checkpoint: paths this run touched (from the same collector the
 * injection dedup uses), so new notes can bind to files still in context. Empty → no block.
 */
export function bindingHint(paths: string[]): string {
  if (!paths.length) return "";
  const shown = paths.slice(0, 8);
  return [
    "",
    "File-tied memory: notes bound to a path are shown automatically whenever a tool call touches it. If what you store is about specific files/directories from this run, bind it with memory_add's `paths` (and `retryWhen` for pitfalls/dead ends):",
    ...shown.map((p) => `- ${p}`),
  ].join("\n");
}

const MAX_LISTED = 15;

/** The message that asks the agent for its memory update. `calls` is the code-recorded list of changes this run. */
export function checkpointText(calls: Call[]): string {
  const shown = calls.slice(-MAX_LISTED);
  return [
    "Memory checkpoint (automatic, once per run). This run changed things, but nothing was written to memory.",
    `Changes made this run (recorded by the extension${calls.length > shown.length ? `, last ${shown.length} of ${calls.length}` : ""}):`,
    ...shown.map((c) => `- ${c.name}${c.key ? ` ${c.key}` : ""}`),
    "",
    "Your work from this run is still in your context, but only your final answers survive after this checkpoint. Decide what belongs in project memory: the active task's State and Next steps (memory_task), decisions with their reason, pitfalls (symptom → cause → fix), findings, stable facts. Store only what a tool result or the user showed you: not plans, guesses or things you did not do. Never record a guess about the environment (\"X is down\", \"the user must start Y\") or an instruction for the user unless you verified it or the user said it. If a stored entry contradicts what you saw this run, correct it. Replacing a stored entry first shows you its current text; re-send to save.",
    'Then reply in one or two lines: what you stored, or "nothing to store".',
  ].join("\n");
}
