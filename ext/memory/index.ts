/**
 * memory extension — entry point. Wires the modules in ./src into pi:
 *   session_start / before_agent_start  on/off state, auto-init, rules + index injection (src/enabled.ts, src/contract.ts, src/indexgen.ts)
 *   tools                               memory_search/add/fact/task/edit      (src/tools.ts → src/ops.ts → src/txn.ts)
 *   tool_call                           lock-down of the store                 (src/guard.ts)
 *   turn_end                            lint + rollup, advisory                (src/lint.ts, src/rollup.ts)
 *   tool_execution_*, agent_before_settle  end-of-run memory checkpoint: a run that changed things but wrote no memory is
 *                                       asked once what to store                (src/checkpoint.ts)
 *   commands                            /memory [init|on|off|migrate [dry]], /backlog
 * See README.md. The store lives in `<project>/.pi/memory/` (src/constants.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BUDGET_BYTES, BUDGET_LINES, LINT_CAP_PER_PROMPT, LINT_CAP_PER_SIGNATURE } from "./src/constants.ts";
import { MEMORY_WRITE_TOOLS, bindingHint, checkpointText, callKey, isMutating, type Call } from "./src/checkpoint.ts";
import { collectPaths, displayPath, loadBindings, lookupPath } from "./src/bindings.ts";
import { buildPacket, countHits, logInjection, type InjectionHit } from "./src/inject.ts";
import { resetGate } from "./src/gate.ts";
import { WRITE_TRIGGER_RE, WRITE_TRIGGER_TEXT, loadRules } from "./src/contract.ts";
import { inactiveReason, setOff } from "./src/enabled.ts";
import { bashStoreWriteCheck, lockdownCheck } from "./src/guard.ts";
import { generateIndex, indexBudget, truncateForInjection, writeIndexIfChanged } from "./src/indexgen.ts";
import { ensureStore, initStore } from "./src/init.ts";
import { lintStore } from "./src/lint.ts";
import { migrateStore } from "./src/migrate.ts";
import { activeTaskBlock } from "./src/taskstate.ts";
import { rollup } from "./src/rollup.ts";
import { backlogList, memoryStatus } from "./src/status.ts";
import { saveBindings } from "./src/bindings.ts";
import { diffSnapshots, localDate, scanArchive, scanStore, snapshotStore, storeRootOf } from "./src/store.ts";
import { TOOL_NAMES, createTools } from "./src/tools.ts";
import type { Snapshot } from "./src/types.ts";

function telemetry(pi: ExtensionAPI, event: "inject" | "lint" | "block" | "rollup" | "checkpoint", data: Record<string, unknown>): void {
  try {
    pi.appendEntry("memory-telemetry", { event, ...data });
  } catch {
    // telemetry must never break a turn
  }
}

export default function (pi: ExtensionAPI) {
  // Lock-down lifted by the user: `/memory unlock` (this session only) or MEMORY_UNLOCK=1.
  let unlockedNow = false;
  const unlocked = () => unlockedNow || process.env.MEMORY_UNLOCK === "1";

  // Tools are registered once; setActiveTools decides whether the model sees them.
  for (const t of createTools()) pi.registerTool(t as any);
  const names = TOOL_NAMES as readonly string[];
  let toolsOn: boolean | null = null;
  const syncTools = (on: boolean) => {
    if (toolsOn === on) return;
    toolsOn = on;
    const cur = pi.getActiveTools().filter((t: string) => !names.includes(t));
    pi.setActiveTools(on ? [...cur, ...names] : cur);
  };
  /** Active state for this project; auto-creates missing skeleton files when a store exists. */
  const refresh = (cwd: string) => {
    const reason = inactiveReason(cwd);
    if (reason === null) {
      try {
        ensureStore(storeRootOf(cwd));
      } catch {
        // read-only fs etc. — keep going
      }
    }
    syncTools(reason === null);
    return reason;
  };

  let lastGoodBody: string | null = null;
  let lastSnap: Snapshot | null = null;
  const sentPerSig = new Map<string, number>();
  let sentThisPrompt = 0;
  let checkpointAsked = false; // the end-of-run checkpoint is asked at most once per prompt

  // File-tied memory: paths already injected this prompt (once-per-file-per-turn) and paths whose
  // bound notes were shown via a block (the re-send always passes). Reset per user prompt.
  const injectedPaths = new Set<string>();
  const presentedPaths = new Set<string>();

  pi.on("session_start", (_event, ctx) => {
    toolsOn = null;
    lastSnap = null;
    unlockedNow = false; // a new session starts locked
    const reason = refresh(ctx.cwd);
    if (reason === "legacy") ctx.ui.notify("memory: .pi/memory/ uses the old layout and is paused. Run `/memory migrate dry` to preview, `/memory migrate` to convert.", "warning");
  });

  pi.on("before_agent_start", (event, ctx) => {
    sentThisPrompt = 0;
    checkpointAsked = false;
    if (event.messageType === "user") {
      injectedPaths.clear();
      presentedPaths.clear();
    }
    const sections = event.systemPromptOptions.sections;
    const reason = refresh(ctx.cwd);
    if (reason !== null) {
      delete sections.memory;
      delete sections.memory_write_hint;
      return;
    }
    const root = storeRootOf(ctx.cwd);
    let body: string;
    let taskBlock = "";
    try {
      const entries = scanStore(root);
      body = generateIndex(entries, scanArchive(root));
      try {
        taskBlock = activeTaskBlock(root, entries);
      } catch {
        // the state block is an extra; the index still goes in
      }
      lastGoodBody = body;
      try {
        writeIndexIfChanged(root, body); // committed view; best-effort
      } catch {
        // read-only fs etc. — injection still proceeds
      }
    } catch {
      body = lastGoodBody ?? "(index unavailable — scan failed)\n";
    }
    const shown = truncateForInjection(body).trimEnd() || "(no entries yet)";
    const bud = indexBudget(body);
    sections.memory = `${loadRules()}\n\n${shown}\n\nIndex budget: ${bud.lines}/${BUDGET_LINES} lines, ${(bud.bytes / 1024).toFixed(1)}/${BUDGET_BYTES / 1024} KB${taskBlock ? `\n\n${taskBlock}` : ""}`;
    telemetry(pi, "inject", { bytes: Buffer.byteLength(sections.memory, "utf8") });
    if (event.messageType === "user" && WRITE_TRIGGER_RE.test(event.prompt ?? "")) sections.memory_write_hint = WRITE_TRIGGER_TEXT;
    else delete sections.memory_write_hint;
  });

  // File-tied memory: surface notes bound to paths a tool call touches. Edit/write calls are
  // BLOCKED once with the notes attached (re-send passes); reads and bash get a non-blocking
  // message. Once per file per prompt; every injection lands in the injection log.
  pi.on("tool_call", (event, ctx) => {
    try {
      if (unlocked() || inactiveReason(ctx.cwd) !== null) return;
      const root = storeRootOf(ctx.cwd);
      const data = loadBindings(root);
      if (!Object.keys(data.notes).length) return;
      const touched = collectPaths(event.toolName, event.input, ctx.cwd);
      if (!touched.length) return;
      const hits: InjectionHit[] = [];
      const seenIds = new Set<string>();
      for (const p of touched) {
        for (const h of lookupPath(data, ctx.cwd, p)) {
          if (!seenIds.has(h.id)) {
            seenIds.add(h.id);
            hits.push({ ...h, via: p });
          }
        }
      }
      if (!hits.length) return;
      const today = localDate();
      const mutatingFileTool = isMutating(event.toolName, event.input) && event.toolName !== "bash";
      const packet = buildPacket(ctx.cwd, hits, root);
      if (mutatingFileTool && !hits.every((h) => presentedPaths.has(h.via))) {
        for (const h of hits) {
          presentedPaths.add(h.via);
          logInjection(root, { ts: new Date().toISOString(), note: h.id, path: h.via, mode: "block", stale: h.stale });
        }
        countHits(data, hits, today);
        try { saveBindings(root, data); } catch { /* best effort */ }
        telemetry(pi, "block", { tool: event.toolName, notes: hits.map((h) => h.id) });
        return { block: true, reason: `NOT executed — file-tied memory notes about the file(s) you are about to change follow. Re-send the call unchanged if it is still appropriate.\n\n${packet}` };
      }
      // Non-blocking: once per touched file per prompt.
      const fresh = hits.filter((h) => !injectedPaths.has(h.via));
      if (!fresh.length) return;
      for (const h of fresh) injectedPaths.add(h.via);
      countHits(data, fresh, today);
      try { saveBindings(root, data); } catch { /* best effort */ }
      for (const h of fresh) logInjection(root, { ts: new Date().toISOString(), note: h.id, path: h.via, mode: "inject", stale: h.stale });
      telemetry(pi, "inject", { tool: event.toolName, notes: fresh.map((h) => h.id) });
      pi.sendMessage({ customType: "memory-bind", content: packet, display: false });
    } catch {
      // injection must never break a tool call
    }
  });

  // Lock-down: the agent changes the store only through the memory_* tools.
  pi.on("tool_call", (event, ctx) => {
    try {
      if (unlocked() || inactiveReason(ctx.cwd) !== null) return;
      let reason: string | null = null;
      if (event.toolName === "bash") {
        const cmd = (event.input as { command?: unknown })?.command;
        reason = typeof cmd === "string" ? bashStoreWriteCheck(cmd) : null;
      } else {
        const path = (event.input as { path?: unknown })?.path;
        reason = typeof path === "string" ? lockdownCheck(storeRootOf(ctx.cwd), ctx.cwd, event.toolName, path) : null;
      }
      if (reason) {
        telemetry(pi, "block", { tool: event.toolName });
        return { block: true, reason };
      }
    } catch {
      // guard must never break a tool call
    }
  });

  // End-of-run checkpoint: record the run's successful changes and memory writes; if the run settles with changes
  // and no memory write, ask once (a continuation with a custom message) what belongs in memory.
  // MEMORY_CHECKPOINT=0 turns it off.
  const startedArgs = new Map<string, any>();
  let runCalls: Call[] = [];
  // Paths observed in successful tool calls this run (same collector as injection) — checkpoint binding hints.
  let runPaths = new Set<string>();
  let memoryWrote = false;
  pi.on("agent_start", () => {
    resetGate();
    runCalls = [];
    runPaths = new Set();
    memoryWrote = false;
    startedArgs.clear();
  });
  pi.on("tool_execution_start", (event: any) => {
    startedArgs.set(event.toolCallId, event.args);
  });
  pi.on("tool_execution_end", (event: any, ctx: any) => {
    const args = startedArgs.get(event.toolCallId);
    startedArgs.delete(event.toolCallId);
    if (event.isError || event.parentToolCallId) return;
    if ((MEMORY_WRITE_TOOLS as readonly string[]).includes(event.toolName)) memoryWrote = true;
    else {
      if (isMutating(event.toolName, args)) runCalls.push({ name: event.toolName, key: callKey(args) });
      for (const p of collectPaths(event.toolName, args, ctx?.cwd ?? process.cwd())) runPaths.add(p);
    }
  });
  pi.on("agent_before_settle", (event: any, ctx: any) => {
    try {
      const calls = runCalls;
      if (calls.length === 0 || memoryWrote || checkpointAsked || event.outcome !== "completed") return;
      runCalls = [];
      checkpointAsked = true; // once per prompt: the continuation's own changes do not trigger a second ask
      if (process.env.MEMORY_CHECKPOINT === "0" || inactiveReason(ctx.cwd) !== null) return;
      telemetry(pi, "checkpoint", { calls: calls.length });
      const hint = bindingHint([...runPaths].map((p) => displayPath(ctx.cwd, p)));
      return { entries: [...event.entries, { type: "custom_message", customType: "memory-checkpoint", content: checkpointText(calls) + hint, display: true }], continue: true };
    } catch {
      // the checkpoint must never break a run
    }
  });

  // Advisory lint + rollup after each turn (tool writes are already validated).
  pi.on("turn_end", (_event, ctx) => {
    try {
      if (inactiveReason(ctx.cwd) !== null) return;
      const root = storeRootOf(ctx.cwd);
      const cur = snapshotStore(root, lastSnap ?? undefined);
      const changed = lastSnap ? diffSnapshots(lastSnap, cur) : new Set<string>();
      if (lastSnap && changed.size === 0 && cur.size === lastSnap.size) return; // nothing changed
      lastSnap = cur;
      let entries = scanStore(root);
      let archive = scanArchive(root);
      let skipped: string[] = [];
      try {
        const r = rollup(root, entries);
        skipped = r.skipped;
        if (r.message) {
          entries = scanStore(root);
          archive = scanArchive(root);
          lastSnap = snapshotStore(root); // re-baseline after our own fs moves
          try {
            writeIndexIfChanged(root, generateIndex(entries, archive));
          } catch {
            // best-effort
          }
          telemetry(pi, "rollup", { message: r.message });
          pi.sendMessage({ customType: "memory-rollup", content: r.message, display: true });
        }
      } catch {
        // rollup must never break a turn
      }
      const failures = lintStore(entries, generateIndex(entries, archive), localDate(), changed, archive, skipped);
      if (!failures.length) return;
      telemetry(pi, "lint", { codes: failures.map((f) => `${f.code}:${f.path}`) });
      const fresh = failures
        .filter((f) => (sentPerSig.get(`${f.code}|${f.path}`) ?? 0) < LINT_CAP_PER_SIGNATURE)
        .slice(0, Math.max(0, LINT_CAP_PER_PROMPT - sentThisPrompt));
      if (!fresh.length) return;
      for (const f of fresh) sentPerSig.set(`${f.code}|${f.path}`, (sentPerSig.get(`${f.code}|${f.path}`) ?? 0) + 1);
      sentThisPrompt += fresh.length;
      pi.sendMessage({ customType: "memory-lint", content: `Memory store lint — fix these:\n${fresh.map((f) => `- ${f.message}`).join("\n")}`, display: true });
    } catch {
      // lint must never break a turn
    }
  });

  // pi replaces the whole typed argument text with the chosen value, so values are full argument text.
  const memoryWords: Array<[string, string]> = [["init", "create the store"], ["on", "resume memory for this project"], ["off", "pause memory for this project"], ["lock", "restore the edit lock-down"], ["unlock", "lift the edit lock-down (this session)"], ["migrate", "convert an old-layout store"]];
  pi.registerCommand("memory", {
    getArgumentCompletions: (prefix: string) => {
      if (/^migrate\s+\S*$/.test(prefix)) return "dry".startsWith(prefix.replace(/^migrate\s+/, "")) ? [{ value: "migrate dry", label: "dry", description: "report only, change nothing" }] : null;
      if (/\s/.test(prefix)) return null;
      const hits = memoryWords.filter(([w]) => w.startsWith(prefix)).map(([w, d]) => ({ value: w === "migrate" ? "migrate " : w, label: w, description: d }));
      return hits.length ? hits : null;
    },
    description: "Memory: `/memory` status · `init` create the store · `on`/`off` pause or resume it for this project · `unlock`/`lock` lift or restore the edit lock-down for this session · `migrate [dry]` convert an old-layout store.",
    handler: async (args, ctx) => {
      const [sub = "", arg = ""] = (args ?? "").trim().split(/\s+/);
      let text: string;
      try {
        if (sub === "init" && inactiveReason(ctx.cwd) === "legacy") {
          text = "memory: the store uses the old layout — run `/memory migrate` instead.";
        } else if (sub === "init") {
          text = initStore(ctx.cwd);
          setOff(ctx.cwd, false);
          refresh(ctx.cwd);
        } else if (sub === "on" || sub === "off") {
          if (inactiveReason(ctx.cwd) === "no-store") text = "memory: no store here — run `/memory init` first.";
          else {
            setOff(ctx.cwd, sub === "off");
            refresh(ctx.cwd);
            text = sub === "off" ? "memory: OFF for this project (no index, no memory tools, no lock-down). `/memory on` resumes." : "memory: ON for this project.";
          }
        } else if (sub === "unlock" || sub === "lock") {
          unlockedNow = sub === "unlock";
          text = unlockedNow ? "memory: lock-down LIFTED for this session — the agent may edit .pi/memory/ directly. `/memory lock` restores it." : "memory: lock-down ON — the store is changed only through the memory_* tools.";
        } else if (sub === "migrate") {
          const r = migrateStore(ctx.cwd, arg === "dry");
          refresh(ctx.cwd);
          text = r.report;
        } else if (sub === "") {
          text = memoryStatus(storeRootOf(ctx.cwd), localDate(), inactiveReason(ctx.cwd)) + (unlocked() ? "\nLock-down: LIFTED (`/memory lock` restores it)" : "");
        } else {
          text = "Usage: /memory [init | on | off | lock | unlock | migrate [dry]]";
        }
      } catch (err) {
        text = `memory: failed (${err instanceof Error ? err.message : String(err)})`;
      }
      ctx.ui.notify(text, "info");
    },
  });

  pi.registerCommand("backlog", {
    description: "List backlog tasks (status: backlog) from the memory store.",
    handler: async (_args, ctx) => {
      let text: string;
      try {
        text = backlogList(storeRootOf(ctx.cwd));
      } catch (err) {
        text = `backlog: failed (${err instanceof Error ? err.message : String(err)})`;
      }
      ctx.ui.notify(text, "info");
    },
  });
}
