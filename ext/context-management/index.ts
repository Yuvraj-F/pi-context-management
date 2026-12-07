/**
 * context-management — memory + thinker + workspace as one extension. It owns no feature
 * logic: it calls the three standalone extension factories (so each keeps working, and
 * being tested, on its own) and adds one router command over them.
 *
 *   ../memory     project memory: rules + index in the prompt, memory_* tools, lock-down   (/memory)
 *   ../think      after each run only the final answer stays in the model's context        (/think)
 *   ../workspace  sandbox (no writes outside the project) + README injection and lint      (/workspace)
 *   ../flow       code-driven workflow: stages, gates, plan tools, user questions          (/flow)
 *
 * Router: `/context-management` (alias `/cm`):
 *   (none)|status      combined status of all three
 *   init               memory init + think on (workspace needs no init)
 *   lock | unlock      restore / lift the memory lock-down and the workspace sandbox (persisted in .pi/workspace/)
 *   memory|think|workspace|flow|backlog <args>   forwarded to that command, e.g. `/cm think on`, `/cm flow plan <goal>`
 * The parts' own commands keep working. Link only this folder (see install.sh), never together
 * with ../memory, ../think or ../workspace — they would register twice.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import memory from "../memory/index.ts";
import think from "../think/index.ts";
import flow from "../flow/index.ts";
import workspace from "../workspace/index.ts";

const USAGE = [
  "Usage: /cm [status | init | lock | unlock | <part> <args>]",
  "  status            combined status (default)",
  "  init              memory init + think on",
  "  lock | unlock     restore / lift the memory lock-down and workspace sandbox (persisted)",
  "  memory <args>     /memory ... (init, on, off, lock, unlock, migrate [dry])",
  "  think <args>      /think ... (on, off)",
  "  workspace <args>  /workspace ... (lock, unlock)",
  "  flow <args>       /flow ... (plan <goal>, continue, off)",
  "  backlog           /backlog",
].join("\n");

export default function (pi: ExtensionAPI) {
  // Capture each part's commands as they register so the router can forward to them.
  const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> | void; getArgumentCompletions?: (prefix: string) => any }>();
  const proxied: any = new Proxy(pi as any, {
    get(target, prop) {
      if (prop === "registerCommand") {
        return (name: string, def: any) => {
          commands.set(name, def);
          return target.registerCommand(name, def);
        };
      }
      const v = target[prop];
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  // Order matters: boundary handlers (turn_end, agent_before_settle) run in registration order. The thinker collapses a run
  // only when no earlier handler asked for a continuation, so memory and workspace (their end-of-run checkpoint and README
  // note) register first and the agent still has its tool calls in context while it answers them.
  memory(proxied);
  workspace(proxied);
  think(proxied);
  flow(proxied);

  /** Run commands with their notifications captured, so several parts can be reported as one message. */
  const collect = async (calls: Array<[string, string]>, ctx: any): Promise<string[]> => {
    const out: string[] = [];
    const quiet = Object.create(ctx, { ui: { value: Object.create(ctx.ui, { notify: { value: (t: string) => void out.push(t) } }) } });
    for (const [name, args] of calls) await commands.get(name)?.handler(args, quiet);
    return out;
  };

  const PARTS = ["memory", "think", "workspace", "flow", "backlog"];
  const cmWords: Array<[string, string]> = [["status", "combined status"], ["init", "memory init + think on"], ["lock", "restore memory lock-down and sandbox"], ["unlock", "lift them (persisted)"], ["memory", "/memory ..."], ["think", "/think ..."], ["workspace", "/workspace ..."], ["flow", "/flow ..."], ["backlog", "/backlog"]];
  /** First word: the router's own list. After a part name: that part's completions, re-prefixed (pi replaces the whole argument text). */
  const completions = async (prefix: string) => {
    const m = /^(\S+)\s(.*)$/s.exec(prefix);
    if (m) {
      if (!PARTS.includes(m[1]!)) return null;
      const inner = await commands.get(m[1]!)?.getArgumentCompletions?.(m[2]!);
      return inner?.length ? inner.map((i: any) => ({ ...i, value: `${m[1]} ${i.value}` })) : null;
    }
    const hits = cmWords.filter(([w]) => w.startsWith(prefix)).map(([w, d]) => ({ value: PARTS.includes(w) && w !== "backlog" ? `${w} ` : w, label: w, description: d }));
    return hits.length ? hits : null;
  };

  const router = {
    getArgumentCompletions: completions,
    description: "Context management: `/cm` status · `init` · `lock`/`unlock` · `memory|think|workspace|flow <args>` (e.g. `/cm think on`, `/cm flow plan <goal>`).",
    handler: async (args: string, ctx: any) => {
      const [sub = "", ...rest] = (args ?? "").trim().split(/\s+/);
      const tail = rest.join(" ");
      if (sub === "" || sub === "status") {
        ctx.ui.notify((await collect([["memory", ""], ["think", ""], ["workspace", ""], ["flow", ""]], ctx)).join("\n\n"), "info");
      } else if (sub === "init") {
        const out = await collect([["memory", "init"], ["think", "on"]], ctx);
        ctx.ui.notify([...out, "workspace: nothing to initialise — the sandbox is always on; add a root README.md to have it injected."].join("\n"), "info");
      } else if (sub === "lock" || sub === "unlock") {
        ctx.ui.notify((await collect([["memory", sub], ["workspace", sub]], ctx)).join("\n"), "info");
      } else if (["memory", "think", "workspace", "flow", "backlog"].includes(sub)) {
        await commands.get(sub)?.handler(tail, ctx);
      } else {
        ctx.ui.notify(USAGE, "warning");
      }
    },
  };
  pi.registerCommand("context-management", router);
  pi.registerCommand("cm", router);
}
