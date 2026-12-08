/**
 * flow-graphs — the workflow as a validated, agent-editable graph (replaces flow's hardcoded topology).
 *
 * Layers:
 *   framework (src/*.ts)   pure modules: types, loader, validators, scan, records — no ExtensionAPI imports, tested with fakes
 *   adapter (index.ts)     pi wiring: commands, hooks, node wrapper, dialogs
 *   editable layer         <project>/.pi/graph-nodes/  — graph file + node code; agent-writable, never auto-loaded by pi
 *   records                <project>/.pi/graph-records/ — attempt records (SIM fields) + approved-content hashes
 *
 * Safety model: everything in .pi/graph-nodes/ is agent-writable, so validation runs on LOAD (not only on edit) and the
 * loader refuses files whose content hash differs from the hashes recorded at approval time.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { graphDir, recordsDir, loadGraph } from "./src/loader.ts";
import { changed, graphPathReason, guardActive, guardDirs, restore, snap, type Snap } from "./src/guard.ts";

export default function (pi: ExtensionAPI) {
  // Effects-based guard on the editable layer (see src/guard.ts): direct write/edit blocked,
  // bash mutations snapshot-and-restored. Active only once .pi/graph-nodes/ exists.
  const pendingSnaps = new Map<string, Snap[]>(); // toolCallId -> snapshot of the guarded dirs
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
  pi.registerCommand("graph", {
    description: "Graph: `/graph` status — the loaded graph, validation issues, approval-hash state.",
    handler: async (_args, ctx) => {
      const r = loadGraph(graphDir(ctx.cwd));
      if (!r.ok) return void ctx.ui.notify(`graph: ${r.error}`, "warning");
      const errs = r.issues.filter((i) => i.severity === "error");
      ctx.ui.notify(
        [
          `graph: ${r.graph.name} — start=${r.graph.start}, ${r.graph.nodes.length} nodes, ${r.graph.edges.length} edges`,
          errs.length ? `INVALID (${errs.length} errors): ${errs.map((i) => i.message).join("; ")}` : "valid",
          r.hashState === "approved" ? "hashes match the approved record" : r.hashState === "unapproved" ? "CHANGES SINCE APPROVAL — nodes will not run until re-approved" : "no approval recorded yet",
          `(editable layer: ${graphDir(ctx.cwd)}, records: ${recordsDir(ctx.cwd)})`,
        ].join("\n"),
        errs.length || r.hashState !== "approved" ? "warning" : "info",
      );
    },
  });
}
