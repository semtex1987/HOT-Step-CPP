// datasetScores.test.ts — the dataset's ABC scores step, and the scores YuE2 training transcribes before it starts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TrainingSample } from './types.js';
import type { runYue2AceTrain } from './yue2TrainRunner.js';

// Before anything imports config: the database and job records live in a throwaway folder.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'abc-scores-'));
process.env.DATA_DIR = root;
process.env.TRAINING_DIR = path.join(root, 'training');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const { readAbcSidecar, writeAbcSidecar } = await import('./abcSidecar.js');
const { abcScoresStatus, ensureYue2ManifestScores, runAbcScoresJob, scoreTargets } = await import('./datasetScores.js');
const { createJob } = await import('./labelingQueue.js');

const SCORE = 'X:1\nK:C\nC4|';

/** A fake yue2-sheet pass: records its arguments and writes `abc` into every row it would transcribe. */
function fakeRun(calls: string[][], abc = (name: string) => `X:1\nK:G\n${name.startsWith('b') ? 'B' : 'G'}4|`) {
  return (async (_job, _kind, args, _idleMs, _verify, _onLine, state) => {
    calls.push(args);
    const manifest = args[args.indexOf('--manifest') + 1];
    const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    for (const row of data.sources) if (args.includes('--force') || !row.abc) row.abc = abc(row.name);
    fs.writeFileSync(manifest, JSON.stringify(data));
    return state;
  }) as typeof runYue2AceTrain;
}

test('the step scores tracks on disk that are neither excluded nor instrumental', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abc-targets-'));
  try {
    const sample = (name: string, extra: Partial<TrainingSample> = {}) =>
      ({ sampleId: name, audioPath: path.join(dir, `${name}.wav`), excluded: false, fileMissing: false, isInstrumental: false, ...extra }) as TrainingSample;
    const samples = [sample('scored'), sample('bare'), sample('inst', { isInstrumental: true }), sample('out', { excluded: true }), sample('gone', { fileMissing: true })];
    for (const s of samples) fs.writeFileSync(s.audioPath, 'audio');
    writeAbcSidecar(samples[0].audioPath, SCORE);
    assert.deepEqual(scoreTargets(samples).map(s => s.sampleId), ['scored', 'bare']);
    const status = abcScoresStatus(samples);
    assert.deepEqual([status.total, status.scored, status.missing], [2, 1, 1]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('YuE2 training seeds saved scores and transcribes only the sources without one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abc-yue2-'));
  try {
    const [a, b] = ['a.wav', 'b.wav'].map(n => path.join(dir, n));
    fs.writeFileSync(a, 'audio'); fs.writeFileSync(b, 'audio');
    writeAbcSidecar(a, SCORE);
    const manifest = path.join(dir, 'yue2_preprocess.json');
    fs.writeFileSync(manifest, JSON.stringify({ sources: [{ name: 'a.wav', source: a }, { name: 'b.wav', source: b }] }));
    const calls: string[][] = [];
    const job = createJob('yue2-joint-train', '', [], {});
    await ensureYue2ManifestScores(job, manifest, { missingModels: () => [], run: fakeRun(calls) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].includes('--force'), false);
    const rows = JSON.parse(fs.readFileSync(manifest, 'utf8')).sources;
    assert.equal(rows[0].abc, SCORE);            // seeded from the sidecar, not transcribed again
    assert.equal(readAbcSidecar(b), 'X:1\nK:G\nB4|');  // the new score is saved beside its audio
    // Every source covered: nothing runs.
    await ensureYue2ManifestScores(job, manifest, { missingModels: () => [], run: fakeRun(calls) });
    assert.equal(calls.length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('without the transcriber, YuE2 training says so and goes on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abc-yue2-missing-'));
  try {
    const audio = path.join(dir, 'a.wav');
    fs.writeFileSync(audio, 'audio');
    const manifest = path.join(dir, 'yue2_preprocess.json');
    fs.writeFileSync(manifest, JSON.stringify({ sources: [{ name: 'a.wav', source: audio }] }));
    const calls: string[][] = [];
    const job = createJob('yue2-joint-train', '', [], {});
    await ensureYue2ManifestScores(job, manifest, { missingModels: () => ['sheetsage2'], run: fakeRun(calls) });
    assert.equal(calls.length, 0);
    assert.ok(job.events.some(e => e.type === 'log' && /no ABC score and the transcriber is not installed/.test(String((e as { message?: string }).message))));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the dataset step transcribes missing scores, and redo replaces them with a backup', async () => {
  const { initDb, closeDb } = await import('../../db/database.js');
  const { insertDataset } = await import('./datasetsRepo.js');
  try {
    initDb();
    const src = path.join(root, 'tracks');
    fs.mkdirSync(src);
    const [a, b] = ['a.wav', 'b.wav'].map(n => path.join(src, n));
    fs.writeFileSync(a, 'audio'); fs.writeFileSync(b, 'audio');
    writeAbcSidecar(a, SCORE);
    const at = '2026-01-01T00:00:00.000Z';
    insertDataset({ id: 'abc1', slug: 'abc-step', name: 'Scores', sourceDir: src, recursive: false, customTag: '', tagPosition: 'prepend',
      genreRatio: 0, defaultArtist: '', defaultAlbum: '', defaultGenre: '', defaultLanguage: 'en', sampleCount: 2, labeledCount: 0,
      excludedCount: 0, status: 'labeled', builtAt: '', datasetJsonPath: '', albumName: '', createdAt: at, updatedAt: at });
    const calls: string[][] = [];
    const deps = { missingModels: () => [], run: fakeRun(calls) };
    const job = createJob('yue2-sheet', 'abc1', [], { redo: false });
    await runAbcScoresJob(job, deps);
    assert.equal(job.status, 'done', job.error ?? '');
    assert.equal(calls.length, 1);
    assert.equal(readAbcSidecar(a), SCORE);
    assert.equal(readAbcSidecar(b), 'X:1\nK:G\nB4|');
    const redo = createJob('yue2-sheet', 'abc1', [], { redo: true });
    await runAbcScoresJob(redo, deps);
    assert.equal(redo.status, 'done', redo.error ?? '');
    assert.ok(calls[1].includes('--force'));
    assert.equal(readAbcSidecar(a), 'X:1\nK:G\nG4|');
    assert.equal(fs.readFileSync(path.join(src, 'a.abc.bak'), 'utf8').trim(), SCORE, 'the replaced score is backed up');
    // Nothing missing: done without a pass.
    const none = createJob('yue2-sheet', 'abc1', [], { redo: false });
    await runAbcScoresJob(none, deps);
    assert.equal(none.status, 'done');
    assert.equal(calls.length, 2);
  } finally {
    closeDb();
  }
});
