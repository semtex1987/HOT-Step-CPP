// flashLadder.test.ts — album presets following the picked rung, what deleting a run keeps, and that a late take never brings a deleted run back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('Flash rung picks, cleanup and run deletion keep the paired adapters and scores as expected', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-ladder-'));
  process.env.DATA_DIR = root;
  process.env.TRAINING_DIR = path.join(root, 'training');
  process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
  const { initDb, closeDb } = await import('../../db/database.js');
  const { FLASH_RECIPE_DEFAULTS, FLASH_PREVIEW_DEFAULTS } = await import('../../contracts/flashTraining.js');
  const { insertDataset, getDataset } = await import('./datasetsRepo.js');
  const runs = await import('./flashRuns.js');
  const review = await import('./flashReview.js');
  const preview = await import('./flashPreview.js');
  const train = await import('./flashTrain.js');
  const ladder = await import('./flashLadder.js');
  try {
    initDb();
    const at = '2026-01-01T00:00:00.000Z';
    insertDataset({ id: 'ds1', slug: 'albumx', name: 'An album', sourceDir: 'x', recursive: false, customTag: '', tagPosition: 'prepend',
      genreRatio: 0, defaultArtist: '', defaultAlbum: '', defaultGenre: '', defaultLanguage: 'en', sampleCount: 1, labeledCount: 1,
      excludedCount: 0, status: 'built', builtAt: at, datasetJsonPath: '', albumName: '', createdAt: at, updatedAt: at });
    const ds = getDataset('ds1')!;
    const run = 'albumx-20261215-101500';
    const dir = train.flashRunDir(run);
    const musicDir = path.join(dir, 'music');
    const planDir = path.join(dir, 'plan');
    const ditDir = train.flashDitRunDir(run);
    for (const folder of [musicDir, planDir, ditDir]) fs.mkdirSync(folder, { recursive: true });
    const recipe = { ...FLASH_RECIPE_DEFAULTS, steps: 100, saveEvery: 50 };
    runs.writeFlashManifest(dir, { version: 1, run, datasetId: 'ds1', datasetSlug: 'albumx', datasetName: 'An album', createdAt: 1,
      recipe, preview: FLASH_PREVIEW_DEFAULTS, previewMode: 'off', lm: 'x',
      phases: { plan: { recipe, checkpointStep: 100 }, music: { steps: 100 } },
      dit: { encoderId: 'fixture', state: 'finished' } });
    const keptPlan = train.flashAdapterFile(planDir, 100);
    const keptDit = train.flashAdapterFile(ditDir, 75);
    const keptMusic = train.flashAdapterFile(musicDir, 100);
    const kept = [keptPlan, keptDit, keptMusic];
    const orphaned = path.join(ditDir, 'orphaned-32a9abb4-c8ff-4fa8-81d1-27488c1c05a1');
    fs.mkdirSync(orphaned);
    const oldRungs = [train.flashAdapterFile(musicDir, 50), train.flashAdapterFile(ditDir, 50),
      train.flashAdapterFile(orphaned, 110), train.flashStateFile(orphaned, 110),
      train.flashStateFile(musicDir, 50), train.flashStateFile(ditDir, 50), train.flashStateFile(ditDir, 62)];
    const resumeStates = [train.flashStateFile(planDir, 100), train.flashStateFile(ditDir, 75), train.flashStateFile(musicDir, 100)];
    for (const filename of [...kept, ...oldRungs, ...resumeStates]) fs.writeFileSync(filename, 'fixture');

    const saveTake = (folder: string, step: number, base = false) => preview.saveFlashTake(folder, {
      wav: Buffer.from('RIFF'),
      record: { id: String(step), step, base, file: '', seconds: 1, seed: 1, caption: 'c', ms: 1, ts: 1, extra: false, endedOnItsOwn: true },
    });
    const base = saveTake(dir, 0, true);
    const oldMusicTake = saveTake(dir, 50);
    const oldDitTake = saveTake(ditDir, 50);
    const keptDitTake = saveTake(ditDir, 100);
    const info = runs.readFlashRun(run)!;
    review.scoreFlashRung(ds, info, { step: 50, likeness: 4, corruption: 2, notes: 'good' });
    review.scoreFlashAlbum(ds, run, { score: 3 });

    // "Use this rung" moves the exported-to album (creating its preset) and any album on an older
    // rung of this dataset; an album on another dataset's adapter stays.
    const lireek = await import('../../db/lireekDb.js');
    const { pointFlashPresetsAt } = await import('./lyricStudioExport.js');
    const artist = lireek.getOrCreateArtist('Fixture');
    const [own, linked, other] = ['A', 'B', 'C'].map(n => Number(lireek.saveLyricsSet(Number(artist.id), n, 0, []).id));
    lireek.upsertPreset(linked, { adapterPath: 'keep', flashLmAdapterPath: train.flashAdapterFile(musicDir, 50) });
    lireek.upsertPreset(other, { flashLmAdapterPath: path.join(root, 'elsewhere.safetensors'), flashDitAdapterPath: keptDit });
    const early = runs.flashRungAdapters(run, dir, info.manifest, 50);
    assert.equal(early.flashDitAdapter, train.flashAdapterFile(ditDir, 50));
    pointFlashPresetsAt({ lyricsSetId: own }, [dir], early);
    const late = runs.flashRungAdapters(run, dir, info.manifest, 100);
    assert.equal(pointFlashPresetsAt({ lyricsSetId: own }, [dir], late), 2);
    assert.equal(lireek.getPreset(own)?.flash_lm_adapter_path, keptMusic);
    assert.equal(lireek.getPreset(linked)?.flash_lm_adapter_path, keptMusic);
    assert.equal(lireek.getPreset(linked)?.flash_plan_adapter_path, keptPlan);
    assert.equal(lireek.getPreset(linked)?.flash_dit_adapter_path, keptDit);
    assert.equal(lireek.getPreset(linked)?.adapter_path, 'keep', 'other columns survive');
    assert.equal(lireek.getPreset(other)?.flash_lm_adapter_path, path.join(root, 'elsewhere.safetensors'));
    // A save that does not send the column keeps it.
    lireek.upsertPreset(own, { adapterPath: 'x' });
    assert.equal(lireek.getPreset(own)?.flash_lm_adapter_path, keptMusic);
    assert.equal(lireek.getPreset(own)?.flash_plan_adapter_path, keptPlan);
    assert.equal(lireek.getPreset(own)?.flash_dit_adapter_path, keptDit);
    pointFlashPresetsAt({ lyricsSetId: own }, [dir], { ...late, flashPlanAdapter: '', flashDitAdapter: '' });
    assert.equal(lireek.getPreset(own)?.flash_plan_adapter_path, '');
    assert.equal(lireek.getPreset(own)?.flash_dit_adapter_path, '');
    pointFlashPresetsAt({ lyricsSetId: own }, [dir], late);

    const models = await import('../backends/flash/index.js');
    const { trainedLm, planAdapter, ditAdapter } = models.flashAdapterLmMeta([keptMusic])[keptMusic];
    assert.deepEqual({ trainedLm, planAdapter, ditAdapter }, { trainedLm: 'x', planAdapter: keptPlan, ditAdapter: keptDit });
    const plan = review.planFlashCleanup(info, 100, { count: 0, bytes: 0 });
    assert.deepEqual(plan.keptAdapters, late);
    assert.equal(plan.otherCheckpoints.count, oldRungs.length);
    assert.equal(plan.resume.count, resumeStates.length);
    assert.equal(plan.otherPreviews.count, 2);
    const cleanup = review.runFlashCleanup(info, 100, {
      caches: false, otherRuns: false, otherCheckpoints: true, resume: false, otherPreviews: true,
    });
    assert.ok(cleanup.freedBytes > 0);
    for (const filename of resumeStates) assert.ok(fs.existsSync(filename), filename);
    review.runFlashCleanup(info, 100, {
      caches: false, otherRuns: false, otherCheckpoints: false, resume: true, otherPreviews: false,
    });
    for (const filename of kept) assert.ok(fs.existsSync(filename), filename);
    for (const filename of [...oldRungs, ...resumeStates]) assert.ok(!fs.existsSync(filename), filename);
    assert.ok(fs.existsSync(path.join(preview.flashPreviewDir(dir), base.file)));
    assert.ok(fs.existsSync(path.join(preview.flashPreviewDir(ditDir), keptDitTake.file)));
    assert.ok(preview.listFlashPreviews(dir).find(record => record.file === oldMusicTake.file)?.pruned);
    assert.ok(preview.listFlashPreviews(ditDir).find(record => record.file === oldDitTake.file)?.pruned);

    await ladder.deleteFlashRun('ds1', run);
    assert.ok(!fs.existsSync(dir), 'the run folder is gone');
    assert.equal(lireek.getPreset(own)?.flash_lm_adapter_path, null, 'presets on the deleted run are cleared');
    assert.equal(lireek.getPreset(linked)?.flash_lm_adapter_path, null);
    assert.equal(lireek.getPreset(linked)?.flash_plan_adapter_path, '');
    assert.equal(lireek.getPreset(linked)?.flash_dit_adapter_path, '');
    assert.ok(lireek.getPreset(other)?.flash_lm_adapter_path);
    assert.equal(lireek.getPreset(other)?.flash_dit_adapter_path, '');
    assert.ok(!fs.existsSync(ditDir), 'the DiT run folder is gone');
    assert.equal(review.listFlashRungScores('ds1', run).length, 1, 'the rung score stays');
    assert.equal(review.listFlashRungScores('ds1', run)[0].likeness, 4);
    assert.equal(review.getFlashAlbumScore(run)?.score, 3, 'the album score stays');

    // A render that finishes after the delete cannot bring the folder back.
    const take = { wav: Buffer.from('RIFF'), record: { id: 't', step: 50, base: false, file: '', seconds: 1, seed: 1, caption: 'c', ms: 1, ts: 1, extra: false, endedOnItsOwn: true } };
    assert.throws(() => preview.saveFlashTake(dir, take), /run folder is gone/);
    assert.ok(!fs.existsSync(dir));
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
