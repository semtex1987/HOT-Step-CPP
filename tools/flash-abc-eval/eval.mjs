#!/usr/bin/env node
// Does Flash LM training move the ABC scores the model writes towards the artist?
//
// For each checkpoint of a Flash LM run (step 0 is the base model), sample scores with the
// engine's score_only render from the dataset songs' captions and lyrics, then compare their
// melody and rhythm features (features.mjs) with the album's own transcriptions and with every
// other scored album's. The transcriptions all come from the same transcriber, so its habits
// are common to every album; "closeness" is how much nearer a score sits to this album than to
// the others (mean distance to the other albums minus distance to this one), so transcriber
// habits cancel. The prompt song's own transcription is left out of the album profile.
//
// Usage (the app or a bare ace-server must be up on --engine):
//   node tools/flash-abc-eval/eval.mjs --dataset <slug> --run <flash LM run folder or name>
//     [--steps 0,1000,2000] [--seeds 2] [--songs holdout|all] [--engine http://localhost:8085]
//     [--limit <songs>] [--out <dir>] [--report-only]
// Samples are cached under <out>/samples/, so a rerun only renders what is missing.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { distance, features, llr, longestShared, meanCI, profile } from './features.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
if (!args.dataset || !args.run) {
  console.error('usage: node tools/flash-abc-eval/eval.mjs --dataset <slug> --run <run folder or name> [--steps 0,1000,2000] [--seeds 2] [--songs holdout|all] [--engine url] [--out dir] [--report-only]');
  process.exit(2);
}
const engine = String(args.engine || 'http://localhost:8085');
const seeds = Number(args.seeds || 2);

// Data paths, as the app resolves them (read-only).
const paths = JSON.parse(execFileSync(process.execPath, [path.join(repo, 'server/node_modules/tsx/dist/cli.mjs'), 'scripts/data-paths.ts'],
  { cwd: path.join(repo, 'server'), encoding: 'utf8' })).children;
const datasets = path.join(paths.training, 'datasets');
const runDir = fs.existsSync(String(args.run)) ? String(args.run) : path.join(paths.adapters, 'flash-lm-adapters', String(args.run));
const out = String(args.out || path.join(runDir, 'abc-eval'));
const run = JSON.parse(fs.readFileSync(path.join(runDir, 'hotstep-run.json'), 'utf8'));
const split = fs.existsSync(path.join(runDir, 'songs.json')) ? JSON.parse(fs.readFileSync(path.join(runDir, 'songs.json'), 'utf8')) : {};

// Every scored album: the target and the contrast set.
const readCorpus = (slug) => {
  const file = path.join(datasets, slug, 'flash-corpus', 'manifest.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((o) => o.abc).flatMap((o) => {
    try { return [{ ...o, f: features(o.abc) }]; } catch { return []; }
  });
};
const target = readCorpus(String(args.dataset));
if (!target.length) throw new Error(`No scored songs in ${args.dataset}'s Flash corpus`);
const others = fs.readdirSync(datasets).filter((d) => d !== args.dataset).map((d) => ({ d, songs: readCorpus(d) })).filter((a) => a.songs.length >= 3);
const otherProfiles = others.map((a) => profile(a.songs.map((s) => s.f)));
const trained = new Set(split.train ?? target.map((s) => s.id));
const evalMode = args.songs || (split.holdout?.length ? 'holdout' : 'all');
const evalSongs = (evalMode === 'holdout' ? target.filter((s) => split.holdout?.includes(s.id)) : target).slice(0, Number(args.limit) || undefined);
if (!evalSongs.length) throw new Error('No songs to evaluate: the run holds none out; pass --songs all');

