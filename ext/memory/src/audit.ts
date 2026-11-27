/**
 * Audit log: one JSON line per tool write in `<store>/audit.jsonl` — time, tool,
 * request, outcome, files changed. Best-effort: a failed append never fails a
 * write (the write already happened). Not .md, so never indexed or linted.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { AUDIT_NAME } from "./constants.ts";

export interface AuditEntry {
  time: string; // ISO UTC
  tool: string;
  request: Record<string, unknown>;
  ok: boolean;
  outcome: string;
  changed: string[]; // store-relative paths written (empty when rejected)
}

export function appendAudit(root: string, entry: AuditEntry): void {
  try {
    appendFileSync(join(root, AUDIT_NAME), JSON.stringify(entry) + "\n");
  } catch {
    // never break a write over the log
  }
}
