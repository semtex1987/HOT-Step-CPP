#!/usr/bin/env node
// Does Flash LM training move the plans and ABC scores the model writes towards the artist?
//
// For each checkpoint of a Flash LM run (step 0 is the base model), sample plans and scores with
// the engine's score_only render from the dataset songs' captions and lyrics, then compare the
// scores' melody, rhythm and chord features (features.mjs) with the album's own transcriptions
// and with every other artist's album in the contrast set (contrast.mjs). The transcriptions all
// come from the same transcriber, so its habits are common to every album and the measures are
// relative: a score has to sit nearer this album than the others. The prompt song's own
// transcription is left out of the album profile. The plan is checked against the prompt song's
// own tempo, key mode and metre.
//
// Usage (an ace-server with score_only must be up on --engine):
//   node tools/flash-abc-eval/eval.mjs --dataset <slug> --run <flash LM run folder or name>
//     [--steps 0,1000,2000|all] [--seeds 2] [--songs holdout|all] [--given-plan] [--limit <songs>]
//     [--engine http://localhost:8085] [--contrast <file>] [--corpus <flash-corpus dir>]
//     [--out <dir>] [--report-only]
// --given-plan hands the engine each prompt song's real tempo, key, metre and duration, so the
// score is measured on its own, apart from the plan. Samples are cached under <out>, so a rerun
// only renders what is missing.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MELODY, distance, features, llr, longestShared, meanCI, profile } from './features.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
if (!args.dataset || !args.run) {
  console.error('usage: node tools/flash-abc-eval/eval.mjs --dataset <slug> --run <run folder or name> [--steps 0,1000|all] [--seeds 2] [--songs holdout|all] [--given-plan] [--engine url] [--contrast file] [--corpus dir] [--out dir] [--report-only]');
  process.exit(2);
}
const engine = String(args.engine || 'http://localhost:8085');
const seeds = Number(args.seeds || 2);
const given = !!args['given-plan'];

let paths;
const dataPaths = () => (paths ??= JSON.parse(execFileSync(process.execPath, [path.join(repo, 'server/node_modules/tsx/dist/cli.mjs'), 'scripts/data-paths.ts'],
  { cwd: path.join(repo, 'server'), encoding: 'utf8' })).children);
const runDir = fs.existsSync(String(args.run)) ? String(args.run) : path.join(dataPaths().adapters, 'flash-lm-adapters', String(args.run));
const out = String(args.out || path.join(runDir, 'abc-eval'));
const run = JSON.parse(fs.readFileSync(path.join(runDir, 'hotstep-run.json'), 'utf8'));
const split = fs.existsSync(path.join(runDir, 'songs.json')) ? JSON.parse(fs.readFileSync(path.join(runDir, 'songs.json'), 'utf8')) : {};

