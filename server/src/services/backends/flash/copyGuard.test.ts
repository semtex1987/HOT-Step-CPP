import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FLASH_COPY_RETRIES, FLASH_TRAINING_SCORES, flashGuardSeed, flashScoreCopy, guardFlashScore, readFlashTrainingScores } from './copyGuard.js';
import { saveFlashTrainingScores } from '../../training/flashPrepare.js';
import { abcCopyTokens } from './abcCopy.js';

// A melody of `n` notes drawn from a seed: steps and lengths vary, so runs only match when copied.
function melody(seed: number, n: number): string {
  const notes = ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'c', 'd', 'e', 'f', 'g'];
  let state = seed;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
  return Array.from({ length: n }, () => notes[next() % notes.length] + ['', '2', '/2'][next() % 3]).join(' ');
}
const score = (body: string) => `X:1\nM:4/4\nL:1/8\nQ:1/4=120\nV: Vocal\nV: Ins\nK:C\nV: Vocal\n${body}|\nV: Ins\nC8|\n`;

const trainedAbc = score(melody(1, 80));
const training = [{ id: 'a01', abc: trainedAbc }, { id: 'a02', abc: score(melody(2, 80)) }];
const tokens = () => training.map(s => ({ id: s.id, tokens: abcCopyTokens(s.abc) }));

test('a copied melody shares far more than 30 note steps; a fresh one shares a few', () => {
  const copied = flashScoreCopy(trainedAbc, tokens());
  assert.equal(copied.song, 'a01');
  assert.ok(copied.notes > 30, `copied shares ${copied.notes}`);
  assert.ok(flashScoreCopy(score(melody(99, 80)), tokens()).notes <= 5);
  assert.equal(flashScoreCopy('not a score', tokens()).notes, 0, 'an unreadable score shares nothing');
});

test('the guard keeps a clean first score and resamples a copied one on a new seed', async () => {
  const quiet = () => {};
  const clean = async (seed: number) => score(melody(seed, 80));
  const first = await guardFlashScore({ seed: 7, training: tokens(), write: clean, log: quiet });
  assert.deepEqual([first.seed, first.attempts], [7, 1], 'a clean score renders at the requested seed');

  const seen: number[] = [];
  const logs: string[] = [];
  const copiedOnce = async (seed: number) => { seen.push(seed); return seen.length === 1 ? trainedAbc : clean(seed); };
  const second = await guardFlashScore({ seed: 7, training: tokens(), write: copiedOnce, log: (_, text) => logs.push(text) });
  assert.deepEqual(seen, [7, flashGuardSeed(7, 1)]);
  assert.deepEqual([second.seed, second.attempts], [flashGuardSeed(7, 1), 2]);
  assert.match(logs[0], /Attempt 1, seed 7: \d+ note steps shared with a training score \(a01\), over 30\. Writing the score again/);
  assert.match(logs[1], /Attempt 2, seed \d+: \d note steps .*at most 30\. Rendering\./);
});

test('the retries are capped; the attempt sharing the fewest notes renders', async () => {
  const half = score(melody(1, 40) + ' ' + melody(5, 40));
  let calls = 0;
  const logs: string[] = [];
  const pick = await guardFlashScore({ seed: 3, training: tokens(), log: (_, text) => logs.push(text),
    write: async () => ++calls === 2 ? half : trainedAbc });
  assert.equal(calls, FLASH_COPY_RETRIES + 1);
  assert.equal(pick.seed, flashGuardSeed(3, 1), 'the second attempt copied the least');
  assert.ok(pick.notes > 30 && pick.notes < flashScoreCopy(trainedAbc, tokens()).notes);
  assert.match(logs.at(-1)!, /Every attempt shared over 30 note steps\. Rendering the closest to clean: seed \d+/);
});

test('a finished plan phase keeps its own training scores beside the adapter, once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-scores-'));
  try {
    const corpus = path.join(root, 'corpus'), plan = path.join(root, 'plan');
    fs.mkdirSync(corpus); fs.mkdirSync(plan);
    fs.writeFileSync(path.join(corpus, 'manifest.jsonl'), [
      { id: 'a01', abc: 'X:1\nK:C\nCDEF|' }, { id: 'a02', abc: '' }, { id: 'a03', abc: 'X:1\nK:G\nGABc|' }, { id: 'a04', abc: 'X:1\nK:D\nDEF|' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');
    assert.equal(saveFlashTrainingScores(corpus, plan), false, 'no songs.json: nothing to say which songs trained');
    fs.writeFileSync(path.join(plan, 'songs.json'), JSON.stringify({ train: ['a01', 'a02', 'a03'], holdout: ['a04'] }));
    assert.equal(saveFlashTrainingScores(corpus, plan), true);
    const saved = JSON.parse(fs.readFileSync(path.join(plan, FLASH_TRAINING_SCORES), 'utf8'));
    assert.deepEqual(saved.songs.map((s: { id: string }) => s.id), ['a01', 'a03'], 'trained, scored songs only');
    fs.writeFileSync(path.join(corpus, 'manifest.jsonl'), '');
    saveFlashTrainingScores(corpus, plan);
    assert.equal(JSON.parse(fs.readFileSync(path.join(plan, FLASH_TRAINING_SCORES), 'utf8')).songs.length, 2, 'a re-prepared corpus never overwrites it');
    assert.equal(readFlashTrainingScores(path.join(root, 'music', 'adapter-step000010.safetensors')), null, 'no copy beside it: no guard');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
