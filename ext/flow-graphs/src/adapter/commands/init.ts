/** `/graph init`: install the seed graph and record its approval, so it can run immediately. */
import { installSeed } from "../../core/init.ts";

export async function initCommand(_pi: unknown, project: string, ctx: any) {
  const yes = await ctx.ui.confirm(
    "Install seed graph?",
    "Writes the seed graph (plan→approval→implement loop, with a pick-item code node) into .pi/graph/nodes/ and records its approval. Refuses if a graph layer already exists.",
  );
  if (!yes) return void ctx.ui.notify("graph: init cancelled.", "info");
  const r = installSeed(project);
  if (!r.ok) return void ctx.ui.notify(`graph: ${r.error}`, "warning");
  return void ctx.ui.notify(`graph: seed graph installed and approved (${r.files.join(", ")}). /graph run to start.`, "info");
}
