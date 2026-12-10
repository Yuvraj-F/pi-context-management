/** The /graph command runner (validators pattern): common work — registration, project/ctx wiring and
 * dispatch — lives here once; each subcommand is one file in src/commands/ collected by that index. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { commands } from "./commands/index.ts";

export function registerGraphCommand(pi: ExtensionAPI) {
  pi.registerCommand("graph", {
    description: "Graph: `/graph` status, `/graph init` (install + approve the seed graph), `/graph run` (approved graphs only), `/graph stop`, `/graph resume` (continue a stopped run).",
    handler: (args: string, ctx: any) => {
      const sub = args.trim();
      const project = ctx.cwd;
      const cmd = commands[sub] ?? commands.status; // unknown text falls back to status
      return cmd(pi, project, ctx);
    },
  });
}
