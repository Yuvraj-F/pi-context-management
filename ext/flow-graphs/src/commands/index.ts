/** Registry of /graph subcommands (the validators pattern: one file per command, this index collects them).
 * A command is `(pi, project, ctx) => void | Promise<void>`; the runner in src/commands.ts does the shared
 * work (dispatch, project/ctx wiring) once. Adding a subcommand = one file + one line here. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runCommand } from "./run.ts";
import { initCommand } from "./init.ts";
import { stopCommand } from "./stop.ts";
import { resumeCommand } from "./resume.ts";
import { statusCommand } from "./status.ts";

export type GraphCommand = (pi: ExtensionAPI, project: string, ctx: any) => void | Promise<void>;

export const commands: Record<string, GraphCommand> = {
  run: runCommand,
  init: initCommand,
  stop: stopCommand,
  resume: resumeCommand,
  status: statusCommand, // also the default (no subcommand)
};
