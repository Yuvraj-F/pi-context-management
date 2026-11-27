/**
 * On/off state. Memory is active for a project when its store exists, has the
 * current layout, and carries no `.off` marker. Inactive memory is fully inert:
 * no index in the prompt, no memory_* tools, no guard, no lint.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OFF_NAME } from "./constants.ts";
import { isLegacyLayout, storeRootOf } from "./store.ts";
import type { Inactive } from "./status.ts";

/** null = active; otherwise the reason memory is inert. */
export function inactiveReason(cwd: string): Inactive | null {
  const root = storeRootOf(cwd);
  if (!existsSync(root)) return "no-store";
  if (existsSync(join(root, OFF_NAME))) return "off";
  if (isLegacyLayout(root)) return "legacy";
  return null;
}

export function setOff(cwd: string, off: boolean): void {
  const marker = join(storeRootOf(cwd), OFF_NAME);
  if (off) writeFileSync(marker, "");
  else rmSync(marker, { force: true });
}
