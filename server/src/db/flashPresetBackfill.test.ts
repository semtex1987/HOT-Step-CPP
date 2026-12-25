// flashPresetBackfill.test.ts — Flash rungs picked before presets had the column reach their album once.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('startup fills empty Flash preset slots from earlier picks, once', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-backfill-'));
  process.env.DATA_DIR = root;
  process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
  const { initDb, closeDb, getDb } = await import('./database.js');
  const Database = (await import('better-sqlite3')).default;
  const { flashAdapterFile, flashRunDir, flashDitRunDir } = await import('../services/training/flashTrain.js');
  const { writeFlashManifest } = await import('../services/training/flashRuns.js');
  const { FLASH_RECIPE_DEFAULTS, FLASH_PREVIEW_DEFAULTS } = await import('../contracts/flashTraining.js');
  const lireek = await import('./lireekDb.js');
  const { insertDataset, updateDataset } = await import('../services/training/datasetsRepo.js');
  try {
    initDb();
    const artist = lireek.getOrCreateArtist('Fixture');
    const [fresh, held, kept] = ['A', 'B', 'C'].map(n => Number(lireek.saveLyricsSet(Number(artist.id), n, 0, []).id));
    const at = '2026-01-01T00:00:00.000Z';
    for (const [id, ls] of [['d1', fresh], ['d2', held], ['d3', kept]] as const) {
      insertDataset({ id, slug: id, name: id, sourceDir: id, recursive: false, customTag: '', tagPosition: 'prepend', genreRatio: 0,
        defaultArtist: '', defaultAlbum: '', defaultGenre: '', defaultLanguage: 'en', sampleCount: 1, labeledCount: 1, excludedCount: 0,
        status: 'built', builtAt: at, datasetJsonPath: '', albumName: '', createdAt: at, updatedAt: at });
      updateDataset(id, { lyricsSetId: ls });
    }
    lireek.upsertPreset(held, { adapterPath: 'keep' });
    lireek.upsertPreset(kept, { flashLmAdapterPath: 'hand-picked' });
    lireek.setSetting('flash_lm_linked', JSON.stringify({ d1: 'r1', d2: 'r2', d3: 'r3', gone: 'r4' }));
    getDb().prepare("DELETE FROM settings WHERE key = 'flash_presets_backfilled'").run();
    closeDb();

    initDb();
    assert.equal(lireek.getPreset(fresh)?.flash_lm_adapter_path, 'r1', 'an album without a preset gets one');
    assert.equal(lireek.getPreset(held)?.flash_lm_adapter_path, 'r2');
    assert.equal(lireek.getPreset(held)?.adapter_path, 'keep');
    assert.equal(lireek.getPreset(kept)?.flash_lm_adapter_path, 'hand-picked', 'a filled slot is left alone');

    lireek.upsertPreset(held, { flashLmAdapterPath: null });
    closeDb();
    initDb();
    assert.equal(lireek.getPreset(held)?.flash_lm_adapter_path, null, 'it runs once');

    const run = 'fixture-run';
    const dir = flashRunDir(run);
    const ditDir = flashDitRunDir(run);
    const music = flashAdapterFile(path.join(dir, 'music'), 100);
    const plan = flashAdapterFile(path.join(dir, 'plan'), 200);
    const dit = flashAdapterFile(ditDir, 75);
    for (const file of [music, plan, dit]) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'adapter');
    }
    const recipe = { ...FLASH_RECIPE_DEFAULTS, steps: 200 };
    writeFlashManifest(dir, { version: 1, run, datasetId: 'd1', datasetSlug: 'd1', datasetName: 'Fixture', createdAt: 1,
      recipe, preview: FLASH_PREVIEW_DEFAULTS, previewMode: 'off', lm: 'x',
      phases: { plan: { recipe, checkpointStep: 200 }, music: { steps: 200 } }, dit: { encoderId: 'x', state: 'finished' } });
    lireek.upsertPreset(fresh, { flashLmAdapterPath: music });
    lireek.upsertPreset(held, { flashLmAdapterPath: music, flashPlanAdapterPath: null });
    lireek.upsertPreset(kept, { flashLmAdapterPath: music, flashDitAdapterPath: 'custom.safetensors' });
    const backupDir = path.join(path.dirname(getDb().name), 'backups');
    closeDb();

    initDb();
    assert.equal(lireek.getPreset(fresh)?.flash_plan_adapter_path, plan);
    assert.equal(lireek.getPreset(fresh)?.flash_dit_adapter_path, dit);
    assert.equal(lireek.getPreset(held)?.flash_plan_adapter_path, '', 'explicit None stays empty');
    assert.equal(lireek.getPreset(held)?.flash_dit_adapter_path, dit);
    assert.equal(lireek.getPreset(kept)?.flash_dit_adapter_path, 'custom.safetensors');
    assert.equal(lireek.getPreset(kept)?.flash_plan_adapter_path, plan);
    const files = fs.readdirSync(backupDir);
    assert.equal(files.length, 1);
    const backup = new Database(path.join(backupDir, files[0]), { readonly: true, fileMustExist: true });
    try {
      assert.equal(backup.pragma('integrity_check', { simple: true }), 'ok');
      const row = backup.prepare('SELECT flash_plan_adapter_path AS plan, flash_dit_adapter_path AS dit FROM album_presets WHERE lyrics_set_id = ?').get(fresh);
      assert.deepEqual(row, { plan: null, dit: null });
    } finally { backup.close(); }
    closeDb();
    initDb();
    assert.deepEqual(fs.readdirSync(backupDir), files);
  } finally {
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
