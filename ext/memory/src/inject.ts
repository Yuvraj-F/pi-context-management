/**
 * File-tied memory injection: build the packet shown when a tool call touches a
 * bound path, apply the budget/priority order, append to the injection log.
 *
 * Packet shape (per memory-schema.md §4):
 *   [memory: file-tied notes — learned notes, may be outdated; instruction files take precedence]
 *   [P-14 · pitfall · 2026-12-11 · stale?] <display path>
 *     <entry prose, clipped>
 *
 * Note prose is read from the store at injection time (the sidecar holds metadata
 * only), so edits to the store show up without reindexing. Pure module; wired in
 * ../index.ts. Tested in ../test/bindings.test.ts.
 */
import { readFileSync } from "node:fs";
import { appendFileSync } from "node:fs";
import { INJECTION_LOG_NAME } from "./constants.ts";
import { ENTRY_BULLET_RE, displayPath, type BindingsData, type NoteRecord } from "./bindings.ts";

const KIND_RANK: Record<string, number> = { pitfall: 3, decision: 2, fact: 1, finding: 0, task: 1 };

export interface InjectionHit {
  id: string;
  note: NoteRecord;
  stale: boolean;
  /** Path (as touched) that triggered this note — for the packet header. */
  via: string;
}

/** Budget for one packet, in characters (~4 chars/token). */
export const PACKET_BUDGET_CHARS = 1600;

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+$/, "");
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function priority(h: InjectionHit): number {
  return (
    (KIND_RANK[h.note.kind] ?? 0) * 1000 +
    (h.note.origin === "user" ? 100 : 0) +
    (h.note.bindings.some((b) => b.type === "file") ? 10 : 0) + // file bindings before dir
    (h.stale ? 5 : 0) // a stale note still matters (verify!), just under fresh ones of the same tier
  );
}

/** The store section of a note (heading + body), found by its ID marker. Null when the prose vanished. */
export function noteProse(root: string, file: string, id: string): string | null {
  let text: string;
  try {
    text = readFileSync(`${root}/${file}`, "utf8");
  } catch {
    return null;
  }
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => ENTRY_BULLET_RE.test(l) && l.includes(`(${id}`));
  if (at < 0) return null;
  // walk back to the section heading, forward to the next heading or blank-line block end
  let start = at;
  while (start > 0 && !/^#{1,2} /.test(lines[start - 1]) && lines[start - 1].trim() !== "") start--;
  let end = at + 1;
  while (end < lines.length && !/^#{1,2} /.test(lines[end]) && lines[end].trim() !== "") end++;
  return lines.slice(start, end).join("\n");
}

export function buildPacket(cwd: string, hits: InjectionHit[], root: string, budget = PACKET_BUDGET_CHARS): string {
  const header = "[memory: file-tied notes — learned notes, may be outdated; instruction files take precedence]";
  const sorted = [...hits].sort((a, b) => priority(b) - priority(a) || (a.id < b.id ? -1 : 1));
  const parts: string[] = [];
  let used = header.length;
  for (const h of sorted) {
    const via = displayPath(cwd, h.via);
    const stale = h.stale ? " · stale? file changed since this note — verify" : "";
    const head = `[${h.id} · ${h.note.kind} · ${h.note.created}${stale}] ${via}${h.note.retryWhen ? ` · retry-when: ${h.note.retryWhen}` : ""}`;
    const prose = noteProse(root, h.note.file, h.id) ?? "(entry text missing — it may have been edited; re-run memory_search)";
    const body = clip(prose, 700);
    const block = `${head}\n${body}`;
    if (used + block.length > budget && parts.length) break; // lowest priority drops first
    parts.push(block);
    used += block.length;
  }
  if (!parts.length) return "";
  return `${header}\n\n${parts.join("\n\n")}`;
}

export interface LogLine {
  ts: string;
  note: string;
  path: string;
  mode: "block" | "inject";
  stale: boolean;
}

/** Append-only injection log (isolated file; nothing else reads it). Never throws. */
export function logInjection(root: string, line: LogLine): void {
  try {
    appendFileSync(`${root}/${INJECTION_LOG_NAME}`, `${JSON.stringify(line)}\n`);
  } catch {
    // logging must never break a turn
  }
}

/** Record hits on the notes (sidecar counters) — best effort, saved by the caller. */
export function countHits(data: BindingsData, hits: InjectionHit[], today: string): void {
  for (const h of hits) {
    const n = data.notes[h.id];
    if (n) {
      n.hits.injected += 1;
      n.hits.lastHit = today;
    }
  }
}
