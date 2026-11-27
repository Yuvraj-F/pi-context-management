/** Shared types for the store model, lint results and snapshots. */

/** project = root *.md catch-all; task-overview = tasks/<slug>/overview.md; task-file = tasks/<slug>/{decisions,...}.md */
export type StoreKind = "project" | "task-overview" | "task-file";

export interface StoreEntry {
  /** Path relative to the store root, e.g. "facts.md", "tasks/memory-mvp/overview.md". */
  path: string;
  kind: StoreKind;
  h1: string | null; // H1 is the title and the index name
  h2: string[]; // heading titles, leading "YYYY-MM-DD " stripped
  meta: Record<string, string>; // frontmatter (leading `---` block subset)
  malformed: boolean; // frontmatter present but unparsable → fallback entry
  /** task-overview only: the `Goal:` line of the body (single home of the goal; the index shows it for active tasks) */
  goal?: string;
}

/** One archived task (tasks/archive/<slug>/), described by its overview.md frontmatter. */
export interface ArchiveEntry {
  slug: string;
  meta: Record<string, string>;
  malformed: boolean; // overview missing/unreadable or malformed frontmatter
}

export interface LintFailure {
  code: string; // stable signature fragment
  path: string; // store-relative path; "" for store-level failures
  message: string; // violated rule + exact fix (+ today's date where relevant)
}

export interface SnapshotFile {
  mtime: number;
  size: number;
  hash: string; // content hash: a changed mtime alone (git checkout, touch) is not a change
}
export type Snapshot = Map<string, SnapshotFile>; // store-relative path → stats
