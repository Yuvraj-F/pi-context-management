#!/usr/bin/env node
// Usage: node run.mjs --label L [--cases a,b] [--n 3] [--agents file] [--ext path,path] [--thinking lvl] [--timeout 300]
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, appendFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES } from './cases.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => x.startsWith('--') ? [...a, [x.slice(2), arr[i + 1]]] : a, []));
const label = args.label || 'baseline';
const n = +(args.n || 3);
const only = args.cases ? args.cases.split(',') : Object.keys(CASES);
const timeout = +(args.timeout || 300) * 1000;
const MODEL = 'HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF:Q2_K_P';
mkdirSync(join(here, 'results'), { recursive: true });
const out = join(here, 'results', `${label}.jsonl`);

function repetition(text) {
  const w = text.toLowerCase().replace(/[^a-z0-9_ ]+/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length < 40) return 0;
  const seen = new Set(); let dup = 0, tot = 0;
  for (let i = 0; i + 8 <= w.length; i++) { const g = w.slice(i, i + 8).join(' '); tot++; if (seen.has(g)) dup++; else seen.add(g); }
  return +(dup / tot).toFixed(3);
}
const sh = (cmd, cwd) => spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });

for (const name of only) for (let r = 0; r < n; r++) {
  const c = CASES[name];
  const dir = join(root, 'scratch', `eval-${label}-${name}-${r}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(join(here, 'fixture'), dir, { recursive: true });
  if (c.setup) c.setup(dir);
  if (args.agents) cpSync(resolve(args.agents), join(dir, 'AGENTS.md'));
  if (args.memory) { spawnSync('pi', ['-p','-ne','-e',resolve(root,'ext/memory/index.ts'),'/memory init'], { cwd: dir, encoding: 'utf8' }); }
  sh('git init -q && git add -A && git -c user.email=e@e -c user.name=e commit -qm base', dir);
  const cmd = ['pi', '-p', '-ne', '-e', 'builtin:llama.cpp'];
  const exts = (args.ext ? args.ext.split(',') : []); if (args.memory) exts.push('ext/memory/index.ts');
  for (const e of exts) cmd.push('-e', resolve(root, e));
  cmd.push('--provider', 'llama.cpp', '--model', MODEL, '--tools', 'read,edit,write,bash,grep,find,ls', '--session-dir', './sess');
  if (args.thinking) cmd.push('--thinking', args.thinking);
  cmd.push(c.prompt);
  const t0 = Date.now();
  const p = spawnSync(cmd[0], cmd.slice(1), { cwd: dir, encoding: 'utf8', timeout, env: { ...process.env, EVAL_ALLOW: (c.allow || []).join(',') } });
  const secs = +((Date.now() - t0) / 1000).toFixed(1);
  // parse session
  let think = '', maxThink = 0, calls = [], turns = 0, finalText = '', outTok = 0;
  const sd = join(dir, 'sess');
  if (existsSync(sd)) for (const f of readdirSync(sd)) for (const l of readFileSync(join(sd, f), 'utf8').split('\n').filter(Boolean)) {
    const d = JSON.parse(l); const m = d.message; if (!m || m.role !== 'assistant') continue;
    turns++; outTok += m.usage?.output || 0;
    for (const b of m.content || []) {
      if (b.type === 'thinking') { think += b.thinking + '\n'; maxThink = Math.max(maxThink, b.thinking.length); }
      if (b.type === 'toolCall') calls.push({ name: b.name, args: b.arguments });
      if (b.type === 'text') finalText = b.text;
    }
  }
  const diff = sh('git add -A -N && git diff --numstat', dir).stdout.trim().split('\n').filter(Boolean).map(l => l.split('\t')).filter(x => !x[2].startsWith('sess/') && !x[2].startsWith('.pi/'));
  const files = diff.map(x => x[2]);
  const added = diff.reduce((s, x) => s + +x[0], 0), deleted = diff.reduce((s, x) => s + +x[1], 0);
  const m = { label, case: name, run: r, secs, timedOut: p.error?.code === 'ETIMEDOUT', turns, outTok, thinkChars: think.length, maxThink,
    rep: repetition(think), tools: calls.length, toolNames: calls.map(x => x.name).join(','), files: files.join(','), added, deleted, final: finalText.slice(0, 300) };
  Object.assign(m, c.score({ dir, files, added, deleted, calls, finalText, sh }));
  appendFileSync(out, JSON.stringify(m) + '\n');
  console.log(JSON.stringify({ case: name, r, secs, turns, think: m.thinkChars, rep: m.rep, tools: m.tools, files: m.files, add: added, pass: m.pass, why: m.why }));
  if (!args.keep) rmSync(dir, { recursive: true, force: true });
}
