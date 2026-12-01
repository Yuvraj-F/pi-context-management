/** Pattern list + matcher for bash-guard. Pure: no pi imports. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Pattern = { id: string; regex: string; reason: string; disabled?: boolean };

// A "too broad" path argument: /, ~, /home, $HOME (optionally trailing slash).
const BROAD = String.raw`(?:/|~|/home|\$HOME|\$\{HOME\})/?(?=\s|$)`;
const OPTS = String.raw`(?:-\S+\s+)*`;

export const DEFAULTS: Pattern[] = [
  { id: "find-root", regex: String.raw`(?:^|\s)find\s+${OPTS}${BROAD}`, reason: "`find` on /, ~ or /home scans the whole filesystem and takes forever. Search the project dir, use `rg`/`git ls-files`, or `find <specific dir>`." },
  { id: "ls-recursive-root", regex: String.raw`(?:^|\s)ls\s+(?:-\S+\s+)*-\S*R\S*\s+(?:-\S+\s+)*${BROAD}`, reason: "Recursive `ls` of /, ~ or /home is huge and useless. List a specific directory." },
  { id: "du-root", regex: String.raw`(?:^|\s)du\s+${OPTS}${BROAD}`, reason: "`du` on /, ~ or /home scans the whole filesystem. Point it at a specific directory." },
  { id: "tree-root", regex: String.raw`(?:^|\s)tree\s+${OPTS}${BROAD}`, reason: "`tree` on /, ~ or /home is huge. Use a specific directory." },
  { id: "grep-root", regex: String.raw`(?:^|\s)(?:grep\s+(?:-\S+\s+)*-\S*[rR]\S*|rg)\s+.*\s${BROAD}`, reason: "Recursive grep/rg over /, ~ or /home scans the whole filesystem. Search the project dir." },
];

export function configPath(): string {
  return join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent"), "bash-guard.json");
}

export function loadUser(path = configPath()): Pattern[] {
  try {
    const v = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string") : [];
  } catch {
    return [];
  }
}

export function saveUser(list: Pattern[], path = configPath()): void {
  if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(list, null, 2) + "\n");
}

/** Defaults overlaid by user entries (same id replaces; `disabled: true` turns a default off). */
export function effective(user: Pattern[]): Pattern[] {
  const m = new Map(DEFAULTS.map((p) => [p.id, p]));
  for (const u of user) m.set(u.id, u);
  return [...m.values()].filter((p) => !p.disabled);
}

/** Returns the block reason, or null. Each simple command (split on ; && || | newline) is tested alone. */
export function check(command: string, patterns: Pattern[]): string | null {
  const parts = command.split(/&&|\|\||[;|\n]/).map((s) => s.trim()).filter(Boolean);
  for (const p of patterns) {
    let re: RegExp;
    try {
      re = new RegExp(p.regex);
    } catch {
      continue; // a bad user regex must not break bash
    }
    if (parts.some((s) => re.test(s))) return `Blocked by bash-guard [${p.id}]: ${p.reason}`;
  }
  return null;
}

export const SUBCOMMANDS = ["list", "add", "rm", "off"];

// Completions for /guard. pi replaces the whole argument text with item.value, so values carry the subcommand.
export function completions(argText: string, user: Pattern[]): { value: string; label: string }[] | null {
  const m = argText.match(/^(\S*)(\s+(.*))?$/s);
  const sub = m?.[1] ?? "";
  let items: string[];
  if (!m?.[2]) items = SUBCOMMANDS.filter((s) => s.startsWith(sub));
  else {
    const rest = m[3] ?? "";
    const ids = sub === "rm" ? user.filter((p) => !DEFAULTS.some((d) => d.id === p.id)).map((p) => p.id)
      : sub === "off" ? DEFAULTS.filter((d) => !user.some((p) => p.id === d.id && p.disabled)).map((d) => d.id) : [];
    items = ids.filter((i) => i.startsWith(rest)).map((i) => `${sub} ${i}`);
  }
  return items.length ? items.map((v) => ({ value: v, label: v })) : null;
}
