/**
 * plan.md: structured work items. Pure functions (parse, render, validate, operations); file I/O is in planfile.ts.
 *
 *   # Plan: <title>
 *
 *   <intro, optional>
 *
 *   ## WI-1 <item title>
 *   status: todo            todo | active | done | blocked
 *   deps: WI-0, WI-2        or "-"
 *   spec: spec.md#heading   or "-"
 *   verify: <shell command> or "review" or "-"
 *
 *   <body: what to do, acceptance criteria>
 *
 * List order = build order. At most one item is `active` at a time ("one thing at a time").
 */
import { checkGraph } from "./graph.ts";

export const STATUSES = ["todo", "active", "done", "blocked"] as const;
export type Status = (typeof STATUSES)[number];

export interface Item {
  id: string;
  title: string;
  status: Status;
  deps: string[];
  spec: string | null;
  /** how the item is verified: a shell command (code runs it; exit code decides), "review" (the user judges the diff), or null (not set yet) */
  verify: string | null;
  body: string;
}
export interface Plan {
  title: string;
  intro: string;
  items: Item[];
}

const ID_RE = /^WI-\d+$/;
const HEADER_RE = /^(status|deps|spec|verify):\s*(.*)$/;

/** Legal status moves. `done` is final: a finished item is never reopened, add a new one. */
const MOVES: Record<Status, Status[]> = { todo: ["active", "blocked"], active: ["done", "blocked", "todo"], blocked: ["active", "todo"], done: [] };

export function newPlan(title: string): Plan {
  return { title, intro: "", items: [] };
}

