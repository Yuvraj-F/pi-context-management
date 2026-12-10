/** flow-graphs extension entry point: wires the event handlers (graph-layer guard, intervention logging)
 * and registers the tools and the /graph command. The bodies live in src/: commands in src/commands/
 * (registry pattern, like validators), the engine loop in src/drive.ts, shared runtime state in
 * src/runtime.ts, the settle boundary in src/settle.ts, tools in src/tools/. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { graphPathReason, guardActive, guardDirs, snap, restore, changed, type Snap } from "./src/adapter/guard.ts";
import { readRunState, logEvent } from "./src/adapter/runtime.ts";
import { registerGraphCommand } from "./src/adapter/commands.ts";
import { registerGraphEditTools } from "./src/adapter/tools/graph-edit.ts";
import { registerReferenceTool } from "./src/adapter/tools/reference.ts";
import { registerNodeDoneTool } from "./src/adapter/tools/node-done.ts";
import { registerSettle } from "./src/adapter/settle.ts";

export default function (pi: ExtensionAPI) {
  // Effects-based guard on the editable layer (see src/guard.ts): direct write/edit blocked,
  // bash mutations snapshot-and-restored. Active only once .pi/graph/nodes/ exists.
  const pendingSnaps = new Map<string, Array<Snap | null>>(); // toolCallId -> snapshot of the guarded dirs
  pi.on("tool_call", async (event: any, ctx: any) => {
    if (!guardActive(ctx.cwd)) return undefined;
    if (event.toolName === "write" || event.toolName === "edit") {
      const reason = graphPathReason(ctx.cwd, String(event.input.path ?? ""));
      if (reason) return { block: true, reason };
    }
    return undefined;
  });
  pi.on("tool_execution_start", async (event: any, ctx: any) => {
    if (event.toolName !== "bash" || !guardActive(ctx.cwd)) return;
    pendingSnaps.set(event.toolCallId, guardDirs(ctx.cwd).map(snap));
  });
  pi.on("tool_result", async (event: any, ctx: any) => {
    const before = pendingSnaps.get(event.toolCallId);
    if (!before || event.toolName !== "bash" || !guardActive(ctx.cwd)) return undefined;
    pendingSnaps.delete(event.toolCallId);
    const dirs = guardDirs(ctx.cwd);
    const notes: string[] = [];
    for (let i = 0; i < dirs.length; i++) {
      const b = before[i],
        now = snap(dirs[i]);
      if (b === null && now === null) continue;
      if (b !== null && now !== null && !changed(b, now)) continue;
      notes.push(...restore(dirs[i], b));
    }
    if (!notes.length) return undefined;
    return {
      content: [
        ...(event.content ?? []),
        {
          type: "text" as const,
          text: `flow-graphs: a bash command changed the graph layer outside the graph edit tools; the changes were reverted:\n- ${notes.join("\n- ")}`,
        },
      ],
      isError: true,
    };
  });
  pi.on("tool_execution_end", async (event: any) => {
    pendingSnaps.delete(event.toolCallId);
  }); // aborted calls skip tool_result

  // Interventions: what goes wrong during a run, logged against the current node. Failed or aborted runs are the ones
  // worth improving, and the user's interjections and the tool errors are where the failure shows.
  pi.on("input", async (event: any, ctx: any) => {
    if (event.source !== "interactive") return undefined;
    const s = readRunState(ctx.cwd);
    if (s) logEvent(ctx.cwd, s.runId, "intervention", { kind: "user-message", node: s.node, text: String(event.text ?? "").slice(0, 500) });
    return undefined;
  });
  pi.on("tool_result", async (event: any, ctx: any) => {
    if (!event.isError) return undefined;
    const s = readRunState(ctx.cwd);
    if (s) {
      const out = (event.content ?? []).map((c: any) => (c?.type === "text" ? c.text : "")).join(" ");
      logEvent(ctx.cwd, s.runId, "intervention", { kind: "tool-error", node: s.node, tool: event.toolName, text: out.slice(0, 300) });
    }
    return undefined;
  });
  pi.on("agent_settled", async (event: any, ctx: any) => {
    if (!event.aborted) return;
    const s = readRunState(ctx.cwd);
    if (s) logEvent(ctx.cwd, s.runId, "intervention", { kind: "aborted", node: s.node });
  });

  registerGraphEditTools(pi);
  registerReferenceTool(pi);
  registerNodeDoneTool(pi);
  registerGraphCommand(pi);
  registerSettle(pi);
}
