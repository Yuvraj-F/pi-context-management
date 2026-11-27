/**
 * memory extension — entry point. Wires the modules in ./src into pi hooks:
 *   before_agent_start  inject contract + generated index (src/contract.ts, src/indexgen.ts)
 *   tool_call/result    write guard + prior-read tracking     (src/guard.ts)
 *   turn_end            lint + rollup                          (src/lint.ts, src/rollup.ts)
 *   commands            /memory-old [init], /backlog           (src/init.ts, src/status.ts)
 * See README.md for the architecture. The store lives in the project's memory dir (see src/constants.ts).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { BUDGET_BYTES, BUDGET_LINES, LINT_CAP_PER_PROMPT, LINT_CAP_PER_SIGNATURE, SKILL_RE } from "./src/constants.ts";
import { CONTRACT, WRITE_TRIGGER_RE, WRITE_TRIGGER_TEXT } from "./src/contract.ts";
import { bashStoreWriteCheck, guardCheck, settleKnown } from "./src/guard.ts";
import { generateIndex, indexBudget, truncateForInjection, writeIndexIfChanged } from "./src/indexgen.ts";
import { initStore } from "./src/init.ts";
import { lintStore } from "./src/lint.ts";
import { rollup } from "./src/rollup.ts";
import { backlogList, memoryStatus } from "./src/status.ts";
import { diffSnapshots, localDate, scanArchive, scanStore, snapshotStore, storeRootOf } from "./src/store.ts";
import type { Snapshot } from "./src/types.ts";

// ---- Telemetry (graduation signal) ----

function telemetry(
  pi: ExtensionAPI,
  event: "inject" | "lint" | "block" | "rollup",
  data: Record<string, unknown>,
): void {
  try {
    pi.appendEntry("memory-telemetry", { event, ...data });
  } catch {
    // telemetry must never break a turn
  }
}

// ---- Extension factory ----

export default function (pi: ExtensionAPI) {
  // Pin 4: prior-read state — per session, realpath → content hash of the
  // last version we know the model read. Own writes settle it; cleared on
  // session start (startup/new/resume/fork/reload) and before compaction.
  const known = new Map<string, string>();
  let skillRead = false; // memory skill read this session (gates first store write)

  pi.on("session_start", (_event, _ctx) => {
    known.clear();
    skillRead = false;
  });

  pi.on("session_before_compact", (_event, _ctx) => {
    known.clear(); // after compaction the model no longer holds what it read
    skillRead = false;
  });

  let lastGoodBody: string | null = null;

  pi.on("before_agent_start", (event, ctx) => {
    sentThisPrompt = 0;
    const root = storeRootOf(ctx.cwd);
    const sections = event.systemPromptOptions.sections;
    if (!existsSync(root)) {
      delete sections.memory; // no store → inject nothing
      return;
    }
    let body: string;
    try {
      const entries = scanStore(root);
      body = generateIndex(entries, scanArchive(root));
      lastGoodBody = body;
      try {
        writeIndexIfChanged(root, body); // committed view; best-effort
      } catch {
        // read-only fs etc. — injection still proceeds
      }
    } catch {
      body = lastGoodBody ?? "(index unavailable — scan failed; read .pi/memory/INDEX.md if present)\n";
    }
    const shown = truncateForInjection(body).trimEnd() || "(no entries yet)";
    const bud = indexBudget(body);
    sections.memory = `${CONTRACT}\n\n${shown}\n\nIndex budget: ${bud.lines}/${BUDGET_LINES} lines, ${(bud.bytes / 1024).toFixed(1)}/${BUDGET_BYTES / 1024} KB`;
    telemetry(pi, "inject", { bytes: Buffer.byteLength(sections.memory, "utf8") });
    // Write-trigger line: its own section (keeps the memory section stable).
    if (event.messageType === "user" && WRITE_TRIGGER_RE.test(event.prompt ?? "")) {
      sections.memory_write_hint = WRITE_TRIGGER_TEXT;
    } else {
      delete sections.memory_write_hint;
    }
  });

  pi.on("tool_call", (event, ctx) => {
    try {
      if (event.toolName === "bash") {
        const cmd = (event.input as { command?: unknown })?.command;
        const r = typeof cmd === "string" ? bashStoreWriteCheck(cmd, ctx.cwd) : null;
        if (r) {
          telemetry(pi, "block", { tool: "bash" });
          return { block: true, reason: r };
        }
        return;
      }
      const input = event.input as { path?: unknown };
      if (typeof input?.path !== "string") return;
      const root = storeRootOf(ctx.cwd);
      if (event.toolName === "read") {
        if (SKILL_RE.test(resolve(ctx.cwd, input.path.replace(/^@/, "")))) skillRead = true;
        settleKnown(root, input.path, ctx.cwd, known); // any read (incl. offset/limit)
        return;
      }
      const reason = guardCheck(root, event.toolName, input.path, ctx.cwd, known, skillRead);
      if (reason) {
        telemetry(pi, "block", { tool: event.toolName, path: input.path });
        return { block: true, reason };
      }
    } catch {
      // guard must never break a tool call
    }
  });

  // Own successful writes/edits settle the known hash (no friction on
  // consecutive own edits; external changes still mismatch).
  pi.on("tool_result", (event, ctx) => {
    try {
      if (event.isError) return;
      if (event.toolName !== "write" && event.toolName !== "edit") return;
      const input = event.input as { path?: unknown };
      if (typeof input?.path === "string") {
        settleKnown(storeRootOf(ctx.cwd), input.path, ctx.cwd, known);
      }
    } catch {
      // never break a turn
    }
  });

  // Lint state (pin 3): null baseline → first turn_end lints pre-existing issues.
  let lastSnap: Snapshot | null = null;
  const sentPerSig = new Map<string, number>();
  let sentThisPrompt = 0;

  pi.on("turn_end", (_event, ctx) => {
    try {
      const root = storeRootOf(ctx.cwd);
      if (!existsSync(root)) return;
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
      for (const f of fresh) {
        const k = `${f.code}|${f.path}`;
        sentPerSig.set(k, (sentPerSig.get(k) ?? 0) + 1);
      }
      sentThisPrompt += fresh.length;
      pi.sendMessage({
        customType: "memory-lint",
        content: `Memory store lint — fix these:\n${fresh.map((f) => `- ${f.message}`).join("\n")}`,
        display: true,
      });
    } catch {
      // lint must never break a turn
    }
  });

  pi.registerCommand("memory-old", {
    description:
      "OLD local memory store status (budget %, done tasks vs rollup threshold, lint). `/memory-old init` sets up the local store + skill in this project. New daemon system: `/memory`.",
    handler: async (args, ctx) => {
      let text: string;
      try {
        if ((args ?? "").trim() === "init") {
          ctx.ui.notify(initStore(ctx.cwd), "info");
          return;
        }
        text = memoryStatus(storeRootOf(ctx.cwd), localDate());
      } catch (err) {
        text = `memory: status failed (${err instanceof Error ? err.message : String(err)})`;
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
