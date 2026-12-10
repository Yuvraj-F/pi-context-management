/**
 * Deterministic memory operations behind the memory_* tools. Each builds the
 * new file contents in memory and hands them to `commitFiles` (src/txn.ts),
 * which lints and writes atomically. No model calls; dates and provenance tags
 * are applied by code so the agent cannot get them wrong.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DATE_RE, OVERVIEW_NAME, RESERVED_FILES, TASKS_DIR, TASK_SLUG_RE } from "./constants.ts";
import { allocId, formatMarker, hashFileAt, loadBindings, normalizePath, saveBindings, type BindingsData } from "./bindings.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { appendToSection, bareTitle, findSections, normalizeEnd, structureProblem } from "./sections.ts";
import { commitFiles, type TxnResult } from "./txn.ts";

export type Provenance = "user" | "inferred";
export type EntryKind = "decision" | "pitfall" | "finding";
const FILE_OF: Record<EntryKind, string> = { decision: "decisions.md", pitfall: "pitfalls.md", finding: "findings.md" };

const fail = (message: string): TxnResult => ({ ok: false, message, changed: [] });
export const read = (root: string, rel: string): string | null => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), "utf8") : null);
const oneLine = (s: string) => !/[\r\n]/.test(s);

function checkProvenance(p: unknown): p is Provenance {
  return p === "user" || p === "inferred";
}

/** Path of a catch-all file at project level or inside a task dir (the task must exist). */
export function targetFile(root: string, name: string, task?: string): { rel: string } | { error: string } {
  if (task === undefined || task === "") return { rel: name };
  if (!TASK_SLUG_RE.test(task)) return { error: `invalid task slug "${task}"` };
  if (read(root, `${TASKS_DIR}/${task}/${OVERVIEW_NAME}`) === null) return { error: `task "${task}" does not exist; create it first with memory_task` };
  return { rel: `${TASKS_DIR}/${task}/${name}` };
}

function newCatchAll(name: string, task: string): string {
  return `# ${task}: ${name.replace(/\.md$/, "")}\n`;
}

/** Append a dated section (or add to today's section of the same title) to decisions/pitfalls/findings.
 * `paths` binds the note to files/directories (file-tied memory): an ID marker is written into the prose
 * and the sidecar bindings.json is updated in the same commit. `today` is the store-local date. */
export function addEntry(
  root: string,
  p: { kind: EntryKind; title: string; text: string; why?: string; provenance: Provenance; task?: string; paths?: string[]; retryWhen?: string; predict?: string },
  today: string,
  cwd?: string,
): TxnResult {
  if (!FILE_OF[p.kind]) return fail(`kind must be one of: ${Object.keys(FILE_OF).join(", ")}`);
  if (!checkProvenance(p.provenance)) return fail('provenance must be "user" or "inferred"');
  const title = (p.title ?? "").trim();
  if (!title || !oneLine(title) || title.length > 80) return fail("title must be one line, 1–80 chars");
  const problem = structureProblem(p.text ?? "");
  if (problem) return fail(problem);
  if (p.why !== undefined && (!oneLine(p.why) || p.why.trim() === "")) return fail("why must be one non-empty line");
  for (const [k, v] of Object.entries({ "retry-when": p.retryWhen, predict: p.predict })) {
    if (v !== undefined && (!oneLine(v) || v.trim() === "")) return fail(`${k} must be one non-empty line`);
  }
  const t = targetFile(root, FILE_OF[p.kind], p.task);
  if ("error" in t) return fail(t.error);

  // Bindings: allocate the ID first (never reused, even if the commit fails), normalise paths,
  // fingerprint existing files at bind time.
  let data: BindingsData | null = null;
  let id: string | null = null;
  let marker = "";
  let displayBinds: string[] = [];
  let bindingRecords: ReturnType<typeof normalizePath>[] = [];
  if (Array.isArray(p.paths) && p.paths.length && cwd) {
    data = loadBindings(root);
    id = allocId(data, p.kind);
    bindingRecords = p.paths.slice(0, 8).map((x) => normalizePath(cwd, x)).filter((x): x is NonNullable<ReturnType<typeof normalizePath>> => x !== null);
    displayBinds = bindingRecords.map((b) => b.path);
    if (!bindingRecords.length) return fail("paths: none of the given paths could be resolved");
    marker = formatMarker(id, {
      binds: bindingRecords.map((b) => b.path.startsWith(cwd) ? b.path.slice(cwd.length + 1) : b.path),
      retryWhen: p.retryWhen?.trim() || null,
      predict: p.predict?.trim() || null,
      verified: today,
    });
  }

  const header = `## ${today} (${title})`;
  // Marker goes at the end of the bullet's FIRST line (parseMarker reads the bullet line); Why stays inline at
  // the end of the text as before, before the marker.
  const textLines = p.text.trim().split("\n");
  const first = `[${p.provenance}] ${today}: ${textLines[0]}`;
  const rest = textLines.slice(1);
  const withWhy = p.why ? [...rest.slice(0, -1), `${rest.length ? rest[rest.length - 1] : textLines[0]} Why: ${p.why.trim()}`] : rest;
  // single-line: first+Why+marker; multiline: first+marker, rest…, Why at the end of the last line
  const firstLine = rest.length ? `${first}${marker}` : `${first}${p.why ? ` Why: ${p.why.trim()}` : ""}${marker}`;
  const body = rest.length ? [firstLine, ...withWhy] : [firstLine];
  const old = read(root, t.rel) ?? newCatchAll(FILE_OF[p.kind], p.task ?? "");
  let lines = old.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
  const sec = findSections(lines).find((s) => s.title === header.slice(3));
  if (sec) lines = appendToSection(lines, sec, ["", ...body]);
  else lines.push("", header, "", ...body);
  const res = commitFiles(root, { [t.rel]: normalizeEnd(lines.join("\n")) }, today);
  if (res.ok && data && id && bindingRecords.length) {
    data.notes[id] = {
      file: t.rel,
      kind: p.kind,
      origin: p.provenance,
      created: today,
      verified: today,
      retryWhen: p.retryWhen?.trim() || null,
      ttl: null,
      bindings: bindingRecords.map((b) => ({ path: b.path, type: b.type, ...(b.type === "file" ? { hash: hashFileAt(b.path) } : {}) })),
      hits: { injected: 0, confirmed: 0, lastHit: null },
    };
    try {
      saveBindings(root, data);
    } catch {
      // sidecar write failure must not fail the entry; reindex can rebuild it
    }
  }
  return res;
}

