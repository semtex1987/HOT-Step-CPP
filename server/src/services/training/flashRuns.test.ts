// flashRuns.test.ts — a Flash run on disk: listing and state, the trainer's log, blind letters kept in the
// manifest, rung and album scores, the previews folder, and cleanup that keeps the chosen rung and the base take.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { GenerationJob } from '../generation/jobTypes.js';
import type { GenerationContext } from '../backends/types.js';

test('a run is its folder: state, log, blind letters, scores and cleanup', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-runs-'));
  process.env.DATA_DIR = root;
  process.env.TRAINING_DIR = path.join(root, 'training');
  process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
  const { initDb, closeDb } = await import('../../db/database.js');
  const { FLASH_RECIPE_DEFAULTS, FLASH_PREVIEW_DEFAULTS } = await import('../../contracts/flashTraining.js');
  const runs = await import('./flashRuns.js');
  const review = await import('./flashReview.js');
  const preview = await import('./flashPreview.js');
  const train = await import('./flashTrain.js');
  const write = (f: string, body = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  try {
    initDb();
    assert.ok(path.resolve(train.flashAdapterRoot()).startsWith(path.resolve(root)), train.flashAdapterRoot());
    const run = 'albumx-20261215-101500';
    const dir = train.flashRunDir(run);
    assert.throws(() => train.flashRunDir('../escape'), /Bad run name/);
    const { stopOn: _stopOn, ...legacyRecipe } = FLASH_RECIPE_DEFAULTS;
    const recipe = { ...legacyRecipe, steps: 300, saveEvery: 100 };
    // The trainer makes a run's folder; writeFlashManifest never does, or the trainer's own claim of it would fail.
    assert.throws(() => runs.writeFlashManifest(dir, {} as never), /ENOENT/);
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(train.flashRunDir('other-20261201-000000'), { recursive: true });
    runs.writeFlashManifest(dir, { version: 1, run, datasetId: 'ds1', datasetSlug: 'albumx', datasetName: 'An album', createdAt: 1000,
      recipe, preview: FLASH_PREVIEW_DEFAULTS, previewMode: 'pause', lm: 'flash-lm-bf16.gguf' });
    runs.writeFlashManifest(train.flashRunDir('other-20261201-000000'), { version: 1, run: 'other-20261201-000000', datasetId: 'ds2', datasetSlug: 'b', datasetName: 'B',
      createdAt: 500, recipe, preview: FLASH_PREVIEW_DEFAULTS, previewMode: 'off', lm: 'x' });
    for (const s of [100, 200]) { write(train.flashAdapterFile(dir, s), 'a'.repeat(s)); write(train.flashStateFile(dir, s), 's'.repeat(2 * s)); }
    write(path.join(dir, 'train_log.jsonl'), [
      ...Array.from({ length: 200 }, (_, i) => JSON.stringify({ step: i + 1, loss: 5 - i / 100, lr: 1e-4, song: 'a01', prefix: 0, ms: 1500 })),
      JSON.stringify({ step: 100, holdout_loss: 4.5, holdout_tokens: 99, train_avg: 4.2 }), '{torn'].join('\n'));

    // Listing: only this dataset's runs, state from the folder and the manifest.
    const mine = runs.listFlashRuns('ds1');
    assert.deepEqual(mine.map(r => r.run), [run]);
    assert.deepEqual(mine[0].steps, [100, 200]);
    assert.equal(mine[0].manifest.phases, undefined);
    assert.equal(mine[0].manifest.recipe.stopOn, undefined);
    assert.equal(mine[0].musicDir, dir);
    assert.equal(runs.flashPlanAdapter(dir, mine[0].manifest), undefined);
    fs.mkdirSync(train.flashRunDir('no-manifest-20261201-000000'), { recursive: true });
    const byDataset = runs.listFlashRunsByDataset();
    assert.equal(byDataset.size, 2);
    assert.deepEqual(byDataset.get('ds1'), mine);
    assert.deepEqual(byDataset.get('ds2')?.map(r => r.steps), [[]]);
    assert.equal(runs.flashRunState(mine[0], true), 'running');
    assert.equal(runs.flashRunState(mine[0], false), 'stopped');
    const summary = runs.flashRunSummary(mine[0], false);
    assert.equal(summary.resumable, true); assert.equal(summary.step, 200); assert.equal(summary.checkpoints, 2);
    runs.patchFlashManifest(dir, { outcome: 'failed', error: 'x' });
    assert.equal(runs.flashRunState(runs.readFlashRun(run)!, false), 'failed');
    runs.patchFlashManifest(dir, { outcome: undefined });
    write(train.flashAdapterFile(dir, 300), 'a');
    assert.equal(runs.flashRunState(runs.readFlashRun(run)!, false), 'finished', 'the last step saved is a finished run');
    runs.patchFlashManifest(dir, { dit: { encoderId: 'encoder-v2', state: 'pending' } });
    assert.equal(runs.flashRunState(runs.readFlashRun(run)!, false), 'stopped', 'a pending DiT stage remains resumable after the LM finishes');
    const ditDir = train.flashDitRunDir(run);
    write(train.flashAdapterFile(ditDir, 250));
    write(path.join(ditDir, 'previews', 'step000250.wav'));
    const dit = runs.flashRunSummary(runs.readFlashRun(run)!, false).dit!;
    assert.equal(dit.encoderId, 'encoder-v2');
    assert.equal(dit.mode, undefined, 'older manifests leave the mode absent');
    assert.equal(dit.checkpoints[0].ref, train.flashAdapterFile(ditDir, 250));
    assert.match(dit.checkpoints[0].previewUrl!, /stage=dit/);
    runs.patchFlashManifest(dir, { dit: { encoderId: 'encoder-v2', state: 'finished', mode: 'together' } });
    const stored = runs.readFlashRun(run)!;
    assert.equal(stored.manifest.dit?.mode, 'together');
    assert.equal(runs.flashRunSummary(stored, false).dit?.mode, 'together');
    assert.equal(runs.flashRunState(runs.readFlashRun(run)!, false), 'finished');
    // The score test stopped the LM at 300 of its budget. The DiT still has to finish; then the run is done, and the LM can train on.
    write(train.flashStateFile(dir, 300), 's');
    runs.patchFlashManifest(dir, { recipe: { ...stored.manifest.recipe, steps: 1000 }, lmStop: 300, outcome: 'stopped', dit: { encoderId: 'encoder-v2', state: 'pending', mode: 'together' } });
    assert.equal(runs.flashRunState(runs.readFlashRun(run)!, false), 'stopped');
    assert.equal(runs.flashRungAdapters(run, dir, runs.readFlashManifest(dir)!, 200).flashDitAdapter, '');
    write(train.flashAdapterFile(ditDir, 700));
    runs.patchFlashManifest(dir, { outcome: 'finished', dit: { encoderId: 'encoder-v2', state: 'finished', mode: 'together', alone: 700 } });
    const early = runs.flashRunSummary(runs.readFlashRun(run)!, false);
    assert.equal(early.state, 'finished'); assert.equal(early.resumable, true);
    for (const step of [200, 300]) assert.equal(runs.flashRungAdapters(run, dir, runs.readFlashManifest(dir)!, step).flashDitAdapter, train.flashAdapterFile(ditDir, 700), 'every step plays with the DiT that finished alone');
    fs.rmSync(train.flashAdapterFile(ditDir, 700)); fs.rmSync(train.flashStateFile(dir, 300));
    runs.patchFlashManifest(dir, { recipe: stored.manifest.recipe, lmStop: undefined, outcome: undefined, dit: undefined });
    fs.rmSync(train.flashAdapterFile(dir, 300));

    // The trainer's log: the later line wins, the loss at a rung is a window mean, never a single noisy step.
    const log = runs.readFlashLog(dir);
    assert.equal(log.loss.length, 200); assert.deepEqual(log.holdout, [{ step: 100, loss: 4.5 }]);
    assert.ok(Math.abs(runs.lossAt(log.loss, 100)! - (5 - 0.895 - 0.0) ) < 0.2);
    assert.equal(runs.thin(log.loss, 50).length, 50); assert.equal(runs.thin(log.loss, 50).at(-1)!.step, 200);

    const pairedRun = 'paired-20261215-101500';
    const pairedDir = train.flashRunDir(pairedRun);
    const musicDir = path.join(pairedDir, 'music');
    const planDir = path.join(pairedDir, 'plan');
    const planRecipe = train.flashPlanRecipe(3, recipe);
    const planFile = train.flashAdapterFile(planDir, planRecipe.steps);
    const musicFile = train.flashAdapterFile(musicDir, 100);
    write(planFile);
    const phases = { plan: { recipe: planRecipe }, music: { steps: recipe.steps } };
    runs.writeFlashManifest(pairedDir, { ...runs.readFlashManifest(dir)!, run: pairedRun, phases, outcome: 'stopped' });
    let paired = runs.readFlashRun(pairedRun)!;
    assert.equal(runs.flashPlanAdapter(pairedDir, paired.manifest), undefined);
    assert.equal(runs.flashRunSummary(paired, false).resumable, true);
    runs.patchFlashManifest(pairedDir, { phases: { ...phases, plan: { recipe: planRecipe, checkpointStep: planRecipe.steps } } });
    write(musicFile);
    paired = runs.readFlashRun(pairedRun)!;
    assert.deepEqual(paired.steps, [100]);
    assert.equal(runs.flashPlanAdapter(pairedDir, paired.manifest), planFile);
    const { flashAdapters, flashAdapterLmMeta, flashBackend, flashOptions } = await import('../backends/flash/index.js');
    assert.deepEqual(flashAdapters(pairedDir, { skipPlanCheckpoints: true }), [musicFile]);
    assert.deepEqual(flashAdapters(planDir, { skipPlanCheckpoints: true }), []);
    assert.ok(flashAdapters(pairedDir).includes(planFile));
    const loose = train.flashAdapterFile(path.join(train.flashAdapterRoot(), 'loose', 'plan'), 75);
    write(loose);
    const combined = train.flashAdapterFile(dir, 100);
    const meta = flashAdapterLmMeta([musicFile, planFile, combined, loose]);
    assert.deepEqual(meta[musicFile], {
      flashKind: 'music', trainedLm: paired.manifest.lm, planAdapter: planFile,
      datasetName: paired.manifest.datasetName, runCreatedAt: paired.manifest.createdAt, step: 100,
    });
    assert.equal(meta[planFile].flashKind, 'plan');
    assert.equal(meta[planFile].kept, true);
    assert.equal(meta[combined].flashKind, 'combined');
    assert.deepEqual(meta[loose], { flashKind: 'unknown' });
    assert.equal(flashOptions({ flashLmAdapter: musicFile, flashPlanAdapter: planFile, flashPlanAdapterScale: 0 }, [musicFile], [], [planFile]).flashPlanAdapterScale, 0);
    assert.throws(() => flashOptions({ flashPlanAdapter: 'missing' }, [], [], [planFile]), /not installed/);
    const chosen = 50;
    const chosenFile = train.flashAdapterFile(planDir, chosen);
    write(chosenFile);
    const earlier = { ...phases, plan: { recipe: planRecipe, checkpointStep: chosen } };
    assert.equal(runs.flashPlanAdapter(pairedDir, { phases: earlier }), undefined, 'budget mode still requires its final save');
    const target = {
      reference: { signature: 'corpus', prompts: [{ caption: 'Test', lyrics: 'Verse', songId: 'a02' }], base: [0, 0] },
      curve: [{ step: chosen, score: 0.2, se: 0.02, guard: 3, eligible: true }],
    };
    const targetPhases = { ...earlier, plan: { ...earlier.plan, recipe: { ...planRecipe, stopOn: 'target' as const }, target } };
    runs.patchFlashManifest(pairedDir, { phases: targetPhases });
    paired = runs.readFlashRun(pairedRun)!;
    assert.deepEqual(paired.manifest.phases, targetPhases);
    assert.equal(runs.flashPlanAdapter(pairedDir, paired.manifest), chosenFile);
    const targetMeta = flashAdapterLmMeta([musicFile, planFile, chosenFile]);
    assert.equal(targetMeta[musicFile].planAdapter, chosenFile);
    assert.equal(targetMeta[chosenFile].kept, true);
    assert.equal(targetMeta[planFile].kept, undefined);

    await t.test('a Music checkpoint saved in the Plan slot reaches the renderer', async t => {
      const { engineReady, engineBootStatus, setEngineReady } = await import('../../engineState.js');
      const previousReady = engineReady;
      const previousStatus = engineBootStatus;
      setEngineReady(true, 'Flash test');
      t.after(() => setEngineReady(previousReady, previousStatus));
      const options = flashOptions({ flashPlanAdapter: musicFile, flashStream: false });
      let submittedPlan: unknown;
      t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
        const route = new URL(url).pathname;
        if (route === '/flash/props') return Response.json({ lm: ['lm.gguf'], dit: ['dit.gguf'], decoder: ['decoder.gguf'] });
        assert.equal(route, '/flash/synth');
        submittedPlan = JSON.parse(String(init?.body)).plan_lora;
        return Response.json({ error: 'Stop after submission' }, { status: 400 });
      });
      await assert.rejects(flashBackend.generate({ id: 'flash-saved-plan-test' } as GenerationJob, {
        envelope: { common: { caption: 'Piano', lyrics: '', seed: 42 }, models: {}, options: { flash: options } },
        attempt: { effective: { models: {} } },
        signal: new AbortController().signal,
      } as unknown as GenerationContext), /Stop after submission/);
      assert.equal(submittedPlan, musicFile);
    });
    assert.equal(runs.flashPlanAdapter(pairedDir, { phases: { ...targetPhases, plan: { ...targetPhases.plan, checkpointStep: 0 } } }), undefined);

    // Blind letters: given once, kept in the manifest, never moved by a new rung.
    const first = runs.flashBlindLabels(dir, run, [100, 200]);
    assert.deepEqual(Object.values(first).sort(), ['A', 'B']);
    const second = runs.flashBlindLabels(dir, run, [100, 200, 300]);
    assert.equal(second['100'], first['100']); assert.equal(second['200'], first['200']);
    assert.equal(runs.readFlashManifest(dir)!.blindLabels!['300'], second['300']);

    // Scores round-trip; a blind rating must name the step's own letter; unsent fields keep their value.
    const info = runs.readFlashRun(run)!;
    const ds = { id: 'ds1', slug: 'albumx' };
    assert.throws(() => review.scoreFlashRung(ds, info, { step: 100, likeness: 4, blind: true, blindLabel: 'Z' }), /Blind label/);
    assert.throws(() => review.scoreFlashRung(ds, info, { step: 999, likeness: 4 }), /No checkpoint/);
    const s1 = review.scoreFlashRung(ds, info, { step: 100, likeness: 4, corruption: 2, blind: true, blindLabel: first['100'] });
    assert.deepEqual([s1.likeness, s1.corruption, s1.blind, s1.blindLabel], [4, 2, true, first['100']]);
    const s2 = review.scoreFlashRung(ds, info, { step: 100, notes: 'warm' });
    assert.deepEqual([s2.likeness, s2.corruption, s2.notes, s2.blind], [4, 2, 'warm', true]);
    assert.equal(review.scoreFlashRung(ds, info, { step: 100, likeness: 9 }).likeness, null, 'out of range is cleared, not stored');
    assert.equal(review.listFlashRungScores('ds1', run).length, 1);
    assert.equal(review.scoreFlashAlbum(ds, run, { score: 3, instruments: 'right', vocals: 'under' }).vocals, 'under');
    assert.equal(review.scoreFlashAlbum(ds, run, { notes: 'n' }).score, 3);

    // Previews: records beside the audio, the base take, and a take whose audio cleanup removed.
    const rec = (step: number, base: boolean, extra = false, seed = 424242) => ({ wav: Buffer.from('RIFF'), record: { id: `${step}-${seed}`, step, base, file: '', seconds: 10, seed, caption: 'c', ms: 5, ts: step + (extra ? 1 : 0), extra, endedOnItsOwn: step === 200 ? false : true } });
    for (const t of [rec(0, true), rec(100, false), rec(200, false), rec(200, false, true, 77)]) preview.saveFlashTake(dir, t);
    assert.equal(preview.flashTakeDone(dir, 200, false, 424242), true);
    assert.equal(preview.flashTakeDone(dir, 300, false, 424242), false);
    assert.equal(preview.flashTakeDone(dir, 200, false, 424242, 700), false, 'a finished DiT owes a take of its own');
    assert.equal(preview.flashPreviewFile(200, false, 424242, false, 700), 'step000200-dit000700.wav');
    const takes = preview.listFlashPreviews(dir);
    assert.deepEqual(takes.map(t => t.file), ['base.wav', 'step000100.wav', 'step000200.wav', 'step000200-s77.wav']);
    assert.equal(takes[2].endedOnItsOwn, false); assert.equal(preview.isEndedOnItsOwn('<|im_end|>'), true); assert.equal(preview.isEndedOnItsOwn('length'), false);
    assert.equal(preview.isEndedOnItsOwn(undefined), null);

    // Cleanup keeps the chosen rung's adapter, the base take and the run folder; it plans before it deletes.
    const fresh = runs.readFlashRun(run)!;
    const plan = review.planFlashCleanup(fresh, 200, { count: 0, bytes: 0 });
    assert.equal(plan.otherCheckpoints.count, 2); assert.equal(plan.otherCheckpoints.bytes, 100 + 200);
    assert.equal(plan.resume.count, 1); assert.equal(plan.otherPreviews.count, 1);
    const res = review.runFlashCleanup(fresh, 200, { otherCheckpoints: true, otherPreviews: true });
    assert.equal(res.freedBytes, 300 + 4);
    assert.ok(fs.existsSync(train.flashAdapterFile(dir, 200)) && !fs.existsSync(train.flashAdapterFile(dir, 100)) && !fs.existsSync(train.flashStateFile(dir, 100)));
    assert.ok(fs.existsSync(train.flashStateFile(dir, 200)), 'resume state stays unless asked');
    const after = preview.listFlashPreviews(dir);
    assert.equal(after.find(t => t.file === 'base.wav')!.pruned, undefined);
    assert.equal(after.find(t => t.file === 'step000100.wav')!.pruned, true);
    assert.equal(after.find(t => t.file === 'step000200.wav')!.pruned, undefined);
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a DiT run interrupted before its first save can start fresh without losing files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-dit-retry-'));
  const out = path.join(root, 'run');
  const { runFlashDitStage } = await import('./flashDitRunner.js');
  const job = { status: 'cancelled', controller: new AbortController() } as never;
  const options = { out, corpus: '', dit: '', lm: '', lmAdapter: '', depth: 2, recipe: { steps: 2000, saveEvery: 250 }, target: 250,
    preview: { enabled: false, parallel: false, baseline: false, adapterScale: 1, seed: 1 } };
  try {
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'train_log.jsonl'), 'prior log');
    assert.equal(await runFlashDitStage(job, options), false);
    assert.equal(fs.existsSync(out), false, 'trainer can claim the original directory');
    const backup = fs.readdirSync(root)[0];
    assert.equal(fs.readFileSync(path.join(root, backup, 'train_log.jsonl'), 'utf8'), 'prior log');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'adapter-step000250.safetensors'), 'adapter');
    await assert.rejects(runFlashDitStage(job, options), /without a resume state/);
    assert.equal(fs.readFileSync(path.join(out, 'adapter-step000250.safetensors'), 'utf8'), 'adapter');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('VRAM replay keeps only the latest reading without dropping steps', async () => {
  const { publishFlashVram } = await import('./flashRunner.js');
  const frames: string[] = [];
  const job = { events: [{ type: 'metric', metric: 'step', ts: 1, step: 1, loss: 2 }], listeners: new Set([{ write: (frame: string) => frames.push(frame) }]) };
  for (let i = 0; i < 2100; i++) publishFlashVram(job as never, i, 32000);
  assert.equal(job.events.length, 2);
  assert.equal(job.events[0].metric, 'step');
  assert.equal((job.events[1] as { usedMb?: number }).usedMb, 2099);
  assert.equal(frames.length, 2100);
});

