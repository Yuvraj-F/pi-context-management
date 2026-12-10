/** node_done: how an LLM node exits. Validated here; the chosen exit is stashed (pending-exit.json)
 * and applied at the settle boundary (src/settle.ts). */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { graphDir, loadGraph } from "../../core/loader.ts";
import { checkOutput, nodeOf, type RunState } from "../../core/engine.ts";
import { missingRequiredFor, recordArtifacts } from "../../core/artifacts.ts";
import { entriesSince, lastTurnText, sessionRef, type EntryLike } from "../../core/capture.ts";
import { readRunState, writeRunState, text, openRun, writePending } from "../runtime.ts";
import type { NodeTrace } from "../../core/types.ts";

export function registerNodeDoneTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "node_done",
    label: "Node Done",
    description:
      "Report the current graph node complete. output must be one of the node's declared outputs (named in your instructions); summary is 1-3 lines on what the node produced.",
    parameters: {
      type: "object",
      properties: {
        output: { type: "string", description: "Which of the node's declared outputs you leave by (or the reserved escapes \"ask\" / \"choose\")." },
        summary: { type: "string", description: "What the node produced, 1-3 lines. For \"ask\"/\"choose\": the question." },
        options: { type: "array", items: { type: "string" }, description: "choose only: the options the user picks from." },
        artifacts: { type: "object", description: "Artifacts this node produces, by bare name (e.g. {\"items\": [...]}) — only names the node declares in `produces`, plus `response` (defaults to your last answer text). Needed when your instructions list produced artifacts." },
      },
      required: ["output", "summary"],
    },
    executionMode: "sequential",
    async execute(_id: string, params: any, _s: unknown, _u: unknown, ctx: { cwd: string }) {
      const loaded = loadGraph(graphDir(ctx.cwd));
      const state = readRunState(ctx.cwd);
      if (!loaded.ok || !state) return text("No graph run is in progress.", { isError: true });
      const node = nodeOf(loaded.graph, state.node);
      if (!node || node.type !== "llm") return text("node_done is only valid while an LLM node of the graph is current.", { isError: true });
      const summary = String(params?.summary ?? "").trim();
      if (!summary) return text("node_done requires a non-empty `summary`.", { isError: true });
      const output = String(params?.output ?? "");
      // "ask" is the reserved universal escape: valid from any node, intercepted at the settle
      // boundary (the user is asked; their answer is injected back into this same node)
      if (output !== "ask" && output !== "choose") {
        const bad = checkOutput(node, output);
        if (bad) return text(`Not recorded: ${bad}. Call node_done again with a declared output (or "ask"/"choose" to involve the user).`, { isError: true });
      }
      const rawArtifacts = params?.artifacts;
      if (rawArtifacts != null && (typeof rawArtifacts !== "object" || Array.isArray(rawArtifacts))) return text("Not recorded: `artifacts` must be an object of name → value.", { isError: true });
      let nextState: RunState = state;
      let written: NonNullable<NodeTrace["artifactsOut"]> = {};
      const sm = (ctx as any).sessionManager;
      const entries: EntryLike[] = output === "ask" || output === "choose" ? [] : (sm?.getEntries?.() ?? []);
      const startLeaf = state.nodeStartLeaf; // undefined = not recorded (e.g. pi reloaded mid-run): never guess a span
      if (output !== "ask" && output !== "choose") {
        const span = startLeaf === undefined ? [] : entriesSince(entries, startLeaf);
        const values: Record<string, unknown> = { response: lastTurnText(span) ?? summary, ...(rawArtifacts as Record<string, unknown> | undefined) };
        const rec = recordArtifacts(state, node, values);
        if (!rec.ok) return text(`Not recorded: ${rec.error}. Call node_done again with valid artifacts.`, { isError: true });
        const lacking = missingRequiredFor(loaded.graph, node.name, output, rec.state);
        if (lacking.length) return text(`Not recorded: exiting "${output}" leads to a node that needs missing artifact(s): ${lacking.join(", ")}. Provide them via node_done's artifacts parameter (bare names, e.g. "items" for "plan.items"), or exit another way.`, { isError: true });
        nextState = rec.state;
        written = rec.written;
      }
      const options = Array.isArray(params?.options) ? (params.options as unknown[]).map((o) => String(o)).filter((o) => o.trim()) : [];
      // stash the chosen exit; agent_before_settle applies it (the run ends after this tool call)
      const run = openRun(ctx.cwd);
      const t = run.trace.find((x) => x.node === node.name && !x.exitedAt);
      if (t) {
        t.output = String(params.output);
        t.exitedAt = new Date().toISOString();
        t.summary = summary.slice(0, 500);
        if (Object.keys(written).length) t.artifactsOut = written;
        if (output !== "ask" && output !== "choose" && startLeaf !== undefined) t.session = sessionRef(sm?.getSessionFile?.() ?? "", entries, startLeaf);
      }
      writeRunState(ctx.cwd, { ...nextState, lastLabel: `pending:${params.output}` } as RunState);
      writePending(ctx.cwd, { output: String(params.output), summary: summary.slice(0, 500), options });
      return text("Recorded. The run ends now; the graph advances on its own.", { terminate: true });
    },
  } as any);
}
