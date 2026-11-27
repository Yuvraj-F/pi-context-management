/** Markdown parsing helpers: frontmatter subset and heading extraction (spec pin 2). Pure functions. */

/**
 * Pin 2: parse a leading `---` block — single-line `key: value` subset, strip
 * surrounding quotes, ignore unknown keys. Absent block → {}.
 * Unclosed block or a non-`key: value` line → malformed (body = whole text).
 */
export function parseFrontmatter(text: string): {
  meta: Record<string, string>;
  body: string;
  malformed: boolean;
} {
  const t = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!/^---[ \t]*(\n|$)/.test(t)) return { meta: {}, body: t, malformed: false };
  const lines = t.split("\n");
  const meta: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^---[ \t]*$/.test(line)) {
      return { meta, body: lines.slice(i + 1).join("\n"), malformed: false };
    }
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const m = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (!m) return { meta: {}, body: t, malformed: true };
    let v = m[2].trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) {
      v = v.slice(1, -1);
    }
    meta[m[1]] = v;
  }
  return { meta: {}, body: t, malformed: true }; // never closed
}

/**
 * Pin 2: extract H1 (first `# ` line) and H2 titles, skipping fenced code
 * blocks. Expects a body with frontmatter already removed. Leading
 * `YYYY-MM-DD ` is stripped from H2 titles.
 */
export function extractHeadings(body: string): { h1: string | null; h2: string[] } {
  let h1: string | null = null;
  const h2: string[] = [];
  let fence: string | null = null;
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    let m = /^# +(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      if (h1 === null) h1 = m[1].trim();
      continue;
    }
    m = /^## +(.+?)\s*#*\s*$/.exec(line);
    if (m) h2.push(
        m[1].trim().replace(/^\d{4}-\d{2}-\d{2}\s+/, "").replace(/^\((.*)\)$/, "$1"),
      );
  }
  return { h1, h2 };
}
