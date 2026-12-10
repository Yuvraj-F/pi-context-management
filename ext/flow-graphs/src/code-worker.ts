/**
 * Code nodes run in a worker_threads Worker.
 *
 * Why: an approved node's run() executes in-process today, so a hang (infinite loop, stuck await)
 * freezes the whole graph run with no way to recover except killing pi. A Worker bounds that: the
 * caller sets a timer and terminate()s the thread — the extension survives, the run pauses with an
 * error. The Worker is torn down after every single run() call, so module-level state never
 * survives between calls (including across the "ask" re-runs).
 *
 * NOT a security boundary. A Worker has the same fs/network/process access as the host; the lint
 * (scan.ts) is what makes obvious escape hatches loud at edit time. This is purely a hang guard.
 */
import { Worker } from "node:worker_threads";

export const DEFAULT_CODE_TIMEOUT_MS = 10_000;

export type CodeRunResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string; timedOut: boolean };

const workerSrc = `
const { parentPort, workerData } = require("node:worker_threads");
const { src } = workerData;
import("data:text/javascript;base64," + Buffer.from(src).toString("base64"))
  .then((ns) => {
    const run = ns.run ?? ns.default?.run;
    if (typeof run !== "function") throw new Error("module exports no run()");
    return run(workerData.ctx);
  })
  .then((result) => parentPort.postMessage({ ok: true, result }))
  .catch((e) => parentPort.postMessage({ ok: false, error: String((e && e.stack) || e) }));
`;

/**
 * Run one run() call of a code node from its already-approved source bytes in a fresh Worker.
 * Terminates the Worker after timeoutMs and reports { timedOut: true }. This cannot cancel work
 * already done (a file the node wrote stays written); it only stops the hang.
 */
export function runCodeNode(src: string, rel: string, ctx: unknown, timeoutMs: number): Promise<CodeRunResult> {
  return new Promise((resolve) => {
    let worker: Worker;
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const finish = (r: CodeRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    worker = new Worker(workerSrc, {
      eval: true,
      workerData: { src, ctx },
      // code nodes are plain JS from data: URLs; nothing here needs execArgv from the host process
      // (e.g. --experimental-strip-types would be inherited and slow/odd in the worker)
      execArgv: [],
    });
    timer = setTimeout(() => {
      const t = timeoutMs;
      finish({ ok: false, timedOut: true, error: `${rel} exceeded its ${t}ms timeout — worker terminated (run() hung; set "timeoutMs" higher on this node if the work is legitimately slow)` });
      void worker.terminate();
    }, timeoutMs);
    worker.on("message", (m: { ok: boolean; result?: unknown; error?: string }) => {
      if (m.ok) finish({ ok: true, result: m.result });
      else finish({ ok: false, timedOut: false, error: m.error ?? "worker run() failed" });
    });
    worker.on("error", (e) => finish({ ok: false, timedOut: false, error: `worker error in ${rel}: ${e.message}` }));
    worker.on("exit", (code) => {
      if (!settled && code !== 0) finish({ ok: false, timedOut: false, error: `worker for ${rel} exited with code ${code}` });
    });
  });
}
