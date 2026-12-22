// flashDitPlateau.test.ts — the DiT stop meter on made-up losses with a known shape, and on a log's text.
import assert from 'node:assert/strict';
import test from 'node:test';
import { flashDitLevel, flashDitMeterPoint, flashDitTargetAt, parseFlashDitLog, type FlashDitLossRow } from './flashDitPlateau.js';

/** Losses that follow `shape(step)` in log units, with a song and flow-time effect and a little noise, all repeatable. */
function rows(steps: number, shape: (step: number) => number): FlashDitLossRow[] {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return Array.from({ length: steps }, (_, i) => {
    const song = `a0${i % 4}`, t = rnd();
    return { step: i + 1, song, t, loss: Math.exp(shape(i + 1) + 0.1 * (i % 4) + 0.3 * t + 0.03 * (rnd() - 0.5)) };
  });
}

test('a loss that falls fast then flattens reads level once the flat run fills a window', () => {
  const log = rows(2000, s => -0.4 * (1 - Math.exp(-s / 150)));
  assert.equal(flashDitMeterPoint(log, 800), undefined, 'under two windows of blocks there is nothing to read');
  const slow = rows(2000, s => -0.4 * (1 - Math.exp(-s / 500)));
  assert.equal(flashDitLevel(flashDitMeterPoint(slow, 1000)!), false, 'the fall is still in the last window');
  const late = flashDitMeterPoint(log, 1400)!;
  assert.ok(late.total > 0.25 && Math.abs(late.recent) < 0.03, `${late.total} ${late.recent}`);
  assert.equal(flashDitLevel(late), true);
});

test('a loss still falling steadily never reads level', () => {
  const log = rows(2000, s => -0.0004 * s);
  for (const step of [1000, 1400, 2000]) assert.equal(flashDitLevel(flashDitMeterPoint(log, step)!), false, String(step));
});

test('a loss that has not fallen never counts, even when flat', () => {
  const flat = rows(1500, () => 0);
  assert.equal(flashDitLevel(flashDitMeterPoint(flat, 1500)!), false);
  assert.equal(flashDitLevel({ recent: 0, total: -0.2 }), false);
  assert.equal(flashDitLevel({ recent: 0.001, total: 0.04 }), false, 'a gain inside the noise is no plateau');
});

test('only whole blocks count: a save partway through a block reads the blocks before it', () => {
  const log = rows(2000, s => -0.4 * (1 - Math.exp(-s / 150)));
  assert.deepEqual(flashDitMeterPoint(log, 1450), { ...flashDitMeterPoint(log, 1400)!, step: 1450 });
  assert.equal(flashDitMeterPoint(log.slice(0, 1250), 1500)!.step, 1500, 'a log that stops short reads what it has');
  assert.deepEqual({ ...flashDitMeterPoint(log.slice(0, 1250), 1500)!, step: 0 }, { ...flashDitMeterPoint(log, 1200)!, step: 0 });
});

test('the record gains each save once, and the first level save stops it', () => {
  const log = rows(2000, s => -0.4 * (1 - Math.exp(-s / 150)));
  let target = { curve: [] as ReturnType<typeof flashDitMeterPoint>[] } as import('../../contracts/flashTraining.js').FlashDitTarget;
  for (const step of [250, 500, 750, 1000, 1250, 1500, 1750, 2000]) target = flashDitTargetAt(target, log.slice(0, step), step);
  assert.deepEqual(target.curve.map(p => p.step), [1000, 1250]);
  assert.equal(target.stop, 1250, 'the loss is flat by 1000, so the second reading is level');
  assert.equal(flashDitTargetAt(target, log, 1500), target, 'a stopped DiT is left alone');
  const again = flashDitTargetAt({ curve: [] }, log, 600);
  assert.equal(flashDitTargetAt(again, log, 600), again, 'a save read twice is the same record');
  assert.equal(flashDitTargetAt({ curve: [] }, log, 300).curve.length, 0, 'too early to read');
});

test('a log line without a usable loss or sample label is skipped, and a torn line too', () => {
  const text = [
    '{"step": 1, "loss": 0.5, "last": "a01@2030 t=0.42"}',
    '{"step": 2, "loss": 0, "last": "a02@10 t=0.1"}',
    '{"step": 3, "loss": 0.4}',
    '{"step": 4, "loss": 0.3, "last": "a03@77 t=1.00"}',
    '{"step": 5, "loss": 0.2, "last": "a0',
  ].join('\n');
  assert.deepEqual(parseFlashDitLog(text), [
    { step: 1, loss: 0.5, song: 'a01', t: 0.42 }, { step: 4, loss: 0.3, song: 'a03', t: 1 },
  ]);
});
