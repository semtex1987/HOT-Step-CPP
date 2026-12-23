// flashRunnerStop.test.ts — where the two models stop once the score test stops the LM, and what a resume does then.
// The whole runner runs against a stand-in trainer that writes the files the real one does. Marks are planted, so no
// engine is needed. Every run here has 60 steps, a save every 10, and by default loses the score from step 20 on.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test, { after } from 'node:test';
import type { FlashDitMode, FlashRecipe } from '../../contracts/flashTraining.js';
import type { TrainingJob } from './labelingQueue.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-stop-'));
process.env.DATA_DIR = path.join(root, 'library');
process.env.TRAINING_DIR = path.join(root, 'training');
process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
const realSpawn = cp.spawn;
cp.spawn = fakeSpawn as never;
syncBuiltinESMExports();
const { config } = await import('../../config.js');
config.aceServer.exe = path.join(root, 'bin', 'no-engine-here');
config.aceServer.models = path.join(root, 'models');
const { initDb, getDb, closeDb } = await import('../../db/database.js');
const { FLASH_PREVIEW_DEFAULTS } = await import('../../contracts/flashTraining.js');
const queue = await import('./labelingQueue.js');
const runs = await import('./flashRuns.js');
const train = await import('./flashTrain.js');
const { runFlashTrainJob } = await import('./flashRunner.js');

const touch = (file: string, body = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
initDb();
getDb().prepare('INSERT INTO training_datasets (id, slug, name, source_dir) VALUES (?, ?, ?, ?)').run('ds', 'album', 'An album', root);
touch(path.join(train.flashCorpusDir('album'), 'manifest.jsonl'), '{}\n');
for (const file of ['flash-lm-bf16.gguf', 'flash-dit-bf16.gguf', 'sheetsage2-f16.gguf']) touch(path.join(root, 'models', file));
touch(path.join(root, 'bin', process.platform === 'win32' ? 'ace-train.exe' : 'ace-train'));
after(() => { cp.spawn = realSpawn; syncBuiltinESMExports(); closeDb(); fs.rmSync(root, { recursive: true, force: true }); });

// ── the stand-in trainer ─────────────────────────────────────────────────

let job: TrainingJob;
/** What the trainers ran since the last start: `both 0-10`, `lm 30-40`, `dit 30-60`. */
let trained: string[] = [];
/** The first step whose planted marks lose the score. */
let losesFrom = 20;
/** Called at each step: a place to press Stop. */
let during: ((who: string, step: number) => void) | undefined;

function fakeSpawn(_exe: string, args: string[]) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
  void fakeTrainer(args, event => child.stdout.write(JSON.stringify(event) + '\n')).then(code => {
    child.stdout.on('end', () => setImmediate(() => child.emit('close', code, null)));
    child.stdout.end(); child.stderr.end();
  }, err => child.emit('error', err));
  return child;
}