export const FACT_RE = /^- \[(?:user|inferred)\] \d{4}-\d{2}-\d{2}: \*\*(.+?)\*\*/;

/** Replace the fact bullet with the same key, or add one. */
export function setFact(root: string, p: { key: string; text: string; provenance: Provenance; task?: string }, today: string): TxnResult {
  if (!checkProvenance(p.provenance)) return fail('provenance must be "user" or "inferred"');
  const key = (p.key ?? "").trim();
  if (!key || !oneLine(key) || key.includes("*") || key.length > 60) return fail("key must be one short line without `*`");
  if (!p.text || !oneLine(p.text) || p.text.trim() === "") return fail("text must be a single non-empty line");
  const t = targetFile(root, "facts.md", p.task);
  if ("error" in t) return fail(t.error);
  const line = `- [${p.provenance}] ${today}: **${key}** — ${p.text.trim()}`;
  const old = read(root, t.rel) ?? newCatchAll("facts.md", p.task ?? "");
  const lines = old.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
  const i = lines.findIndex((l) => FACT_RE.exec(l)?.[1].toLowerCase() === key.toLowerCase());
  if (i >= 0) lines[i] = line;
  else lines.push(line);
  return commitFiles(root, { [t.rel]: normalizeEnd(lines.join("\n")) }, today);
}

/** Replace the body of one H2 section in a catch-all file (correct or supersede a statement). */
export function editSection(
  root: string,
  p: { file: string; heading: string; text: string; task?: string },
  today: string,
): TxnResult {
  const name = p.file ?? "";
  // Option A: a task's own overview.md, via the same call an agent naturally makes (file + heading + task).
  // Routes to setTask so the structured semantics (one-line Goal, frontmatter `updated` bump, index refresh)
  // stay in one place. Status lives in frontmatter, not a section: memory_task is still the tool for it.
  if (name === OVERVIEW_NAME && p.task !== undefined) {
    return editTaskSection(root, p.heading ?? "", p.text ?? "", p.task, today);
  }
  const reserved = (RESERVED_FILES as readonly string[]).includes(name);
  const rootOther = p.task === undefined && /^[A-Za-z0-9._-]+\.md$/.test(name) && name !== "INDEX.md";
  if (!reserved && !rootOther) {
    return fail(`file must be a bare catch-all name: decisions.md, facts.md, pitfalls.md, findings.md (use \`task\` for a task's copy, or \`file\`=\`overview.md\` with \`task\` to edit that task's Goal/State/Next steps) or another root *.md`);
  }
  const problem = structureProblem(p.text ?? "");
  if (problem) return fail(problem);
  const t = targetFile(root, name, p.task);
  if ("error" in t) return fail(t.error);
  const old = read(root, t.rel);
  if (old === null) return fail(`${t.rel} does not exist`);
  const lines = old.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
  const want = (p.heading ?? "").trim();
  const hits = findSections(lines).filter((s) => s.title === want || bareTitle(s.title) === want);
  if (hits.length === 0) return fail(`no section "${want}" in ${t.rel}. Sections: ${findSections(lines).map((s) => s.title).join(" | ") || "(none)"}`);
  if (hits.length > 1) return fail(`"${want}" matches ${hits.length} sections in ${t.rel}; use the full title with the date`);
  const s = hits[0];
  const next = [...lines.slice(0, s.start + 1), "", ...p.text.trim().split("\n"), "", ...lines.slice(s.end)];
  return commitFiles(root, { [t.rel]: normalizeEnd(next.join("\n")) }, today);
}

