/**
 * bash-guard — global extension: blocks bash commands matching a list of bad patterns (e.g. `find /`).
 * Defaults in guard.ts; user additions in ~/.pi/agent/bash-guard.json. `/guard` lists/adds/removes. See README.md.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { check, configPath, DEFAULTS, completions, effective, loadUser, saveUser } from "./guard.ts";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", (event) => {
    try {
      if (event.toolName !== "bash") return;
      const cmd = (event.input as { command?: unknown })?.command;
      if (typeof cmd !== "string") return;
      const reason = check(cmd, effective(loadUser()));
      if (reason) return { block: true, reason };
    } catch {
      // guard must never break a tool call
    }
  });

  pi.registerCommand("guard", {
    description: "bash-guard: /guard [list] | add <regex> -- <reason> | rm <id> | off <default-id>",
    getArgumentCompletions: (prefix: string) => completions(prefix, loadUser()),
    handler: async (args, ctx) => {
      const say = (m: string) => ctx.ui.notify(m, "info");
      const [sub = "list", ...rest] = (args ?? "").trim().split(/\s+/);
      const arg = rest.join(" ");
      const user = loadUser();
      if (sub === "list" || sub === "") {
        say(effective(user).map((p) => `${p.id}${DEFAULTS.some((d) => d.id === p.id) ? "" : " (user)"}: ${p.regex}`).join("\n") + `\nconfig: ${configPath()}`);
      } else if (sub === "add") {
        const [regex, ...r] = arg.split(/\s+--\s+/);
        const reason = r.join(" -- ").trim();
        if (!regex?.trim() || !reason) return say("usage: /guard add <regex> -- <reason>");
        try { new RegExp(regex.trim()); } catch (e) { return say(`invalid regex: ${(e as Error).message}`); }
        let n = 1;
        while (user.some((p) => p.id === `user-${n}`)) n++;
        saveUser([...user, { id: `user-${n}`, regex: regex.trim(), reason }]);
        say(`added user-${n}`);
      } else if (sub === "rm") {
        if (DEFAULTS.some((d) => d.id === arg)) return say(`${arg} is a default; use /guard off ${arg}`);
        if (!user.some((p) => p.id === arg)) return say(`no user pattern '${arg}'`);
        saveUser(user.filter((p) => p.id !== arg));
        say(`removed ${arg}`);
      } else if (sub === "off") {
        const d = DEFAULTS.find((x) => x.id === arg);
        if (!d) return say(`no default '${arg}'`);
        saveUser([...user.filter((p) => p.id !== arg), { ...d, disabled: true }]);
        say(`disabled ${arg} (/guard rm ${arg} is not needed; edit the json to re-enable)`);
      } else say("usage: /guard [list] | add <regex> -- <reason> | rm <id> | off <default-id>");
    },
  });
}