export function parsePlan(text: string): { plan: Plan; errors: string[] } {
  const errors: string[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const plan = newPlan("");
  let i = 0;
  const h1 = lines.findIndex((l) => /^# +\S/.test(l));
  if (h1 >= 0) {
    plan.title = lines[h1].replace(/^# +(Plan:\s*)?/i, "").trim();
    i = h1 + 1;
  } else errors.push("missing H1 title (`# Plan: <title>`)");
  const intro: string[] = [];
  while (i < lines.length && !/^## /.test(lines[i])) intro.push(lines[i++]);
  plan.intro = intro.join("\n").trim();
  while (i < lines.length) {
    const m = /^## +(\S+)\s+(.+?)\s*$/.exec(lines[i]);
    if (!m || !ID_RE.test(m[1])) {
      errors.push(`bad item heading "${lines[i].slice(0, 50)}" (expected \`## WI-<n> <title>\`)`);
      i++;
      while (i < lines.length && !/^## /.test(lines[i])) i++;
      continue;
    }
    const item: Item = { id: m[1], title: m[2], status: "todo", deps: [], spec: null, verify: null, body: "" };
    i++;
    const seen = new Set<string>();
    while (i < lines.length) {
      const h = HEADER_RE.exec(lines[i]);
      if (!h || seen.has(h[1])) break;
      seen.add(h[1]);
      const v = h[2].trim();
      if (h[1] === "status") {
        if ((STATUSES as readonly string[]).includes(v)) item.status = v as Status;
        else errors.push(`${item.id}: invalid status "${v}" (use ${STATUSES.join("|")})`);
      } else if (h[1] === "deps") item.deps = v === "-" || v === "" ? [] : v.split(/[,\s]+/).filter(Boolean);
      else if (h[1] === "verify") item.verify = v === "-" || v === "" ? null : v;
      else item.spec = v === "-" || v === "" ? null : v;
      i++;
    }
    const body: string[] = [];
    while (i < lines.length && !/^## /.test(lines[i])) body.push(lines[i++]);
    item.body = body.join("\n").trim();
    plan.items.push(item);
  }
  return { plan, errors };
}

export function renderPlan(plan: Plan): string {
  const out = [`# Plan: ${plan.title}`, ""];
  if (plan.intro) out.push(plan.intro, "");
  for (const it of plan.items) {
    out.push(`## ${it.id} ${it.title}`, `status: ${it.status}`, `deps: ${it.deps.length ? it.deps.join(", ") : "-"}`, `spec: ${it.spec ?? "-"}`, `verify: ${it.verify ?? "-"}`, "");
    if (it.body) out.push(it.body, "");
  }
  return out.join("\n").replace(/\n+$/, "\n");
}

export const REVIEW = "review";
export const isReview = (v: string | null) => v !== null && v.trim().toLowerCase() === REVIEW;

const NOOP_WORDS = new Set(["ls", "true", ":", "echo", "pwd", "cat", "printf", "cd", "date", "sleep", "whoami", "clear", "exit"]);

/**
 * Problems with a verify value. A check must be able to fail: empty and no-op commands (ls, true, echo, exit 0, ...)
 * and failure-masking tails (`|| true`) are rejected. Cannot prove a command is meaningful; the user sees every
 * check at plan approval, and a baseline run (before the item starts) shows whether it can fail.
 */
export function verifyProblems(v: string | null): string[] {
  if (v === null) return [];
  const cmd = v.trim();
  if (!cmd) return ["verify is empty"];
  if (/[\r\n]/.test(v)) return ["verify must be one line (chain commands with &&)"];
  if (cmd.length > 300) return ["verify is longer than 300 chars: put the check in a script and call it"];
  if (isReview(cmd)) return [];
  if (/(\|\||;)\s*(true|:|exit\s+0|echo\b[^&|]*)\s*$/.test(cmd) || /\|\|\s*(true|:|exit\s+0)\b/.test(cmd)) return ["verify masks failure (`|| true`, `; exit 0`, ...): the command must be able to fail"];
  const segs = cmd.split(/&&/).map((x) => x.trim()).filter(Boolean);
  const noop = (seg: string) => {
    const w = seg.split(/\s+/);
    if (w[0] === "exit") return w[1] === undefined || w[1] === "0";
    return NOOP_WORDS.has(w[0]);
  };
  if (segs.every(noop)) return [`verify "${cmd.slice(0, 40)}" does not check anything (ls/echo/true/exit 0 always pass): use a test or a command that can fail, or "review" if only the user can judge it`];
  return [];
}

/** GitHub-style heading anchor: lowercase, punctuation dropped, spaces to hyphens. */
export function anchorOf(heading: string): string {
  return heading.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
}

/** Problems that make the plan invalid. `specText` = contents of spec.md (null when it does not exist). */
export function validatePlan(plan: Plan, specText: string | null): string[] {
  const problems: string[] = [];
  if (!plan.title) problems.push("plan has no title");
  for (const it of plan.items) {
    if (!ID_RE.test(it.id)) problems.push(`bad id ${it.id}`);
    if (!it.title.trim()) problems.push(`${it.id} has no title`);
  }
  for (const it of plan.items) problems.push(...verifyProblems(it.verify).map((p) => `${it.id}: ${p}`));
  problems.push(...checkGraph(plan.items));
  const active = plan.items.filter((i) => i.status === "active");
  if (active.length > 1) problems.push(`more than one active item (${active.map((a) => a.id).join(", ")}): finish or block one first`);
  const anchors = specText === null ? null : new Set([...specText.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)].map((m) => anchorOf(m[1])));
  for (const it of plan.items) {
    if (it.spec === null) continue;
    const m = /^spec\.md(?:#(.+))?$/.exec(it.spec);
    if (!m) problems.push(`${it.id}: spec reference must be "spec.md" or "spec.md#heading-anchor", got "${it.spec}"`);
    else if (anchors === null) problems.push(`${it.id}: references spec.md, which does not exist yet`);
    else if (m[1] && !anchors.has(m[1])) problems.push(`${it.id}: spec.md has no heading "${m[1]}" (anchors: ${[...anchors].slice(0, 8).join(", ") || "none"})`);
  }
  for (const it of plan.items) {
    if (it.status === "active" || it.status === "done") {
      const open = it.deps.filter((d) => plan.items.find((x) => x.id === d)?.status !== "done");
      if (open.length) problems.push(`${it.id} is ${it.status} but depends on unfinished ${open.join(", ")}`);
    }
  }
  return problems;
}

// ---- operations (return the new plan, or an error; never mutate the input) ----

export type Result = { plan: Plan } | { error: string };
const clone = (p: Plan): Plan => ({ ...p, items: p.items.map((i) => ({ ...i, deps: [...i.deps] })) });
const oneLine = (s: string) => !/[\r\n]/.test(s) && s.trim() !== "";

export function addItem(plan: Plan, a: { title: string; deps?: string[]; spec?: string; verify?: string; body?: string }): Result {
  if (!oneLine(a.title ?? "") || a.title.length > 100) return { error: "title must be one line, 1–100 chars" };
  const next = Math.max(0, ...plan.items.map((i) => Number(i.id.slice(3)))) + 1;
  const p = clone(plan);
  p.items.push({ id: `WI-${next}`, title: a.title.trim(), status: "todo", deps: [...(a.deps ?? [])], spec: a.spec?.trim() || null, verify: a.verify === undefined || a.verify.trim() === "" || a.verify.trim() === "-" ? null : a.verify.trim(), body: (a.body ?? "").trim() });
  return { plan: p };
}

export function updateItem(plan: Plan, id: string, f: { title?: string; deps?: string[]; spec?: string | null; verify?: string | null; body?: string; status?: string }): Result {
  const p = clone(plan);
  const it = p.items.find((i) => i.id === id);
  if (!it) return { error: `no item ${id} (items: ${plan.items.map((i) => i.id).join(", ") || "none"})` };
  if (f.title !== undefined) {
    if (!oneLine(f.title) || f.title.length > 100) return { error: "title must be one line, 1–100 chars" };
    it.title = f.title.trim();
  }
  if (f.deps !== undefined) it.deps = [...f.deps];
  if (f.spec !== undefined) it.spec = f.spec === null || f.spec.trim() === "" || f.spec === "-" ? null : f.spec.trim();
  if (f.verify !== undefined) it.verify = f.verify === null || f.verify.trim() === "" || f.verify.trim() === "-" ? null : f.verify.trim();
  if (f.body !== undefined) it.body = f.body.trim();
  if (f.status !== undefined && f.status !== it.status) {
    if (!(STATUSES as readonly string[]).includes(f.status)) return { error: `status must be one of ${STATUSES.join(", ")}` };
    if (!MOVES[it.status].includes(f.status as Status)) {
      return { error: it.status === "done" ? `${id} is done and final; add a new item instead` : `${id}: cannot go ${it.status} → ${f.status} (allowed: ${MOVES[it.status].join(", ")})` };
    }
    it.status = f.status as Status;
  }
  return { plan: p };
}

export function removeItem(plan: Plan, id: string): Result {
  const it = plan.items.find((i) => i.id === id);
  if (!it) return { error: `no item ${id}` };
  if (it.status === "done") return { error: `${id} is done and cannot be removed` };
  const users = plan.items.filter((i) => i.deps.includes(id)).map((i) => i.id);
  if (users.length) return { error: `${id} is a dependency of ${users.join(", ")}: re-point those first` };
  const p = clone(plan);
  p.items = p.items.filter((i) => i.id !== id);
  return { plan: p };
}

/** Compact view for the prompt: one line per item. */
export function summarizePlan(plan: Plan): string {
  if (!plan.items.length) return "(no work items yet)";
  return plan.items.map((i) => `- ${i.id} [${i.status}] ${i.title}${i.deps.length ? ` (after ${i.deps.join(", ")})` : ""}${i.spec ? ` → ${i.spec}` : ""} · verify: ${i.verify === null ? "NOT SET" : i.verify.length > 70 ? `${i.verify.slice(0, 67)}…` : i.verify}`).join("\n");
}
