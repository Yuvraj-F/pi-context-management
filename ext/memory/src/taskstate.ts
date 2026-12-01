/**
 * "Where are we" block for the system prompt: State and Next steps of the most recently updated active tasks, read
 * from the memory store on every run. With a short conversation context this is what a new run builds on, so it comes
 * from the store (what was recorded), not from earlier chat messages. Pure given the store; no pi imports.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "./frontmatter.ts";
import { findSections } from "./sections.ts";
import type { StoreEntry } from "./types.ts";

const MAX_TASKS = 2;
const MAX_SECTION_CHARS = 1500;

function section(body: string, title: string): string | null {
  const ls = body.replace(/\r\n/g, "\n").split("\n");
  const s = findSections(ls).find((x) => x.title.toLowerCase() === title.toLowerCase());
  if (!s) return null;
  const text = ls.slice(s.start + 1, s.end).join("\n").trim();
  if (!text) return null;
  return text.length > MAX_SECTION_CHARS ? `${text.slice(0, MAX_SECTION_CHARS)}\n… (cut; read the task file for the rest)` : text;
}

/** The block, or "" when no task is active. */
export function activeTaskBlock(root: string, entries: StoreEntry[]): string {
  const active = entries
    .filter((e) => e.kind === "task-overview" && !e.malformed && e.meta.status === "active")
    .sort((a, b) => (b.meta.updated ?? "").localeCompare(a.meta.updated ?? ""))
    .slice(0, MAX_TASKS);
  const out: string[] = [];
  for (const e of active) {
    let body: string;
    try {
      body = parseFrontmatter(readFileSync(join(root, e.path), "utf8")).body;
    } catch {
      continue;
    }
    const slug = e.path.split("/")[1] ?? e.path;
    const parts = [`### ${slug} (updated ${e.meta.updated ?? "?"})`];
    if (e.goal) parts.push(`Goal: ${e.goal}`);
    const state = section(body, "State");
    const next = section(body, "Next steps");
    if (state) parts.push("State:", state);
    if (next) parts.push("Next steps:", next);
    out.push(parts.join("\n"));
  }
  if (!out.length) return "";
  return ["## Active task state (as recorded in memory)", "This is the recorded state. Earlier conversation is shortened or gone, so build on this and on the files, not on what you remember saying. If it looks wrong or stale, check the repo and fix memory.", "", ...out].join("\n");
}