async function fakeTrainer(args: string[], say: (event: object) => void): Promise<number> {
  const opt = (name: string) => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const stepOf = (file?: string) => file ? Number(/(\d+)\.bin$/.exec(file)![1]) : 0;
  const out = opt('--out')!, ditOut = opt('--dit-out'), steps = Number(opt('--steps')), end = Number(opt('--pause-at') ?? steps);
  const who = args[0] === 'flash-dit-train' ? 'dit' : ditOut ? 'both' : 'lm', from = stepOf(opt('--resume')), ditSteps = Number(opt('--dit-steps') ?? steps);
  if (ditOut) assert.equal(stepOf(opt('--dit-resume')), Math.min(from, ditSteps), 'the pair resumes from one step');
  fs.mkdirSync(out, { recursive: true });
  say({ stage: 'load', step: from, total: steps, songs: 3, device: 'CPU' });
  while (job.phase !== 'training') await new Promise(resolve => setTimeout(resolve, 1));
  if (who !== 'dit' && !runs.readFlashManifest(out)!.follow) {
    const mark = (step: number) => [1, 2].map(seed => ({ seed, vocal: step < losesFrom ? 0.95 : 0.3, late: 0.3, instruments: 0.9 }));
    runs.patchFlashManifest(out, { follow: { songs: [{ seed: 1, abc: 'X:1' }, { seed: 2, abc: 'X:1' }],
      readings: Object.fromEntries([0, 10, 20, 30, 40, 50, 60].map(step => [step, mark(step)])) } });
  }
  const save = (step: number) => {
    for (const [dir, at] of [[out, step], ...(ditOut ? [[ditOut, Math.min(step, ditSteps)] as const] : [])] as Array<[string, number]>) {
      touch(train.flashAdapterFile(dir, at)); touch(train.flashStateFile(dir, at));
    }
    say({ stage: 'checkpoint', step, adapter: train.flashAdapterFile(out, step), ...(ditOut ? { dit_adapter: train.flashAdapterFile(ditOut, Math.min(step, ditSteps)) } : {}) });
  };
  for (let step = from + 1; step <= end; step++) {
    during?.(who, step);
    if (fs.existsSync(path.join(out, 'STOP'))) {
      fs.rmSync(path.join(out, 'STOP')); save(step); trained.push(`${who} ${from}-${step}`);
      say({ stage: 'cancelled', step, resume: train.flashStateFile(out, step) });
      return 130;
    }
    if (step % Number(opt('--save-every')) === 0 || step === end) save(step);
  }
  trained.push(`${who} ${from}-${end}`);
  say(end < steps ? { stage: 'paused', step: end, resume: train.flashStateFile(out, end) } : { stage: 'done', step: end });
  return 0;
}

// ── starting a run as the route does ─────────────────────────────────────

const preview = { ...FLASH_PREVIEW_DEFAULTS, enabled: false };
async function go(opts: Record<string, unknown>) {
  trained = [];
  job = queue.createJob('flash-train', 'ds', [], { previewMode: 'off', ...opts });
  await runFlashTrainJob(job);
  during = undefined;
  assert.equal(job.error, null);
}
let count = 0;
async function start(ditMode: FlashDitMode, recipe: Record<string, unknown> = {}, old = false): Promise<string> {
  const run = `album-${++count}`;
  const full: FlashRecipe = train.resolveFlashRecipe({ steps: 60, saveEvery: 10, stopOn: 'target', ...recipe });
  if (old) delete full.ditScoreStop;
  await go({ run, runDir: train.flashRunDir(run), resume: false, manifest: { version: 1, run, datasetId: 'ds', datasetSlug: 'album', datasetName: 'An album',
    createdAt: count, recipe: full, preview, previewMode: 'off', lm: 'flash-lm-bf16.gguf', dit: { encoderId: 'e', mode: ditMode, state: 'pending' } } });
  return run;
}
async function resume(run: string, asked: Record<string, unknown> = {}) {
  const { manifest, dir } = runs.readFlashRun(run)!;
  await go({ run, runDir: dir, resume: true, manifest: { ...manifest, recipe: train.resumeRecipe(manifest.recipe, asked) } });
}
function state(run: string) {
  const info = runs.readFlashRun(run)!, { lmStop, dit } = info.manifest, summary = runs.flashRunSummary(info, false);
  return { state: summary.state, resumable: summary.resumable, lmStop, withLm: dit!.withLm, alone: dit!.alone,
    lm: info.steps.at(-1), dit: runs.flashAdapterSteps(train.flashDitRunDir(run)).at(-1) };
}
const TO_30 = { together: ['both 0-10', 'both 10-20', 'both 20-30'], independent: ['lm 0-10', 'dit 0-10', 'lm 10-20', 'dit 10-20', 'lm 20-30', 'dit 20-30'] };
const ON_FROM_30 = { together: ['both 30-40', 'both 40-50', 'both 50-60'], independent: ['lm 30-40', 'dit 30-40', 'lm 40-50', 'dit 40-50', 'lm 50-60', 'dit 50-60'] };
const DIT_FROM_30 = ['dit 30-40', 'dit 40-50', 'dit 50-60'];
const STOPPED = { state: 'finished', resumable: true, lmStop: 30, withLm: 30, alone: undefined, lm: 30, dit: 30 };
const BOTH_DONE = { state: 'finished', resumable: false, lmStop: undefined, withLm: undefined, alone: undefined, lm: 60, dit: 60 };
const DIT_DONE = { state: 'finished', resumable: true, lmStop: 30, withLm: undefined, alone: 60, lm: 30, dit: 60 };

