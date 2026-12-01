# bash-guard

Global pi extension: blocks `bash` tool calls that match a list of bad patterns, and tells the model why. First entry:
`find /` (also `find ~`, `find /home`, `find $HOME`), plus `ls -R`, `du`, `tree` and recursive `grep`/`rg` on those roots.

- Defaults: `guard.ts` (`DEFAULTS`). Your additions: `~/.pi/agent/bash-guard.json`, a list of `{id, regex, reason}`.
  Same `id` replaces a default; `"disabled": true` turns one off.
- Each command is split on `; && || |` and newline; every part is tested against each regex (JS syntax).
- `/guard` list · `/guard add <regex> -- <reason>` · `/guard rm <id>` · `/guard off <default-id>`. (tab-completes subcommands and ids)
- Known limit: a pattern can also match inside quoted arguments (`echo find /`).
- Install (once per machine): `bash ext/bash-guard/install.sh`, then restart pi. Test: `node --test ext/bash-guard/test/*.test.ts`.
