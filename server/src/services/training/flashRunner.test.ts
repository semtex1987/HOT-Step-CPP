import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relayFlashPlanStep } from './flashRunner.js';
import type { TrainingJob } from './labelingQueue.js';

test('Plan and score steps emit separate live loss metrics and progress', () => {
  const job = { events: [], listeners: new Set(), done: 0, total: 100, failed: 0,
    phase: 'plan-score', currentSampleId: null, engineQueueDepth: 0 } as unknown as TrainingJob;
  assert.equal(relayFlashPlanStep(job, { stage: 'score', step: 1, loss: 2.5, lr: 0.001, step_ms: 120 }, 100), true);
  assert.equal(relayFlashPlanStep(job, { stage: 'plan', step: 4, loss: 1.5, lr: 0.001, step_ms: 100 }, 100), true);
  const metrics = job.events.filter(e => e.type === 'metric');
  assert.deepEqual(metrics.map(e => ({ mode: e.mode, loss: e.loss, step: e.step, total: e.totalSteps })), [
    { mode: 'flash-plan-score', loss: 2.5, step: 1, total: 100 },
    { mode: 'flash-plan', loss: 1.5, step: 4, total: 100 },
  ]);
  assert.equal(job.done, 4);
  assert.equal(job.events.filter(e => e.type === 'progress').length, 2);
  assert.equal(relayFlashPlanStep(job, { stage: 'plan', step: 5, loss: NaN }, 100), false);
  assert.equal(job.done, 4);
});