for (const mode of ['together', 'independent'] as const) {
  test(`${mode}: the DiT stops with the LM, and a resume trains both on, or with the option off finishes the DiT`, async () => {
    const on = await start(mode);
    assert.deepEqual(trained, TO_30[mode], 'no stage after the stop');
    assert.deepEqual(state(on), STOPPED);
    assert.deepEqual(runs.flashRunSummary(runs.readFlashRun(on)!, false).target?.dit, { budget: 60, curve: [], withLm: 30 });
    await resume(on);
    assert.deepEqual(trained, ON_FROM_30[mode]);
    assert.deepEqual(state(on), BOTH_DONE);

    const off = await start(mode);
    await resume(off, { ditScoreStop: false });
    assert.deepEqual(trained, DIT_FROM_30);
    assert.deepEqual(state(off), DIT_DONE);
    // The next resume is the old one: the LM alone, whatever the option says.
    await resume(off, { ditScoreStop: true });
    assert.deepEqual(trained, ['lm 30-60']);
    assert.deepEqual(state(off), { ...DIT_DONE, resumable: false, lmStop: undefined, lm: 60 });
  });

  test(`${mode}: off, or on a run from before the option, the DiT trains on by itself`, async () => {
    for (const run of [await start(mode, { ditScoreStop: false }), await start(mode, {}, true)]) assert.deepEqual(state(run), DIT_DONE);
    // An old run stopped by hand before the score test had spoken keeps the old rule when resumed.
    during = (who, step) => { if (who !== 'dit' && step === 25) queue.cancelJob(job.id); };
    const old = await start(mode, {}, true);
    await resume(old);
    assert.deepEqual(state(old), DIT_DONE);
  });

  test(`${mode}: a DiT that was done before the stop, and an LM that keeps the score, are left alone`, async () => {
    const early = await start(mode, { ditSteps: 20 });
    assert.deepEqual(state(early), { ...STOPPED, withLm: undefined, dit: 20 });
    losesFrom = 99;
    try { assert.deepEqual(state(await start(mode)), BOTH_DONE); } finally { losesFrom = 20; }
  });

  test(`${mode}: resumes after the user's own Stop`, async () => {
    // Between two saves, before the score test has spoken.
    during = (who, step) => { if (who !== 'dit' && step === 25) queue.cancelJob(job.id); };
    const run = await start(mode);
    assert.deepEqual(state(run), { ...STOPPED, state: 'stopped', lmStop: undefined, withLm: undefined, lm: 25, dit: mode === 'together' ? 25 : 20 });
    await resume(run);
    assert.deepEqual(state(run), STOPPED);
    // Finishing the DiT, stopped before it has trained a step: both can still train on.
    const off = resume(run, { ditScoreStop: false });
    assert.equal(job.phase, 'engine-stop');
    queue.cancelJob(job.id);
    await off;
    assert.deepEqual(trained, []);
    assert.deepEqual(state(run), { ...STOPPED, state: 'stopped' });
    // Stopped once it is past the LM: only the DiT can go on, also with the option back on.
    during = (who, step) => { if (who === 'dit' && step === 45) queue.cancelJob(job.id); };
    await resume(run, { ditScoreStop: false });
    assert.deepEqual(state(run), { ...STOPPED, state: 'stopped', withLm: undefined, dit: 45 });
    await resume(run, { ditScoreStop: true });
    assert.deepEqual(trained, ['dit 45-50', 'dit 50-60']);
    assert.deepEqual(state(run), DIT_DONE);
  });
}
