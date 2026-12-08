/**
 * Argument completion for `/flow`. pi passes everything typed after `/flow ` and replaces ALL of it with the chosen item's
 * `value`, so every value is the full argument text (`open <slug>`), and words that take an argument end in a space.
 *   first word    plan · continue · off
 */
export interface Completion {
  value: string;
  label: string;
  description?: string;
}

const WORDS: Array<[word: string, takesArg: boolean, description: string]> = [
  ["plan", true, "start a planned effort: /flow plan <goal>"],
  ["continue", false, "resume the effort in progress"],
  ["off", false, "stop the flow (files stay)"],
];

export function flowCompletions(prefix: string, cwd: string): Completion[] | null {
  void cwd;
  if (/\s/.test(prefix)) return null; // `plan <goal>` is free text; nothing after a finished word
  const hits = WORDS.filter(([w]) => w.startsWith(prefix)).map(([w, takesArg, description]) => ({ value: takesArg ? `${w} ` : w, label: w, description }));
  return hits.length ? hits : null;
}
