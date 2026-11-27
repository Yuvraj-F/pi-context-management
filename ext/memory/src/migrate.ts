/**
 * `/memory migrate`: convert a pre-v2 store (findings/*.md, tasks/<slug>.md,
 * tasks/archive/<slug>.md) to the current layout (findings.md, tasks/<slug>/overview.md).
 * Non-destructive: the whole store is copied to `.pi/memory.bak-<date>` first.
 * `dry` only reports what would happen.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ARCHIVE_DIR, INDEX_NAME, OVERVIEW_NAME, TASKS_DIR, TASK_SLUG_RE } from "./constants.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { generateIndex, writeIndexIfChanged } from "./indexgen.ts";
import { TEMPLATES } from "./init.ts";
import { lintStore } from "./lint.ts";
import { cmp, isLegacyLayout, localDate, scanArchive, scanStore, storeRootOf } from "./store.ts";

/** Demote every heading one level (fence-aware, max H6) so a finding's body nests under its new H2. */
export function demoteHeadings(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (f) {
        if (fence === null) fence = f[1][0];
        else if (f[1][0] === fence) fence = null;
        return line;
      }
      if (fence !== null) return line;
      const m = /^(#{1,5})(\s.*)$/.exec(line);
      return m ? `#${m[1]}${m[2]}` : line;
    })
    .join("\n");
}

function mdFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.endsWith(".md") && d.name !== INDEX_NAME).map((d) => d.name).sort(cmp);
  } catch {
    return [];
  }
}

export function migrateStore(cwd: string, dry: boolean): { ok: boolean; report: string } {
  const root = storeRootOf(cwd);
  if (!existsSync(root)) return { ok: false, report: "memory: no store to migrate." };
  if (!isLegacyLayout(root)) return { ok: true, report: "memory: store already uses the current layout." };
  const log: string[] = [];
  const act = (s: string) => log.push(`${dry ? "would " : ""}${s}`);

  if (!dry) {
    let bak = join(cwd, ".pi", `memory.bak-${localDate()}`);
    for (let i = 2; existsSync(bak); i++) bak = join(cwd, ".pi", `memory.bak-${localDate()}-${i}`);
    cpSync(root, bak, { recursive: true });
    log.push(`backup: ${bak}`);
  }

  // 1. findings/*.md (+ findings/archive/*.md) → findings.md sections
  const finds = [...mdFiles(join(root, "findings")).map((n) => join("findings", n)), ...mdFiles(join(root, "findings", ARCHIVE_DIR)).map((n) => join("findings", ARCHIVE_DIR, n))];
  if (existsSync(join(root, "findings"))) {
    let out = existsSync(join(root, "findings.md")) ? readFileSync(join(root, "findings.md"), "utf8").replace(/\s+$/, "") + "\n" : TEMPLATES["findings.md"];
    for (const rel of finds.sort((a, b) => cmp(a.replace(/^findings\/(archive\/)?/, ""), b.replace(/^findings\/(archive\/)?/, "")))) {
      const base = rel.replace(/^.*\//, "").replace(/\.md$/, "");
      const dm = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(base);
      const fm = parseFrontmatter(readFileSync(join(root, rel), "utf8"));
      const lines = fm.body.replace(/\r\n/g, "\n").split("\n");
      const h1i = lines.findIndex((l) => /^# +\S/.test(l));
      const title = (h1i >= 0 ? lines[h1i].replace(/^# +/, "").trim() : dm ? dm[2] : base).slice(0, 80);
      const body = demoteHeadings((h1i >= 0 ? [...lines.slice(0, h1i), ...lines.slice(h1i + 1)] : lines).join("\n").trim());
      out += `\n## ${dm ? dm[1] : localDate()} (${title})\n\n${fm.meta.description ? `> ${fm.meta.description}\n\n` : ""}${body}\n`;
      act(`move ${rel} → findings.md`);
    }
    if (!dry) {
      writeFileSync(join(root, "findings.md"), out);
      rmSync(join(root, "findings"), { recursive: true, force: true });
    }
  }

  // 2. tasks/<slug>.md and tasks/archive/<slug>.md → <slug>/overview.md
  const moveTasks = (dir: string, relDir: string) => {
    for (const name of mdFiles(dir)) {
      const slug = name.replace(/\.md$/, "");
      if (!TASK_SLUG_RE.test(slug) || slug === ARCHIVE_DIR) {
        log.push(`skip ${relDir}/${name}: not a valid task slug`);
        continue;
      }
      const dest = join(dir, slug, OVERVIEW_NAME);
      if (existsSync(dest)) {
        log.push(`skip ${relDir}/${name}: ${relDir}/${slug}/${OVERVIEW_NAME} already exists`);
        continue;
      }
      act(`move ${relDir}/${name} → ${relDir}/${slug}/${OVERVIEW_NAME}`);
      if (!dry) {
        mkdirSync(join(dir, slug), { recursive: true });
        renameSync(join(dir, name), dest);
      }
    }
  };
  moveTasks(join(root, TASKS_DIR), TASKS_DIR);
  moveTasks(join(root, TASKS_DIR, ARCHIVE_DIR), `${TASKS_DIR}/${ARCHIVE_DIR}`);
  if (!dry && existsSync(join(root, TASKS_DIR, ARCHIVE_DIR, INDEX_NAME))) rmSync(join(root, TASKS_DIR, ARCHIVE_DIR, INDEX_NAME));

  if (dry) return { ok: true, report: `memory migrate (dry run):\n${log.map((l) => `- ${l}`).join("\n")}` };
  writeIndexIfChanged(root, generateIndex(scanStore(root), scanArchive(root)));
  const entries = scanStore(root);
  const archive = scanArchive(root);
  const lint = lintStore(entries, generateIndex(entries, archive), localDate(), new Set(), archive, []);
  const skill = existsSync(join(cwd, ".pi", "skills", "memory")) ? "\nNote: .pi/skills/memory/ is the obsolete write protocol (it tells the agent to edit files directly); delete it." : "";
  return {
    ok: true,
    report: `memory migrated:\n${log.map((l) => `- ${l}`).join("\n")}\nLint: ${lint.length ? `${lint.length} issue(s)\n${lint.map((f) => `- ${f.message}`).join("\n")}` : "clean"}${skill}`,
  };
}
