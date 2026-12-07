/**
 * Sandbox guard: writes are allowed only inside the workspace allowlist (project dir by default);
 * reads are never blocked. `write`/`edit` are checked exactly (realpath, so symlinks cannot
 * escape); bash is checked best-effort by parsing redirects and the targets of common mutating
 * commands. A parser guard stops accidents, not a determined agent: scripts that write files
 * themselves (python -c, node -e, a build script) are not inspected.
 * Checks against src/allowlist.ts (`.pi/workspace/` marker files + allowlist.json); the
 * `unlock` mode and `WORKSPACE_UNLOCK=1` (checked by the caller) switch the guard off.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isAllowed } from "./allowlist.ts";

const ALL_ARGS = new Set(["mv", "rm", "rmdir", "mkdir", "touch", "chmod", "chown", "chgrp", "truncate", "unlink", "shred", "tee"]);
const LAST_ARG = new Set(["cp", "install", "rsync", "ln"]);
const OUT_FLAGS: Record<string, string[]> = { curl: ["-o", "--output", "--output-dir"], wget: ["-O", "-P", "--output-document", "--directory-prefix"] };
const WRAPPERS = new Set(["sudo", "command", "nohup", "time", "env", "nice", "exec"]);

/** Expand `~`, `$HOME`, `$TMPDIR`, `$PWD`; null when the word has an unknown expansion (cannot judge → allow). */
function expand(word: string, cwd: string): string | null {
  const w = word
    .replace(/^~(?=\/|$)/, homedir())
    .replace(/\$\{?HOME\}?/g, homedir())
    .replace(/\$\{?TMPDIR\}?/g, "/tmp")
    .replace(/\$\{?PWD\}?/g, cwd);
  return /[$`]/.test(w) ? null : w;
}

const blockMessage = (paths: string[]) =>
  `Blocked: the workspace allowlist does not cover ${paths.join(", ")}. Keep files — including scratch and temp files — inside the project (e.g. ./tmp) or in paths the user has allowed.`;

/** Paths among `raws` that the allowlist does not cover. */
function violations(cwd: string, raws: string[], from?: string): string[] {
  const out: string[] = [];
  for (const raw of raws) {
    const w = expand(raw, cwd);
    if (w === null || w === "" || w.startsWith("-")) continue; // unknown expansion or flag: cannot judge → allow
    const abs = resolve(from ?? cwd, w);
    if (!isAllowed(cwd, abs)) out.push(abs);
  }
  return out;
}

/** Allowlist-violating paths of a `write`/`edit` target (empty = allowed). */
export function sandboxPathCheck(cwd: string, tool: string, rawPath: string): string[] {
  if (tool !== "write" && tool !== "edit") return [];
  try {
    return violations(cwd, [rawPath.replace(/^@/, "")]);
  } catch {
    return []; // never fail closed
  }
}

function words(segment: string): string[] {
  const out: string[] = [];
  for (const m of segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Best-effort bash check. Returns ALL allowlist-violating write paths (empty = allowed). */
export function sandboxBashCheck(cwd: string, command: string): string[] {
  try {
    // heredoc bodies are data, not commands: keep the `cmd <<EOF` line, drop the text up to the terminator
    const noHeredoc = command.replace(/<<-?[ \t]*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (m) => m.split("\n")[0]);
    const stripped = noHeredoc.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*\/dev\/(null|stderr|stdout|tty)/g, "");
    let base = cwd;
    const bad = (raw: string, from = base): string | null => {
      const w = expand(raw, cwd);
      if (w === null || w === "" || w.startsWith("-")) return null;
      const abs = resolve(from, w);
      return isAllowed(cwd, abs) ? null : abs;
    };
    const out: string[] = [];
    // redirects (checked against the starting directory; a `cd` before them is handled per segment below)
    for (const m of stripped.matchAll(/>>?\s*(["']?)([^\s"';&|<>]+)\1/g)) {
      const r = bad(m[2]);
      if (r) out.push(r);
    }
    for (const seg of stripped.split(/&&|\|\||;|\n|\|/)) {
      let ws = words(seg);
      while (ws.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(ws[0]) || WRAPPERS.has(ws[0]))) ws = ws.slice(1);
      if (!ws.length) continue;
      const cmd = ws[0].replace(/^.*\//, "");
      const args = ws.slice(1);
      const files = args.filter((a) => !a.startsWith("-"));
      if (cmd === "cd") {
        const target = files[0] !== undefined ? expand(files[0], cwd) : homedir();
        if (target) base = resolve(base, target);
        continue;
      }
      let targets: string[] = [];
      if (ALL_ARGS.has(cmd)) targets = files;
      else if (LAST_ARG.has(cmd)) targets = files.slice(-1);
      else if (cmd === "dd") targets = args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
      else if (OUT_FLAGS[cmd]) args.forEach((a, i) => OUT_FLAGS[cmd].includes(a) && args[i + 1] && targets.push(args[i + 1]));
      else if (cmd === "sed" || cmd === "perl") {
        if (!args.some((a) => /^-[A-Za-z]*i/.test(a))) continue;
        // a leading "/" may be a sed script (/re/d): only treat it as a file when its parent directory exists
        targets = files.filter((f) => f.startsWith("~") || (f.startsWith("/") && existsSync(dirname(f))));
      } else continue;
      for (const t of targets) {
        const r = bad(t.replace(/^(\w+=)/, ""), base);
        if (r) out.push(r);
      }
      // a mutator running after `cd <outside>` writes outside even with relative paths
      if (targets.length === 0 && !isAllowed(cwd, base) && (ALL_ARGS.has(cmd) || LAST_ARG.has(cmd))) out.push(base);
    }
    return [...new Set(out)];
  } catch {
    return []; // never fail closed
  }
}

export { blockMessage };
