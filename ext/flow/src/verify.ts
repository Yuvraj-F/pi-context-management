/** Run a verify command: code decides pass/fail from the exit code, never from what the agent says. */
import { spawnSync } from "node:child_process";

export interface VerifyRun {
  passed: boolean;
  code: number | null;
  timedOut: boolean;
  output: string; // tail of stdout+stderr, clipped
}

export const VERIFY_TIMEOUT_MS = 5 * 60 * 1000;

export function runVerify(cwd: string, command: string, timeoutMs = VERIFY_TIMEOUT_MS): VerifyRun {
  const r = spawnSync("bash", ["-c", command], { cwd, encoding: "utf8", timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, env: process.env });
  const timedOut = r.error !== undefined && (r.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
  const all = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error && !timedOut ? `\n${r.error.message}` : ""}`.trim();
  const lines = all.split("\n");
  let output = lines.slice(-60).join("\n");
  if (output.length > 3000) output = `…${output.slice(-3000)}`;
  if (timedOut) output = `(timed out after ${Math.round(timeoutMs / 1000)}s)\n${output}`;
  return { passed: r.status === 0 && !r.error, code: r.status, timedOut, output };
}
