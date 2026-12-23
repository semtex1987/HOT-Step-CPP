// flashFollow.test.ts — the comparison behind the score check's marks, and what the marks make of it.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { FlashFollowReading } from '../../contracts/flashTraining.js';
import { compareFollow, flashFollowResult, flashFollowStops, followNotes, type FollowNote, type FollowNotes } from './flashFollow.js';

// 60 bars of 2 s at 120 bpm, a note every half second, picked by a seed.
const NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
function tune(seed: number, rests = 0): string {
  let state = seed;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8;
  return ['z8|'.repeat(rests), ...Array.from({ length: 60 - rests }, () => Array.from({ length: 4 }, () => `${NAMES[next() % 7]}2`).join(' ') + '|')].join('');
}
const score = (vocal: string, instruments: string) =>
  followNotes(`X:1\nM:4/4\nL:1/8\nQ:1/4=120\nK:C\nV:Vocal\n${vocal}\nV:Ins\n${instruments}\n`);
const later = (notes: FollowNote[], seconds: number): FollowNote[] => notes.map(([a, b, p]) => [a + seconds, b + seconds, p]);

test('a render is compared with its own score, voice by voice', () => {
  const written = score(tune(1), tune(2));
  assert.deepEqual(written.vocal.slice(0, 2).map(([a, b]) => [a, b]), [[0, 0.5], [0.5, 1]], 'notes are timed from the tempo');

  const same = compareFollow(written, written);
  assert.ok(same.vocal! > 0.99 && same.instruments! > 0.99 && same.late! > 0.99, JSON.stringify(same));

  const wrong = compareFollow(written, { ...written, vocal: score(tune(9), '').vocal });
  assert.ok(wrong.vocal! < 0.6 && wrong.late! < 0.6, `another tune reads ${wrong.vocal}, ${wrong.late}`);
  assert.equal(wrong.instruments, same.instruments, 'the instruments are judged on their own');

  // 12 s late is past the 6 s the main measure allows, and still the written tune.
  const late = compareFollow(written, { ...written, vocal: later(written.vocal, 12) });
  assert.ok(late.vocal! < 0.7 && late.late! > 0.9, `a late singer reads ${late.vocal}, ${late.late}`);

  assert.equal(compareFollow(written, { ...written, vocal: [] }).vocal, 0, 'a singer who never came in scores nothing');
  const instrumental: FollowNotes = { ...written, vocal: [] };
  assert.equal(compareFollow(instrumental, instrumental).vocal, null, 'a score without a tune says nothing about the singer');
});

test('marks: both songs, ties, a late singer, and songs that cannot judge', () => {
  const r = (vocal: number | null, instruments: number | null, late: number | null = 0.3): FlashFollowReading => ({ seed: 1, vocal, instruments, late });
  const good = r(0.95, 0.9);
  const marks = (base: FlashFollowReading[], ...steps: FlashFollowReading[][]) => flashFollowResult({ songs: [],
    readings: { 0: base, ...Object.fromEntries(steps.map((s, i) => [i + 1, s])) } }, steps.map((_, i) => i + 1))!;

  const all = marks([good, good], [good, good], [r(0.84, 0.69), good], [r(0.5, 0.9, 0.75), good], [r(0.83, 0.9), good], [r(0.5, 0.9), r(0.6, 0.2)], [r(0.9, 0.5), r(0.9, 0.5)], [good, good]);
  assert.deepEqual(all.steps.map(s => s.mark), ['follows', 'follows', 'follows', 'partly', 'loses', 'partly', 'follows']);
  assert.equal(all.lastFollowing, 7);

  const oneSong = marks([good, r(0.5, 0.9)], [good, r(0.1, 0.1)], [r(0.5, 0.9), good]);
  assert.deepEqual(oneSong.steps.map(s => s.mark), ['follows', 'loses'], 'a song the base LM loses is left out');
  assert.equal(oneSong.steps[0].songs[1].judges, false);

  assert.deepEqual(marks([r(0.5, 0.9), r(0.5, 0.9)], [good, good]).steps.map(s => s.mark), ['unknown']);
  const failed = { ...r(null, null, null), error: 'no key' };
  assert.deepEqual(marks([good, good], [failed, failed], [failed, r(0.2, 0.2)]).steps.map(s => s.mark), ['unknown', 'loses'], 'a failed transcription never counts');
  assert.deepEqual(marks([good, r(null, 0.9, null)], [r(0.2, 0.9), r(null, 0.9, null)]).steps.map(s => s.mark), ['loses'], 'a score nobody sings in does not vouch for the singer');
  assert.deepEqual(marks([r(null, 0.9, null)], [r(null, 0.9, null)], [r(null, 0.4, null)]).steps.map(s => s.mark), ['follows', 'loses'], 'an instrumental is judged on its instruments');
  assert.equal(flashFollowResult({ songs: [], readings: { 5: [good, good] } }, [5]), undefined, 'nothing is marked before the base LM is tested');
  assert.deepEqual(marks([good, good]).steps, []);
});

test('the stop needs two misses in a row, and a missing answer breaks the row', () => {
  const r = (vocal: number, error?: string): FlashFollowReading => ({ seed: 1, vocal, instruments: 0.9, late: 0.3, ...(error ? { error } : {}) });
  const good = [r(0.95), r(0.95)], half = [r(0.95), r(0.5)], bad = [r(0.5), r(0.5)], none = [r(0, 'x'), r(0, 'x')];
  /** The save a run with these readings stops at. */
  const stopsAt = (base: FlashFollowReading[], ...saves: Array<FlashFollowReading[] | undefined>) => {
    const steps = saves.map((_, i) => (i + 1) * 200);
    const result = flashFollowResult({ songs: [], readings: { 0: base, ...Object.fromEntries(saves.flatMap((s, i) => s ? [[steps[i], s]] : [])) } }, steps);
    return steps.find((_, i) => flashFollowStops(result, steps.slice(0, i + 1)));
  };
  assert.equal(stopsAt(good, good, half, bad, good), 600);
  assert.equal(stopsAt(good, good, bad, good, bad, bad), 1000, 'one bad save is forgiven');
  assert.equal(stopsAt(good, bad), undefined);
  assert.equal(stopsAt(good, bad, none, bad), undefined);
  assert.equal(stopsAt(good, bad, undefined, bad, bad), 800);
  assert.equal(stopsAt(bad, bad, bad, bad), undefined, 'a base LM that loses the songs too judges nothing');
  assert.equal(flashFollowStops(undefined, [200, 400]), false);
});
