/** Small text helpers shared by memory/think prompts and packets. */

/** One line, whitespace-collapsed, hard-clipped with an ellipsis. */
export function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** Trailing-trim + hard clip (keeps line structure; used for packet bodies). */
export function clipTail(s: string, n: number): string {
  const t = s.replace(/\s+$/, "");
  return t.length > n ? `${t.slice(0, n)}…` : t;
}
