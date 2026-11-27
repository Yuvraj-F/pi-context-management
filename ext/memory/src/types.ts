/** Shared types for the store model, lint results and snapshots. */

export type StoreKind = "catchall" | "finding" | "task";

export interface StoreEntry {
  /** Path relative to the store root, e.g. "facts.md", "tasks/memory-mvp.md". */
  path: string;
  kind: StoreKind;
  h1: string | null; // H1 is the title and the index name
  h2: string[]; // heading titles, leading "YYYY-MM-DD " stripped
  meta: Record<string, string>; // frontmatter (leading `---` block subset)
  malformed: boolean; // frontmatter present but unparsable → fallback entry
}

export interface LintFailure {
  code: string; // stable signature fragment (sorted codes+paths cap the sends)
  path: string; // store-relative path; "" for store-level failures
  message: string; // violated rule + exact fix (+ today's date where relevant)
}

export interface SnapshotFile {
  mtime: number;
  size: number;
  hash: string; // content hash: a changed mtime alone (git checkout, touch) is not a change
}
export type Snapshot = Map<string, SnapshotFile>; // store-relative path → stats
