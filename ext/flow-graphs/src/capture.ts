/** Capture an LLM node's natural output and trace reference from the pi session entries. Pure (entries in, data out),
 * tested with fake entries. The adapter records the session's leaf entry id when a node starts; at node_done the
 * node's entries are everything after that id. */
import { createHash } from "node:crypto";

/** The slice of a pi session entry this module reads (see pi docs: session-format.md). */
export interface EntryLike {
  id: string;
  type: string;
  message?: { role?: string; content?: unknown };
}

/** Entries recorded after `afterId` (exclusive), in order. afterId null → all entries. Unknown id → none (never guess). */
export function entriesSince(entries: EntryLike[], afterId: string | null): EntryLike[] {
  if (afterId === null) return entries;
  const i = entries.findIndex((e) => e.id === afterId);
  return i < 0 ? [] : entries.slice(i + 1);
}

/** Text of one message's content: plain string, or the concatenated text blocks (tool calls and others ignored). */
function textOf(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
    .map((b) => b.text)
    .join("\n")
    .trim();
}

/** The last assistant message that has real text — skipping tool-call-only messages, which carry no answer. */
export function lastAssistantText(entries: EntryLike[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "message" || e.message?.role !== "assistant") continue;
    const t = textOf(e.message.content);
    if (t) return t;
  }
  return null;
}

/** Final-answer text of the node's CURRENT turn: only entries after the last user-side entry (a user message or an
 * injected custom message — the node prompt, the user's reply, a memory checkpoint) count, so text from before it
 * (e.g. a checkpoint exchange after an earlier "ask") is never mistaken for this node's response. */
export function lastTurnText(entries: EntryLike[]): string | null {
  let from = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === "custom_message" || (e.type === "message" && e.message?.role === "user")) {
      from = i + 1;
      break;
    }
  }
  return lastAssistantText(entries.slice(from));
}

export interface SessionRef {
  file: string;
  /** leaf entry id when the node started (exclusive); null = from the beginning of the session */
  fromId: string | null;
  /** last entry id included */
  toId: string | null;
  entries: number;
  /** sha256 over the JSON of the included entries — a later edit or deletion of the session is detectable */
  hash: string;
}

/** Trace reference for the entries a node spanned. */
export function sessionRef(file: string, entries: EntryLike[], fromId: string | null): SessionRef {
  const span = entriesSince(entries, fromId);
  return {
    file,
    fromId,
    toId: span.length ? span[span.length - 1].id : fromId,
    entries: span.length,
    hash: createHash("sha256").update(JSON.stringify(span)).digest("hex"),
  };
}