// The album and the contrast set (every other artist's album).
const corpus = String(args.corpus || path.join(dataPaths().training, 'datasets', String(args.dataset), 'flash-corpus'));
const target = fs.readFileSync(path.join(corpus, 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((o) => o.abc)
  .flatMap((o) => { try { return [{ ...o, f: features(o.abc) }]; } catch { return []; } });
if (!target.length) throw new Error(`No scored songs in ${corpus}`);
const contrast = JSON.parse(fs.readFileSync(String(args.contrast || path.join(dataPaths().training, 'flash-abc-contrast.json')), 'utf8')).albums;
const self = contrast.find((a) => a.slug === args.dataset);
const artist = self?.artist ?? String(args.dataset).split('_')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
const others = contrast.filter((a) => a.artist !== artist && a.slug !== args.dataset);
const otherProfiles = others.map((a) => profile(a.songs));
const othersPooled = profile(others.flatMap((a) => a.songs));
const trained = new Set(split.train ?? target.map((s) => s.id));
const evalMode = args.songs || (split.holdout?.length ? 'holdout' : 'all');
const evalSongs = (evalMode === 'holdout' ? target.filter((s) => split.holdout?.includes(s.id)) : target).slice(0, Number(args.limit) || undefined);
if (!evalSongs.length) throw new Error('No songs to evaluate: the run holds none out; pass --songs all');

// Checkpoints: step 0 is the base; by default the base and up to four saved steps, the last included.
const saved = fs.readdirSync(runDir).map((f) => /^adapter-step(\d+)\.safetensors$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
const pick = (n) => [...new Set(Array.from({ length: n }, (_, i) => saved[Math.round((saved.length - 1) * (i + 1) / n)]))];
const steps = args.steps === 'all' ? [0, ...saved] : args.steps ? String(args.steps).split(',').map(Number) : [0, ...pick(Math.min(4, saved.length))];

// The engine may restart under a long evaluation: retry a refused or reset connection for a while.
async function call(url, init) {
  for (let i = 0; ; i++) {
    try { return await (await fetch(url, init)).json(); } catch (err) {
      if (i >= 60) throw err;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

async function sample(step, song, seed) {
  const file = path.join(out, given ? 'samples-given' : 'samples', String(step), `${song.id}-${seed}.json`);
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  if (args['report-only']) return null;
  const adapter = path.join(runDir, `adapter-step${String(step).padStart(6, '0')}.safetensors`);
  const plan = given ? { ...(+song.plan_bpm > 0 ? { bpm: +song.plan_bpm } : {}), ...(song.plan_key ? { keyscale: song.plan_key } : {}),
    ...(song.plan_timesig ? { timesignature: String(song.plan_timesig) } : {}), ...(song.plan_duration > 0 ? { duration: song.plan_duration } : {}) } : {};
  const body = { caption: song.caption, lyrics: song.lyrics, seed, depth: run.recipe?.depth ?? 2, stream: false, lm: run.lm,
    abc: true, score_only: true, ...plan, ...(step ? { lora: adapter, lora_scale: 1 } : {}) };
  const t0 = Date.now();
  for (let attempt = 0; ; attempt++) {
    const job = await call(`${engine}/flash/synth`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!job.job_id) throw new Error(`engine: ${job.error || 'no job'}`);
    let s;
    do { await new Promise((r) => setTimeout(r, 400)); s = await call(`${engine}/job?id=${job.job_id}`); } while (s.status === 'running' || s.status === 'queued');
    if (s.status === 'done') {
      const row = { step, song: song.id, seed, abc: s.abc || '', plan: { bpm: s.flash_plan?.bpm, key: s.flash_plan?.keyscale, metre: s.flash_plan?.timesignature }, ms: Date.now() - t0 };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(row));
      return row;
    }
    // A job lost to an engine restart comes back unknown: wait for the engine and ask again.
    // A render the engine refuses (a checkpoint that can no longer write a plan, say) is a result: kept as a failed row.
    if (s.status === 'failed') {
      const row = { step, song: song.id, seed, abc: '', failed: s.error || 'failed', plan: {}, ms: Date.now() - t0 };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(row));
      return row;
    }
    if (attempt >= 5) throw new Error(`engine job ${s.status}: ${s.error || ''}`);
    await new Promise((r) => setTimeout(r, 10000));
  }
}

// One score against the album (without the prompt song) and against the other artists.
function measure(f, songId, isReal = false) {
  const own = profile(target.filter((s) => s.id !== songId).map((s) => s.f));
  const dOwn = distance(f, own);
  const dOthers = otherProfiles.map((p) => distance(f, p));
  // A real transcription is checked against the album's other songs only: the natural amount of
  // phrasing an album shares, to read a checkpoint's copy figure against.
  let copy = 0;
  for (const s of target) if (trained.has(s.id) && !(isReal && s.id === songId)) for (const v of MELODY) copy = Math.max(copy, longestShared(f.tokens[v], s.f.tokens[v]));
  return {
    llr: llr(f, own, othersPooled), melody: llr(f, own, othersPooled, MELODY), chords: llr(f, own, othersPooled, ['chd']),
    closeness: dOthers.reduce((a, b) => a + b, 0) / dOthers.length - dOwn, rank: 1 + dOthers.filter((d) => d < dOwn).length, copy,
  };
}

// The plan against the prompt song's own fields.
const minor = (k) => /minor|\bm\b/i.test(String(k ?? ''));
function planScore(plan, song) {
  const b = Number(plan.bpm), r = Number(song.plan_bpm);
  const ratio = b > 0 && r > 0 ? Math.abs(Math.log2(b / r)) : NaN;
  return {
    tempo: ratio, tempoFolded: Number.isFinite(ratio) ? Math.min(ratio % 1, 1 - (ratio % 1)) : NaN,
    mode: song.plan_key ? +(minor(plan.key) === minor(song.plan_key)) : NaN,
    metre: song.plan_timesig ? +(String(plan.metre) === String(song.plan_timesig)) : NaN,
  };
}

const total = steps.length * evalSongs.length * seeds;
console.log(`${args.dataset}: ${target.length} scored songs, ${others.length} contrast albums; ${evalSongs.length} ${evalMode} song(s) x ${seeds} seed(s) at steps ${steps.join(', ')}${given ? ', real plan given' : ''} (${total} renders)`);
const rows = [];
let done = 0;
for (const step of steps) for (const song of evalSongs) for (let i = 0; i < seeds; i++) {
  const r = await sample(step, song, 1000 + i);
  done++;
  if (!r) continue;
  let m = null;
  try { const f = features(r.abc); if (f.voc || f.ins) m = measure(f, song.id); } catch { /* invalid */ }
  rows.push({ step, song: song.id, seed: r.seed, valid: !!m, ...m, failed: r.failed, plan: given || r.failed ? null : planScore(r.plan, song), planRaw: r.plan });
  if (!args['report-only'] && done % 10 === 0) console.log(`  ${done}/${total}`);
}

// References: the real transcriptions measured the same way, and a featureless average of every album.
const real = evalSongs.map((s) => measure(s.f, s.id, true));
const generic = measure({ ...profile([...target.map((s) => s.f), ...others.flatMap((a) => a.songs)]), tokens: { voc: [], ins: [] } }, '');
const fmt = (c, d = 3) => Number.isFinite(c.mean) ? `${c.mean.toFixed(d)} [${c.lo.toFixed(d)}, ${c.hi.toFixed(d)}]` : '-';
const avg = (xs) => { const v = xs.filter(Number.isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
const median = (xs) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[v.length >> 1] : '-'; };
const key = (r) => `${r.song}-${r.seed}`;
const base = new Map(rows.filter((r) => r.step === 0 && r.valid).map((r) => [key(r), r]));
const vsBase = (ok, m) => meanCI(ok.filter((r) => base.has(key(r))).map((r) => r[m] - base.get(key(r))[m]));
const table = [], plans = [];
for (const step of steps) {
  const rs = rows.filter((r) => r.step === step), ok = rs.filter((r) => r.valid);
  table.push({
    step: step === 0 ? 'base' : step, renders: rs.length, failed: rs.filter((r) => r.failed).length, valid: rs.length ? `${Math.round(100 * ok.length / rs.length)}%` : '-',
    llr: fmt(meanCI(ok.map((r) => r.llr))), llrVsBase: step ? fmt(vsBase(ok, 'llr')) : '',
    melodyVsBase: step ? fmt(vsBase(ok, 'melody')) : '', chordsVsBase: step ? fmt(vsBase(ok, 'chords')) : '',
    closenessVsBase: step ? fmt(vsBase(ok, 'closeness')) : '', rank: ok.length ? avg(ok.map((r) => r.rank)).toFixed(2) : '-',
    copy: ok.length ? `${median(ok.map((r) => r.copy))} / ${Math.max(...ok.map((r) => r.copy))}` : '-',
  });
  if (!given) plans.push({
    step: step === 0 ? 'base' : step, tempoOff: avg(rs.filter((r) => r.plan).map((r) => r.plan.tempo)).toFixed(3), tempoOffFolded: avg(rs.filter((r) => r.plan).map((r) => r.plan.tempoFolded)).toFixed(3),
    modeMatch: avg(rs.filter((r) => r.plan).map((r) => r.plan.mode)).toFixed(2), metreMatch: avg(rs.filter((r) => r.plan).map((r) => r.plan.metre)).toFixed(2),
    medianBpm: median(rs.filter((r) => r.plan).map((r) => Number(r.planRaw.bpm)).filter((x) => x > 0)), minorShare: avg(rs.filter((r) => r.plan).map((r) => +minor(r.planRaw.key))).toFixed(2),
  });
}
table.push({ step: 'real', renders: real.length, valid: '', llr: fmt(meanCI(real.map((r) => r.llr))), llrVsBase: '', melodyVsBase: '', chordsVsBase: '',
  closenessVsBase: '', rank: avg(real.map((r) => r.rank)).toFixed(2), copy: `${median(real.map((r) => r.copy))} / ${Math.max(...real.map((r) => r.copy))}` });
table.push({ step: 'generic', renders: '', valid: '', llr: generic.llr.toFixed(3), llrVsBase: '', melodyVsBase: '', chordsVsBase: '', closenessVsBase: '', rank: String(generic.rank), copy: '' });
if (!given) plans.push({ step: 'real', tempoOff: '0', tempoOffFolded: '0', modeMatch: '1', metreMatch: '1',
  medianBpm: median(evalSongs.map((s) => +s.plan_bpm).filter((x) => x > 0)), minorShare: avg(evalSongs.map((s) => +minor(s.plan_key))).toFixed(2) });

console.log(`\nllr: log-likelihood ratio per note, this album against ${others.length} other artists' albums pooled (higher = more typical of this album);`);
console.log('melody and chords split it by feature group. VsBase pairs each song and seed with the base, 95% bootstrap interval.');
console.log(`rank: this album's place among ${others.length + 1} by distance (1 = nearest). copy: median / max run of note steps shared with a training transcription.`);
console.log("real: the transcriptions themselves (copy against the album's other songs). generic: an average of every album.");
console.table(table);
if (!given) {
  console.log('plan: tempoOff is |log2(planned / real bpm)| (1 = an octave), tempoOffFolded ignores octaves; mode and metre match the prompt song.');
  console.table(plans);
}
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, given ? 'report-given.json' : 'report.json'), JSON.stringify({ dataset: args.dataset, run: path.basename(runDir), evalMode, seeds, steps, given, table, plans, rows }, null, 1));
console.log(`report: ${path.join(out, given ? 'report-given.json' : 'report.json')}`);
