#!/usr/bin/env node
// Usage: node summarize.mjs [label ...]  (default: all results/*.jsonl) -> markdown table per label x case
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = join(dirname(fileURLToPath(import.meta.url)), 'results');
const labels = process.argv.length > 2 ? process.argv.slice(2) : readdirSync(dir).filter(f => f.endsWith('.jsonl')).map(f => f.slice(0, -6));
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
console.log('| label | case | n | pass | secs avg/max | think chars avg/max | tools avg | tok/s |\n|---|---|---|---|---|---|---|---|');
for (const l of labels) {
  const rs = readFileSync(join(dir, l + '.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  for (const c of [...new Set(rs.map(r => r.case))]) {
    const g = rs.filter(r => r.case === c);
    console.log(`| ${l} | ${c} | ${g.length} | ${g.filter(r => r.pass).length}/${g.length} | ${avg(g.map(r => r.secs)).toFixed(0)}/${Math.max(...g.map(r => r.secs)).toFixed(0)} | ${avg(g.map(r => r.thinkChars)).toFixed(0)}/${Math.max(...g.map(r => r.thinkChars))} | ${avg(g.map(r => r.tools)).toFixed(1)} | ${(avg(g.map(r => r.outTok)) / avg(g.map(r => r.secs))).toFixed(1)} |`);
  }
}
