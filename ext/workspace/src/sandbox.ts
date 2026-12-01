/**
 * Sandbox guard: writes outside the project directory are blocked, reads are not.
 * `write`/`edit` are checked exactly (realpath, so symlinks cannot escape); bash is
 * checked best-effort by parsing redirects and the targets of common mutating
 * commands. A regex guard stops accidents, not a determined agent: scripts that
 * write files themselves (python -c, node -e, a build script) are not inspected.
 * `/workspace unlock` or `WORKSPACE_UNLOCK=1` (checked by the caller) switches the guard off.
 */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const ALWAYS_OK = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "/dev/zero"]);
const ALL_ARGS = new Set(["mv", "rm", "rmdir", "mkdir", "touch", "chmod", "chown", "chgrp", "truncate", "unlink", "shred", "tee"]);
const LAST_ARG = new Set(["cp", "install", "rsync", "ln"]);
const OUT_FLAGS: Record<string, string[]> = { curl: ["-o", "--output", "--output-dir"], wget: ["-O", "-P", "--output-document", "--directory-prefix"] };
const WRAPPERS = new Set(["sudo", "command", "nohup", "time", "env", "nice", "exec"]);

/** realpath that tolerates a missing leaf (resolves the nearest existing ancestor). */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) return p;
    return join(real(parent), p.slice(parent.length + 1));
  }
}

/** True when `abs` is outside the project (symlink-aware). */
function outside(cwd: string, abs: string): boolean {
  if (ALWAYS_OK.has(abs)) return false;
  const rel = relative(real(resolve(cwd)), real(abs));
  return rel.startsWith("..") || isAbsolute(rel);
}

/** Expand `~`, `$HOME`, `$TMPDIR`, `$PWD`; null when the word has an unknown expansion (cannot judge → allow). */
function expand(word: string, cwd: string): string | null {
  const w = word
    .replace(/^~(?=\/|$)/, homedir())
    .replace(/\$\{?HOME\}?/g, homedir())
    .replace(/\$\{?TMPDIR\}?/g, "/tmp")
    .replace(/\$\{?PWD\}?/g, cwd);
  return /[$`]/.test(w) ? null : w;
}

const message = (p: string) =>
  `Writes outside the project are blocked (${p}). Keep files — including scratch and temp files — inside the project (e.g. ./tmp), or ask the user to lift the sandbox (/workspace unlock).`;

/** Block `write`/`edit` whose path resolves outside the project. */
export function sandboxPathCheck(cwd: string, tool: string, rawPath: string): string | null {
  if (tool !== "write" && tool !== "edit") return null;
  try {
    const abs = resolve(cwd, rawPath.replace(/^@/, ""));
    return outside(cwd, abs) ? message(abs) : null;
  } catch {
    return null; // never fail closed
  }
}

function words(segment: string): string[] {
  const out: string[] = [];
  for (const m of segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Best-effort bash check. Returns a block reason or null. */
export function sandboxBashCheck(cwd: string, command: string): string | null {
  try {
    // heredoc bodies are data, not commands: keep the `cmd <<EOF` line, drop the text up to the terminator
    const noHeredoc = command.replace(/<<-?[ \t]*(["']?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (m) => m.split("\n")[0]);
    const stripped = noHeredoc.replace(/\d*>&\d+/g, "").replace(/\d*>>?\s*\/dev\/(null|stderr|stdout|tty)/g, "");
    let base = cwd;
    const bad = (raw: string, from = base): string | null => {
      const w = expand(raw, cwd);
      if (w === null || w === "" || w.startsWith("-")) return null;
      const abs = resolve(from, w);
      return outside(cwd, abs) ? message(abs) : null;
    };
    // redirects (checked against the starting directory; a `cd` before them is handled per segment below)
    for (const m of stripped.matchAll(/>>?\s*(["']?)([^\s"';&|<>]+)\1/g)) {
      const r = bad(m[2]);
      if (r) return r;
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
        if (r) return r;
      }
      // a mutator running after `cd <outside>` writes outside even with relative paths
      if (targets.length === 0 && outside(cwd, base) && (ALL_ARGS.has(cmd) || LAST_ARG.has(cmd))) return message(base);
    }
    return null;
  } catch {
    return null; // never fail closed
  }
}