test('a DiT run keeps the adapter paired with an LM step and sets aside files the LM never reached', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-dit-pair-'));
  process.env.DATA_DIR = root;
  process.env.TRAINING_DIR = path.join(root, 'training');
  process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
  const runs = await import('./flashRuns.js');
  const { flashAdapterFile, flashStateFile } = await import('./flashTrain.js');
  try {
    const dir = path.join(root, 'dit');
    fs.mkdirSync(dir);
    for (const step of [10, 20, 30]) { fs.writeFileSync(flashAdapterFile(dir, step), 'a'); fs.writeFileSync(flashStateFile(dir, step), 's'); }
    assert.equal(runs.flashDitAdapterAt(dir, 5), undefined);
    assert.equal(runs.flashDitAdapterAt(dir, 20), flashAdapterFile(dir, 20));
    assert.equal(runs.flashDitAdapterAt(dir, 25), flashAdapterFile(dir, 20), 'an off-save LM step hears the last DiT save before it');
    assert.equal(runs.flashDitAdapterAt(dir, 40), flashAdapterFile(dir, 30));
    // The LM state is at 20 and the DiT stops there: its step-30 save is an orphan.
    assert.equal(runs.quarantineFlashFutureSteps(dir, 20, 'x'), 2);
    assert.deepEqual(runs.flashAdapterSteps(dir), [10, 20]);
    assert.deepEqual(runs.flashStateSteps(dir), [10, 20]);
    assert.equal(runs.flashDitAdapterAt(dir, 30), flashAdapterFile(dir, 20), 'the orphan no longer pairs with step 30');
    assert.ok(fs.existsSync(path.join(dir, 'orphaned-x', path.basename(flashAdapterFile(dir, 30)))));
    assert.equal(runs.quarantineFlashFutureSteps(dir, 20, 'y'), 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a target-mode run reports its readings and stops, and a fixed-budget run reports nothing', async () => {
  const { FLASH_RECIPE_DEFAULTS } = await import('../../contracts/flashTraining.js');
  const { flashTargetResult } = await import('./flashRuns.js');
  const recipe = { ...FLASH_RECIPE_DEFAULTS, steps: 2000, saveEvery: 200 };
  assert.equal(flashTargetResult({ recipe }, true, []), undefined);
  assert.equal(flashTargetResult({ recipe: { ...recipe, stopOn: 'budget' } }, true, []), undefined);
  const point = { step: 1400, recent: 0.02, total: 0.16 };
  assert.deepEqual(flashTargetResult({ recipe: { ...recipe, stopOn: 'target' } }, false, [200, 1800]), { steps: 2000, musicDone: false, done: false }, 'no DiT, no plan: only the music budget');
  assert.deepEqual(flashTargetResult({ recipe: { ...recipe, stopOn: 'target', ditSteps: 1800 }, dit: { encoderId: 'e', mode: 'together', state: 'finished', target: { curve: [point], stop: 1400 } } }, false, [200, 2000]),
    { steps: 2000, musicDone: true, done: false, dit: { budget: 1800, curve: [point], stop: 1400 } });
  assert.deepEqual(flashTargetResult({ recipe: { ...recipe, stopOn: 'target' }, dit: { encoderId: 'e', state: 'running' } }, false, [])!.dit, { budget: 2000, curve: [] });
  assert.deepEqual(flashTargetResult({ recipe: { ...recipe, stopOn: 'target', scoreStop: true }, lmStop: 800 }, true, [200, 800]),
    { steps: 2000, musicDone: true, done: true, scoreStop: true, musicStop: 800 });
  const plan = { recipe: { ...recipe, stopOn: 'target' as const }, checkpointStep: 0, target: { curve: [{ step: 50, score: -0.1, se: 0.05, guard: 3, eligible: true }], reference: { signature: 's', prompts: [], base: [] } } };
  assert.deepEqual(flashTargetResult({ recipe: { ...recipe, stopOn: 'target' }, phases: { plan, music: { steps: 2000 } } }, true, [2000])!.plan,
    { curve: plan.target.curve, step: 0 });
});
