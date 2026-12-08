/** /graph init: install the seed graph as the first (approved) graph. Refuses to clobber an existing layer. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { graphDir, recordsDir } from "./loader.ts";
import { approve } from "./records.ts";
import { seedGraph, seedNodeFiles } from "./seed.ts";

export type InitResult = { ok: true; files: string[] } | { ok: false; error: string };

export function installSeed(project: string): InitResult {
  const gdir = graphDir(project);
  if (existsSync(gdir)) return { ok: false, error: `graph layer already exists at ${gdir} — /graph init refuses to overwrite it` };
  const files = ["graph.json", ...Object.keys(seedNodeFiles)];
  mkdirSync(gdir, { recursive: true });
  writeFileSync(join(gdir, "graph.json"), `${JSON.stringify(seedGraph(), null, 2)}\n`);
  for (const [name, content] of Object.entries(seedNodeFiles)) writeFileSync(join(gdir, name), content);
  approve(gdir, recordsDir(project), seedGraph());
  // harness state the agent must not commit: it changes on every node
  writeFileSync(join(recordsDir(project), ".gitignore"), "run-state.json\npending-exit.json\n");
  return { ok: true, files };
}
