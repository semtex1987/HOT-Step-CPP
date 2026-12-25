import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { FLASH_PREVIEW_DEFAULTS, FLASH_RECIPE_DEFAULTS, type FlashLadderResponse } from '../../contracts/flashTraining.js';

test('Flash preview score is read from the requested run and take', async t => {
  const root = fs.mkdtempSync(path.join(process.cwd(), '.test-flash-preview-score-'));
  process.env.DATA_DIR = path.join(root, 'library');
  process.env.TRAINING_DIR = path.join(root, 'training');
  process.env.ACESTEPCPP_ADAPTERS = path.join(root, 'adapters');
  const { initDb, closeDb } = await import('../../db/database.js');
  const { insertDataset } = await import('../../services/training/datasetsRepo.js');
  const { writeFlashManifest } = await import('../../services/training/flashRuns.js');
  const { flashRunDir, flashDitRunDir } = await import('../../services/training/flashTrain.js');
  const { saveFlashTake, flashPreviewDir } = await import('../../services/training/flashPreview.js');
  const { mountFlashTrainingRoutes } = await import('./flash.js');

  initDb();
  const app = express();
  const router = express.Router();
  mountFlashTrainingRoutes(router);
  app.use('/api/training', router);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    closeDb();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/training/datasets`;

  const at = '2026-01-01T00:00:00.000Z';
  for (const id of ['fixture', 'other']) insertDataset({
    id, slug: id, name: 'Fixture', sourceDir: path.join(root, id), recursive: false, customTag: '', tagPosition: 'prepend',
    genreRatio: 0, defaultArtist: '', defaultAlbum: '', defaultGenre: '', defaultLanguage: 'en', sampleCount: 1,
    labeledCount: 1, excludedCount: 0, status: 'built', builtAt: at, datasetJsonPath: '', albumName: '', createdAt: at, updatedAt: at,
  });
  const run = 'fixture-20260101-120000';
  const dir = flashRunDir(run);
  const ditDir = flashDitRunDir(run);
  for (const folder of [dir, ditDir]) fs.mkdirSync(folder, { recursive: true });
  writeFlashManifest(dir, {
    version: 1, run, datasetId: 'fixture', datasetSlug: 'fixture', datasetName: 'Fixture', createdAt: 1,
    recipe: FLASH_RECIPE_DEFAULTS, preview: FLASH_PREVIEW_DEFAULTS, previewMode: 'off', lm: 'fixture',
    dit: { encoderId: 'fixture', state: 'finished' },
  });

  const score = 'X:1\nK:C\nC D E F|\n';
  const extraScore = 'X:1\nK:C\nG A B c|\n';
  const take = (folder: string, id: string, step: number, abc?: string, extra = false) =>
    saveFlashTake(folder, {
      wav: Buffer.from('RIFF'),
      record: { id, step, base: step === 0, file: '', seconds: 1, seed: 1, caption: '', ms: 1, ts: 1, extra, endedOnItsOwn: true, abc },
    });
  take(dir, 'base-id', 0, score);
  take(dir, 'old-id', 50);
  take(ditDir, 'main-id', 100, score);
  take(ditDir, 'extra-id', 100, extraScore, true);

  const findScore = (id: string, dataset = 'fixture', runName = run) =>
    fetch(`${url}/${dataset}/flash-previews/score?${new URLSearchParams({ run: runName, take: id })}`);
  const ladder = await (await fetch(`${url}/fixture/flash-previews?run=${run}`)).json() as FlashLadderResponse;
  assert.deepEqual(ladder.previews.map(row => [row.id, row.hasScore]), [
    ['base-id', true], ['old-id', false], ['main-id', true], ['extra-id', true],
  ]);
  assert.ok(ladder.previews.every(row => !('abc' in row)));
  for (const [id, abc] of [['base-id', score], ['main-id', score], ['extra-id', extraScore]]) {
    const res = await findScore(id);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { abc });
  }
  const missing = await findScore('old-id');
  assert.equal(missing.status, 404);
  assert.match((await missing.json() as { error: string }).error, /No ABC score/);
  assert.equal((await findScore('unknown-id')).status, 404);
  assert.equal((await findScore('base-id', 'other')).status, 404);
  assert.equal((await findScore('base-id', 'fixture', '../' + run)).status, 404);
  assert.equal((await findScore('../previews/base.wav.json')).status, 404);
  assert.equal((await findScore('..\\previews\\base.wav.json')).status, 404);

  // A preview directory redirected outside the DiT run is not a listing for that run.
  const outside = path.join(root, 'outside');
  fs.renameSync(flashPreviewDir(ditDir), outside);
  fs.symlinkSync(outside, flashPreviewDir(ditDir), 'junction');
  assert.equal((await findScore('extra-id')).status, 404);
});