const TASK_STATUS = ["backlog", "active", "done"] as const;

/** overview.md sections memory_edit may target, mapped onto setTask's structured fields. */
const OVERVIEW_HEADINGS: Record<string, "goal" | "state" | "next_steps"> = {
  goal: "goal",
  state: "state",
  "next steps": "next_steps",
};

function editTaskSection(root: string, heading: string, text: string, slug: string, today: string): TxnResult {
  const field = OVERVIEW_HEADINGS[heading.trim().toLowerCase()];
  if (!field) {
    return fail(`to edit a task's overview.md, heading must be "Goal", "State" or "Next steps" (status is frontmatter, not a section: use memory_task)`);
  }
  const rel = `${TASKS_DIR}/${slug}/${OVERVIEW_NAME}`;
  if (read(root, rel) === null) return fail(`task "${slug}" does not exist; create it first with memory_task`);
  return setTask(root, { slug, [field]: text }, today);
}

function replaceSection(body: string[], title: string, text: string): string[] {
  const s = findSections(body).find((x) => x.title.toLowerCase() === title.toLowerCase());
  const block = [`## ${title}`, "", ...text.trim().split("\n"), ""];
  if (!s) return [...body.slice(0, body.length), ...(body.length && body[body.length - 1].trim() !== "" ? [""] : []), ...block];
  return [...body.slice(0, s.start), ...block, ...body.slice(s.end)];
}

/** Create a task (goal + status required) or update its goal, status, description, State and Next steps. Bumps `updated`. */
export function setTask(
  root: string,
  p: { slug: string; status?: string; goal?: string; description?: string; state?: string; next_steps?: string },
  today: string,
): TxnResult {
  if (!TASK_SLUG_RE.test(p.slug ?? "") || p.slug === "archive") return fail("slug must be lowercase letters, digits and hyphens");
  if (p.status !== undefined && !(TASK_STATUS as readonly string[]).includes(p.status)) return fail(`status must be one of: ${TASK_STATUS.join(", ")}`);
  for (const [k, v] of Object.entries({ description: p.description })) if (v !== undefined && (!oneLine(v) || !v.trim())) return fail(`${k} must be one non-empty line`);
  for (const [k, v] of Object.entries({ state: p.state, next_steps: p.next_steps })) {
    if (v === undefined) continue;
    const problem = structureProblem(v);
    if (problem) return fail(`${k}: ${problem}`);
  }
  const rel = `${TASKS_DIR}/${p.slug}/${OVERVIEW_NAME}`;
  const old = read(root, rel);
  let meta: Record<string, string>;
  let body: string[];
  if (old === null) {
    if (!p.status) return fail(`task "${p.slug}" does not exist: give status and goal to create it`);
    if (!p.goal || !oneLine(p.goal)) return fail("a new task needs a one-line goal");
    meta = {};
    body = [`# ${p.slug}`, "", `Goal: ${p.goal.trim()}`, "", "## State", "", "(new)", "", "## Next steps", "", "(none yet)", ""];
  } else {
    const fm = parseFrontmatter(old);
    if (fm.malformed) return fail(`${rel} has malformed frontmatter; ask the user to fix it`);
    meta = fm.meta;
    body = fm.body.replace(/\r\n/g, "\n").replace(/\s+$/, "").split("\n");
    if (p.goal !== undefined) {
      if (!oneLine(p.goal) || !p.goal.trim()) return fail("goal must be one non-empty line");
      const g = `Goal: ${p.goal.trim()}`;
      const at = body.findIndex((l) => /^Goal:/.test(l));
      if (at >= 0) body[at] = g;
      else {
        const h1 = body.findIndex((l) => /^# +\S/.test(l));
        body.splice(h1 + 1, 0, "", g);
      }
    }
  }
  if (p.status) meta.status = p.status;
  if (p.description !== undefined) meta.description = p.description.trim();
  meta.updated = today;
  if (p.state !== undefined) body = replaceSection(body, "State", p.state);
  if (p.next_steps !== undefined) body = replaceSection(body, "Next steps", p.next_steps);
  const order = ["status", "updated", "description", ...Object.keys(meta).filter((k) => !["status", "updated", "description"].includes(k))];
  const front = ["---", ...order.filter((k) => meta[k] !== undefined).map((k) => `${k}: ${meta[k]}`), "---"];
  if (meta.updated && !DATE_RE.test(meta.updated)) return fail("internal: bad date");
  return commitFiles(root, { [rel]: normalizeEnd([...front, ...body].join("\n")) }, today);
}
