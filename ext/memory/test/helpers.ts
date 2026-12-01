/** Test helpers: temp project dirs (inside the repo — see AGENTS.md sandbox) and a fake pi API. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TMP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".tmp");

/** Fresh empty project dir under ext/memory/test/.tmp (gitignored). */
export function tmpProject(): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  return mkdtempSync(join(TMP_ROOT, "p-"));
}

/** Write files (relative to `root`) creating parent dirs. */
export function put(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text);
  }
}

type Handler = (event: any, ctx: any) => any;

/** Minimal stand-in for ExtensionAPI: records hooks, commands, tools and sent messages. */
export function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const commands = new Map<string, any>();
  const tools = new Map<string, any>();
  const sent: any[] = [];
  const entries: any[] = [];
  const sentUser: string[] = [];
  let active: string[] = ["read", "bash", "edit", "write"];
  const pi = {
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => void (active = [...names]),
    on: (name: string, h: Handler) => void (handlers.get(name) ?? handlers.set(name, []).get(name)!).push(h),
    registerCommand: (name: string, def: any) => void commands.set(name, def),
    registerTool: (def: any) => void tools.set(def.name, def),
    sendMessage: (m: any) => void sent.push(m),
    sendUserMessage: (t: string) => void sentUser.push(t),
    appendEntry: (type: string, data: any) => void entries.push({ type, data }),
  };
  const fire = async (name: string, event: any, ctx: any) => {
    let last: any;
    for (const h of handlers.get(name) ?? []) last = (await h(event, ctx)) ?? last;
    return last;
  };
  return { pi: pi as any, handlers, commands, tools, sent, sentUser, entries, fire, active: () => active };
}

export const GOOD_TASK = (status: string, updated: string, extra = "") =>
  `---\nstatus: ${status}\nupdated: ${updated}\n${extra}---\n# a task\n\n## State\n- x\n`;
