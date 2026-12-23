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

const sungBars = 'C8|D8|E8';
const sungLyrics = '[Verse]\nWe sing';

test('the guard rewrites late or missing vocals even without training scores', async () => {
  for (const [body, expected] of [
    ['Z17|Z4|' + sungBars, /vocals start at 42\.0 s.*over 40 s/i],
    ['C8|Z20|' + sungBars, /vocals start at 42\.0 s.*over 40 s/i],
    ['Z20|z2C6|D8|E8', /vocals start at 40\.5 s.*over 40 s/i],
    ['Z30', /vocals never start/i],
    ['C8|Z30', /vocals never start/i],
    [null, /vocals never start/i],
  ] as const) {
    const late = body === null ? score('Z30').replace('V: Vocal\nZ30|\n', '') : score(body);
    const seen: number[] = [];
    const logs: string[] = [];
    const pick = await guardFlashScore({ seed: 7, lyrics: sungLyrics, training: null,
      write: async seed => { seen.push(seed); return seen.length === 1 ? late : score('Z20|' + sungBars); },
      log: (_, text) => logs.push(text),
    });
    assert.deepEqual(seen, [7, flashGuardSeed(7, 1)], String(body));
    assert.equal(pick.seed, seen[1]);
    assert.match(logs[0], expected);
    assert.match(logs[0], /Writing the score again/);
    assert.match(logs[1], /vocals start at 40\.0 s.*Rendering/i);
  }
});

test('empty and tag-only lyrics skip the vocal check, preserving the copy check', async () => {
  for (const lyrics of ['', ' [Intro]\n\n[Instrumental] [Break]\n[Outro] ']) {
    const write = async () => { throw new Error('an instrumental without training scores needs no score check'); };
    const skipped = await guardFlashScore({ seed: 7, lyrics, training: null, write, log: () => {} });
    assert.deepEqual([skipped.seed, skipped.attempts], [7, 0]);
    const checked = await guardFlashScore({ seed: 7, lyrics, training: tokens(), log: () => {},
      write: async seed => seed === 7 ? trainedAbc : score('Z30'),
    });
    assert.deepEqual([checked.seed, checked.attempts], [flashGuardSeed(7, 1), 2]);
  }
});

test('a scored vocal start exactly at 40 seconds keeps the requested seed', async () => {
  const abc = score('Z13|' + sungBars).replace('Q:1/4=120', 'Q:1/4=78');
  const logs: string[] = [];
  const pick = await guardFlashScore({ seed: 7, lyrics: sungLyrics, training: tokens(),
    write: async () => abc, log: (_, text) => logs.push(text),
  });
  assert.deepEqual([pick.seed, pick.attempts], [7, 1]);
  assert.match(logs[0], /vocals start at 40\.0 s.*Rendering/i);
});

test('an unreadable score is allowed through without a late-vocal warning', async () => {
  for (const abc of ['', 'not a score', score('?invalid text?'), score('Z1000000000')]) {
    const logs: Array<[string, string]> = [];
    const pick = await guardFlashScore({ seed: 7, lyrics: sungLyrics, training: null,
      write: async () => abc, log: (level, text) => logs.push([level, text]),
    });
    assert.deepEqual([pick.seed, pick.attempts], [7, 1]);
    assert.equal(logs[0][0], 'INFO');
    assert.match(logs[0][1], /vocal timing unavailable.*Rendering/i);
  }
});

test('when every score fails, a copy pass takes priority and earliest vocals break the tie', async () => {
  const copied = melody(1, 80);
  const candidates = [score(copied + '|' + sungBars), score('Z30'), score('Z28|' + sungBars), score('Z22|' + sungBars)];
  const seen: number[] = [];
  const logs: string[] = [];
  const pick = await guardFlashScore({ seed: 7, lyrics: sungLyrics, training: tokens(),
    write: async seed => { seen.push(seed); return candidates[seen.length - 1]; },
    log: (_, text) => logs.push(text),
  });
  assert.deepEqual(seen, candidates.map((_, k) => flashGuardSeed(7, k)));
  assert.deepEqual([pick.seed, pick.attempts, pick.notes], [seen[3], FLASH_COPY_RETRIES + 1, 0]);
  assert.match(logs[0], /over 30.*vocals start at 0\.0 s/i);
  assert.match(logs.at(-1)!, /Rendering the closest to clean.*vocals start at 44\.0 s/i);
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
    assert.equal(readFlashTrainingScores(path.join(root, 'music', 'adapter-step000010.safetensors')), null, 'no training scores beside the adapter');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
