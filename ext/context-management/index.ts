/**
 * context-management — memory + thinker as one extension. It owns no logic: it
 * calls the two standalone extension factories, so each keeps working (and being
 * tested) on its own and nothing is duplicated.
 *
 *   ../memory  project memory: rules + index in the prompt, memory_* tools, lock-down   (/memory)
 *   ../think   after each run only the final answer stays in the model's context        (/think)
 *
 * Link only this folder into ~/.pi/agent/extensions (see install.sh), never together
 * with ../memory or ../think — they would register twice.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import memory from "../memory/index.ts";
import think from "../think/index.ts";

export default function (pi: ExtensionAPI) {
  memory(pi);
  think(pi);
}
