/**
 * Tool definitions for pi (memory_add, memory_fact, memory_task, memory_edit,
 * memory_search). Plain JSON-schema parameters (pi validates them with ajv), so
 * no schema library is imported and this module stays testable with bare node.
 * Every write is audited; every result is plain text for the model.
 */
import { appendAudit } from "./audit.ts";
import { gateCheck, gateWritten } from "./gate.ts";
import { addEntry, editSection, setFact, setTask } from "./ops.ts";
import { searchMemory } from "./search.ts";
import { localDate, storeRootOf } from "./store.ts";
import type { TxnResult } from "./txn.ts";

export const TOOL_NAMES = ["memory_search", "memory_add", "memory_fact", "memory_task", "memory_edit"] as const;

const str = (description: string) => ({ type: "string", description });
const PROV = { type: "string", enum: ["user", "inferred"], description: '"user" if the user said it, else "inferred".' };
const TASK = str("Optional task slug: target tasks/<slug>/<file> instead of the root-level file (for overview.md, edit that task's own Goal/State/Next steps).");

type Ctx = { cwd: string };
/** One object instead of positional args: adding a field can't be silently dropped by a run() closure
 * (the dropped-trailing-arg bug class — see pitfalls: tools.ts cwd drop, found by live RPC e2e). */
export interface MemoryToolCtx {
  root: string;
  cwd: string;
  today: string;
}
interface Def {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  run: (ctx: MemoryToolCtx, params: any) => TxnResult | string;
}

const DEFS: Def[] = [
  {
    name: "memory_search",
    label: "Memory Search",
    description: "Search project memory by keywords. Returns the best-matching sections verbatim with path:lines, or NOTHING FOUND. Use before reading files when you do not know where something is.",
    parameters: { type: "object", properties: { query: str("Keywords, e.g. 'llama slot context cache'."), limit: { type: "integer", description: "Max sections to return (default 5)." } }, required: ["query"] },
    run: (ctx, p) => searchMemory(ctx.root, p.query ?? "", Math.min(Math.max(Number(p.limit) || 5, 1), 10)),
  },
  {
    name: "memory_add",
    label: "Memory Add",
    description: "Record a durable decision, pitfall or finding as a new dated entry. Code adds the date and [user]/[inferred] tag. A rejected call changes nothing.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["decision", "pitfall", "finding"] },
        title: str("Short specific title (≤80 chars); becomes the entry's heading in the index."),
        text: str("The entry: decision + outcome; pitfall as symptom → cause → fix; finding as the result. No headings."),
        why: str("Optional one-line reason (for decisions: why this was chosen)."),
        provenance: PROV,
        paths: { type: "array", items: { type: "string" }, description: "Optional file/directory paths this note is about (file-tied memory): the note is then shown automatically whenever a tool call touches them. Use the paths this run actually touched." },
        retryWhen: str("Optional, pitfalls only: under what condition retrying the failed approach is worthwhile (one line)."),
        predict: str("Optional one-line predicted outcome, e.g. 'this should stop X happening again'. Confirmed later against reality."),
        task: TASK,
      },
      required: ["kind", "title", "text", "provenance"],
    },
    run: (ctx, p) => addEntry(ctx.root, p, ctx.today, ctx.cwd),
  },
  {
    name: "memory_fact",
    label: "Memory Fact",
    description: "Set a current truth. Replaces the existing fact with the same key, or adds it. One line of text. Replacing shows you the stored text first and saves nothing; re-send to save.",
    parameters: { type: "object", properties: { key: str("Short stable name of the fact, e.g. 'llama server flags'."), text: str("The fact, one line."), provenance: PROV, task: TASK }, required: ["key", "text", "provenance"] },
    run: (ctx, p) => setFact(ctx.root, p, ctx.today),
  },
  {
    name: "memory_task",
    label: "Memory Task",
    description: "Create a task (status + goal) or update an existing one: status (backlog|active|done), one-line description (required for backlog and done: what/why or the outcome), State and Next steps text. Bumps the updated date. Updating an existing task shows you its stored text first and saves nothing; re-send to save.",
    parameters: {
      type: "object",
      properties: {
        slug: str("Lowercase-hyphenated task name."),
        status: { type: "string", enum: ["backlog", "active", "done"] },
        goal: str("One-line goal (required when creating; may be updated later). The index shows it for active tasks."),
        description: str("One line: backlog = what and why; done = the outcome."),
        state: str("Replaces the State section (current status of the work)."),
        next_steps: str("Replaces the Next steps section."),
      },
      required: ["slug"],
    },
    run: (ctx, p) => setTask(ctx.root, p, ctx.today),
  },
  {
    name: "memory_edit",
    label: "Memory Edit",
    description: "Correct or supersede one existing section: replaces the body of the H2 section with the given heading in a catch-all file. To supersede, say so in the new text (e.g. 'superseded 2026-11-27: …'). Use memory_search or read the file first to get the exact heading. With file=\"overview.md\" and task=<slug> it edits that task's Goal, State or Next steps section (status changes: memory_task). The first call shows you the stored section and saves nothing; re-send to save.",
    parameters: {
      type: "object",
      properties: { file: str("decisions.md, facts.md, pitfalls.md, findings.md (or another root *.md); or overview.md together with task to edit that task's own file."), heading: str("The section's title, with or without its leading date; for overview.md: Goal, State or Next steps."), text: str("New body for the section. No headings."), task: TASK },
      required: ["file", "heading", "text"],
    },
    run: (ctx, p) => editSection(ctx.root, p, ctx.today),
  },
];

/** Build pi tool definitions bound to the project in `ctx.cwd`. */
export function createTools() {
  return DEFS.map((d) => ({
    name: d.name,
    label: d.label,
    description: d.description,
    parameters: d.parameters,
    executionMode: "sequential",
    async execute(_id: string, params: any, _signal: unknown, _onUpdate: unknown, ctx: Ctx) {
      const mctx = { root: storeRootOf(ctx.cwd), cwd: ctx?.cwd ?? process.cwd(), today: localDate() };
      let res: TxnResult | string;
      try {
        const held = gateCheck(d.name, mctx.root, params);
        if (held) return { content: [{ type: "text" as const, text: `NOT saved: ${held}` }], details: {}, isError: true };
        res = d.run(mctx, params ?? {});
        if (typeof res !== "string" && res.ok) gateWritten(d.name, mctx.root, params);
      } catch (e) {
        res = { ok: false, message: `error: ${(e as Error).message}`, changed: [] };
      }
      if (typeof res === "string") return { content: [{ type: "text" as const, text: res }], details: {} };
      appendAudit(mctx.root, { time: new Date().toISOString(), tool: d.name, request: params ?? {}, ok: res.ok, outcome: res.message, changed: res.changed });
      const text = res.ok ? `saved (${res.changed.join(", ")})` : `NOT saved: ${res.message}`;
      return { content: [{ type: "text" as const, text }], details: { changed: res.changed }, isError: !res.ok };
    },
  }));
}
