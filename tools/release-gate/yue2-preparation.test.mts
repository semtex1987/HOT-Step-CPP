import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { trainingSnapshotSchema } from '../../server/src/contracts/trainingOperation.js';
import { yue2PreparationPayloadSchema } from '../../server/src/contracts/trainingPreparation.js';
import { resolveRecipe } from '../../server/src/services/training/recipes/operations.js';
import { validateYue2AitkPrepareOptions } from '../../server/src/services/training/yue2AitkPrepareRunner.js';
import {
  Yue2PreparationPipeline, type Yue2PreparationAdapter,
} from '../../server/src/services/training/yue2PreparationPipeline.js';

test('the server prepares a fresh dataset before dispatching the five-step AITK run', { timeout: 5000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gate-yue2-preparation-'));
  try {
    const legacyManifest = path.join(dir, 'yue2_preprocess.json');
    const model = path.join(dir, 'model.gguf');
    writeFileSync(model, 'fixture');
    const options = {
      legacyManifest, checkpoint: model, tokenizer: model, output: path.join(dir, 'prepared'),
      models: { vae: model, semantic: model, sheetsage: model }, lyricTiming: false,
    };
    assert.equal(validateYue2AitkPrepareOptions(options), `legacy manifest is missing: ${legacyManifest}`);

    const started: Parameters<Yue2PreparationAdapter['start']>[1][] = [];
    const adapter: Yue2PreparationAdapter = {
      datasetRevision: async () => 'dataset-rev',
      sourceRevision: async () => 'source-rev',
      admission: async () => {},
      artifacts: async () => ({
        preprocess: { done: false, captionModeOk: false }, tokenize: { done: false },
        sheet: { done: false }, align: { done: false, stemsReady: 0 }, minted: { present: false },
        narCompleted: false, arCompleted: false,
      }),
      start: async (_snapshot, stage, body) => {
        started.push(stage);
        if (stage === 'joint') {
          assert.equal(validateYue2AitkPrepareOptions(options), null);
          assert.deepEqual([body.trainingMethod, body.steps, body.saveEvery, body.autoPrepare, body.lyricTiming],
            ['aitk', 5, 5, true, false]);
        }
        return stage;
      },
      job: async (_snapshot, stage) => {
        if (stage === 'latents') writeFileSync(legacyManifest, JSON.stringify({ sources: [{ source: 'audio.wav' }] }));
        return { status: 'done' };
      },
      cancel: async () => {},
    };

    const snapshot = trainingSnapshotSchema(yue2PreparationPayloadSchema).parse({
      version: 1, operation: { kind: 'yue2-preparation', idempotencyKey: 'gate' },
      worker: { kind: 'local' }, dataset: { id: 'dataset', revision: 'dataset-rev' },
      sources: [{ kind: 'dataset-sources', id: 'dataset', revision: 'source-rev' }],
      payload: {
        mode: 'train-after-preparation', stages: ['latents', 'codes', 'sheet', 'joint'], trigger: '', lyricTiming: false,
        recipes: { joint: { version: 1, overrides: {
          trainingMethod: 'aitk', method: 'tuned', steps: 5, saveEvery: 5, autoPrepare: true,
          lyricTiming: false, preview: { enabled: false }, stopEngine: true,
        } } },
      },
    });
    const { execution } = resolveRecipe('yue2-joint', snapshot.payload.recipes.joint!.overrides);
    const runner = new Yue2PreparationPipeline(dir, adapter);
    const run = await runner.start(snapshot, { joint: execution });
    for (let i = 0; i < 100 && run.status === 'running'; i++) await sleep(10);
    assert.equal(run.status, 'done', run.error ?? undefined);
    assert.deepEqual(started, ['latents', 'codes', 'sheet', 'joint']);
    assert.deepEqual(run.stages.map(stage => stage.status), ['done', 'done', 'done', 'done']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
