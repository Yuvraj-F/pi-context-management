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

export default function (pi: ExtensionAPI) {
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
