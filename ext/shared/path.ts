/** Shared path helpers: normalisation against a cwd, under-ness, display form. Symlink policy:
 * existing paths resolve to their real location (the fs serves that content); logical paths are
 * what tool calls mention, so callers keep the display form. No pi imports. */
import { isAbsolute, relative, resolve } from "node:path";
import { realpathSync, statSync } from "node:fs";

export function normalizePath(cwd: string, p: string): { path: string; type: "file" | "dir" } | null {
  if (typeof p !== "string" || !p.trim()) return null;
  const abs = resolve(cwd, p.trim());
  try {
    const real = realpathSync(abs);
    const st = statSync(real);
    return { path: real, type: st.isDirectory() ? "dir" : "file" };
  } catch {
    // not present (yet): still bindable, no hash
    return { path: abs, type: p.replace(/\\/g, "/").endsWith("/") || !/\.[A-Za-z0-9]+$/.test(abs) ? "dir" : "file" };
  }
}

/** True when abs is cwd or under it. */
export function underCwd(cwd: string, abs: string): boolean {
  const rel = relative(cwd, abs);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Under-cwd display form of an absolute path (for packets, logs and the checkpoint). */
export function displayPath(cwd: string, abs: string): string {
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : abs;
}