// Checkpoints: step 0 is the base; by default the base and up to four saved steps, the last included.
const saved = fs.readdirSync(runDir).map((f) => /^adapter-step(\d+)\.safetensors$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
const pick = (n) => [...new Set(Array.from({ length: n }, (_, i) => saved[Math.round((saved.length - 1) * (i + 1) / n)]))];
const steps = args.steps ? String(args.steps).split(',').map(Number) : [0, ...pick(Math.min(4, saved.length))];

async function sample(step, song, seed) {
  const file = path.join(out, 'samples', String(step), `${song.id}-${seed}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  if (args['report-only']) return null;
  const adapter = path.join(runDir, `adapter-step${String(step).padStart(6, '0')}.safetensors`);
  const body = { caption: song.caption, lyrics: song.lyrics, seed, depth: run.recipe?.depth ?? 2, stream: false, lm: run.lm,
    abc: true, score_only: true, ...(step ? { lora: adapter, lora_scale: 1 } : {}) };
  const t0 = Date.now();
  const res = await fetch(`${engine}/flash/synth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const job = await res.json();
  if (!job.job_id) throw new Error(`engine: ${job.error || res.status}`);
  for (;;) {
    const s = await (await fetch(`${engine}/job?id=${job.job_id}`)).json();
    if (s.status === 'done') {
      const row = { step, song: song.id, seed, abc: s.abc || '', plan: { bpm: s.flash_plan?.bpm, key: s.flash_plan?.keyscale, metre: s.flash_plan?.timesignature }, ms: Date.now() - t0 };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(row));
      return row;
    }
    if (s.status === 'failed' || s.status === 'cancelled') throw new Error(`engine job ${s.status}: ${s.error || ''}`);
    await new Promise((r) => setTimeout(r, 400));
  }
}

// One score against the album (without the prompt song) and against the other albums.
const othersPooled = profile(others.flatMap((a) => a.songs.map((s) => s.f)));
function measure(f, songId, self = false) {
  const own = profile(target.filter((s) => s.id !== songId).map((s) => s.f));
  const dOwn = distance(f, own);
  const dOthers = otherProfiles.map((p) => distance(f, p));
  const closeness = dOthers.reduce((a, b) => a + b, 0) / dOthers.length - dOwn;
  const rank = 1 + dOthers.filter((d) => d < dOwn).length;
  // A real transcription is checked against the album's other songs only, which gives the natural
  // amount of shared phrasing within an album to read a checkpoint's copy figure against.
  let copy = 0;
  for (const s of target) if (trained.has(s.id) && !(self && s.id === songId)) for (const v of ['voc', 'ins']) copy = Math.max(copy, longestShared(f.tokens[v], s.f.tokens[v]));
  return { llr: llr(f, own, othersPooled), closeness, rank, copy };
}

const total = steps.length * evalSongs.length * seeds;
console.log(`${args.dataset}: ${target.length} scored songs, ${others.length} contrast albums; evaluating ${evalSongs.length} ${evalMode} song(s) x ${seeds} seed(s) at steps ${steps.join(', ')} (${total} scores)`);
const rows = [];
let done = 0;
for (const step of steps) for (const song of evalSongs) for (let i = 0; i < seeds; i++) {
  const r = await sample(step, song, 1000 + i);
  done++;
  if (!r) continue;
  let m = null;
  try { const f = features(r.abc); if (f.voc || f.ins) m = { ...measure(f, song.id), warnings: f.warnings }; } catch { /* invalid */ }
  rows.push({ step, song: song.id, seed: r.seed, valid: !!m, ...m });
  if (!args['report-only'] && done % 10 === 0) console.log(`  ${done}/${total}`);
}

// References: the real transcriptions measured the same way (what the album itself scores) and a
// featureless average of every album (what a generic score scores).
const real = evalSongs.map((s) => measure(s.f, s.id, true));
const avg = profile([...target, ...others.flatMap((a) => a.songs)].map((s) => s.f));
const generic = measure({ ...avg, tokens: { voc: [], ins: [] } }, '');
const fmt = (c, d = 3) => Number.isFinite(c.mean) ? `${c.mean.toFixed(d)} [${c.lo.toFixed(d)}, ${c.hi.toFixed(d)}]` : '-';
const median = (xs) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[v.length >> 1] : '-'; };
const key = (r) => `${r.song}-${r.seed}`;
const base = new Map(rows.filter((r) => r.step === 0 && r.valid).map((r) => [key(r), r]));
const vsBase = (ok, m) => meanCI(ok.filter((r) => base.has(key(r))).map((r) => r[m] - base.get(key(r))[m]));
const table = [];
for (const step of steps) {
  const rs = rows.filter((r) => r.step === step), ok = rs.filter((r) => r.valid);
  table.push({
    step: step === 0 ? 'base' : step, scores: rs.length, valid: rs.length ? `${Math.round(100 * ok.length / rs.length)}%` : '-',
    llr: fmt(meanCI(ok.map((r) => r.llr))), llrVsBase: step ? fmt(vsBase(ok, 'llr')) : '',
    closeness: fmt(meanCI(ok.map((r) => r.closeness))), closenessVsBase: step ? fmt(vsBase(ok, 'closeness')) : '',
    rank: ok.length ? (ok.reduce((a, r) => a + r.rank, 0) / ok.length).toFixed(2) : '-',
    copy: ok.length ? `${median(ok.map((r) => r.copy))} / ${Math.max(...ok.map((r) => r.copy))}` : '-',
  });
}
table.push({ step: 'real', scores: real.length, valid: '', llr: fmt(meanCI(real.map((r) => r.llr))), llrVsBase: '',
  closeness: fmt(meanCI(real.map((r) => r.closeness))), closenessVsBase: '',
  rank: (real.reduce((a, r) => a + r.rank, 0) / real.length).toFixed(2), copy: `${median(real.map((r) => r.copy))} / ${Math.max(...real.map((r) => r.copy))}` });
table.push({ step: 'generic', scores: '', valid: '', llr: generic.llr.toFixed(3), llrVsBase: '', closeness: generic.closeness.toFixed(3), closenessVsBase: '', rank: String(generic.rank), copy: '' });
console.log(`
llr: log-likelihood ratio per note, this album against the other ${others.length} pooled (higher = more typical of this album).`);
console.log('closeness: mean distance to the other albums minus distance to this one. Both with 95% bootstrap intervals; VsBase pairs each song and seed with the base.');
console.log(`rank: this album's place among ${others.length + 1} by distance (1 = nearest). copy: median / max run of note steps shared with a training transcription.`);
console.log("real: the transcriptions themselves (copy against the album's other songs). generic: an average of every album, so a score that only got blander would drift towards it.");
console.table(table);
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ dataset: args.dataset, run: path.basename(runDir), evalMode, seeds, steps, table, rows }, null, 1));
console.log(`report: ${path.join(out, 'report.json')}`);
