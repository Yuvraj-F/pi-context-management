/**
 * Argument completion for `/flow`. pi passes everything typed after `/flow ` and replaces ALL of it with the chosen item's
 * `value`, so every value is the full argument text (`open <slug>`), and words that take an argument end in a space.
 *   first word    plan · list · open · continue · done · off
 *   `open <typed>`  the efforts in work/ (from listEfforts), with "done/total items · status" as the description
 */
import { listEfforts } from "./efforts.ts";

export interface Completion {
  value: string;
  label: string;
  description?: string;
}

const WORDS: Array<[word: string, takesArg: boolean, description: string]> = [
  ["plan", true, "start a planned effort: /flow plan <goal>"],
  ["list", false, "list efforts"],
  ["open", true, "switch to or adopt an effort (parks the current one)"],
  ["continue", false, "resume the effort in progress"],
  ["done", false, "complete a finished effort"],
  ["off", false, "stop the flow (files stay)"],
];

export function flowCompletions(prefix: string, cwd: string): Completion[] | null {
  const open = /^open\s+(\S*)$/.exec(prefix);
  if (open) {
    const hits = listEfforts(cwd).filter((e) => e.slug.startsWith(open[1]!));
    return hits.length ? hits.map((e) => ({ value: `open ${e.slug}`, label: e.slug, description: `${e.done}/${e.items} items · ${e.status}` })) : null;
  }
  if (/\s/.test(prefix)) return null; // `plan <goal>` is free text; nothing after a finished word
  const hits = WORDS.filter(([w]) => w.startsWith(prefix)).map(([w, takesArg, description]) => ({ value: takesArg ? `${w} ` : w, label: w, description }));
  return hits.length ? hits : null;
}
