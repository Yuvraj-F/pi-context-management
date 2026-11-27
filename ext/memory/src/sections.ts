/** H2-section helpers over markdown text (fence-aware, like the heading extractor). Pure functions. */

export interface Section {
  title: string; // raw H2 title text, e.g. "2026-11-27 (old-store lint cleanup)"
  start: number; // 0-based index of the `## ` line
  end: number; // 0-based index one past the last line of the section
}

/** All H2 sections of `lines`, skipping fenced code blocks. */
export function findSections(lines: string[]): Section[] {
  const out: Section[] = [];
  let fence: string | null = null;
  lines.forEach((line, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence !== null) return;
    const m = /^## +(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      if (out.length) out[out.length - 1].end = i;
      out.push({ title: m[1].trim(), start: i, end: lines.length });
    } else if (/^# +\S/.test(line) && out.length) {
      out[out.length - 1].end = i;
    }
  });
  return out;
}

/** Title with a leading date stripped: "2026-11-27 (x)" → "(x)" → "x". */
export function bareTitle(title: string): string {
  return title.replace(/^\d{4}-\d{2}-\d{2}\s+/, "").replace(/^\((.*)\)$/, "$1");
}

/** Insert `body` lines at the end of a section (before trailing blank lines). */
export function appendToSection(lines: string[], s: Section, body: string[]): string[] {
  let at = s.end;
  while (at > s.start + 1 && lines[at - 1].trim() === "") at--;
  return [...lines.slice(0, at), ...body, ...lines.slice(at)];
}

/** Text with exactly one trailing newline. */
export function normalizeEnd(text: string): string {
  return text.replace(/\s+$/, "") + "\n";
}

/** First problem with free text that would break the store's structure, or null. */
export function structureProblem(text: string): string | null {
  if (text.trim() === "") return "text is empty";
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence === null && /^#{1,2}\s/.test(line)) return `text must not contain H1/H2 headings ("${line.slice(0, 40)}"); use ### or lower`;
    if (fence === null && /^---\s*$/.test(line)) return "text must not contain a `---` line (frontmatter delimiter)";
  }
  return null;
}
