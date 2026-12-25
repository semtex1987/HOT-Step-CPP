import assert from 'node:assert/strict';
import test from 'node:test';
import { abcMismatch, useSongInfo, yue2Mismatch } from './abcMismatch';

test('compares the actual style tail and honours fields that replace it', () => {
  const abc = 'X:1\nQ:1/4=90\nK:C#\nC|';
  assert.equal(yue2Mismatch(abc, '', 0, 'piano 100 BPM, key of Db major.', true, false).differs, true);
  assert.equal(yue2Mismatch(abc, 'C# major', 90, 'piano 100 BPM, key of Db major.', true, false).differs, true);
  assert.equal(yue2Mismatch(abc, 'C# major', 90, 'piano 100 BPM, key of Db major.', true, false, true).differs, false);
  assert.equal(yue2Mismatch(abc, '', 0, 'piano 100 BPM, key of Db major.', false, false).differs, false);
});

test('Song Info transposes the score and updates its tempo, refusing mode changes', () => {
  const abc = 'X:1\nQ:1/4=90\nK:C\nC D|';
  const moved = useSongInfo(abc, 'D major', 100);
  assert.equal(moved.semitones, 2);
  assert.match(moved.abc, /Q:1\/4=100\nK:D\nD E\|/);
  assert.equal(moved.key, 'D major');
  assert.throws(() => useSongInfo(abc, 'C minor', 90), /different modes/);
  const tempo = useSongInfo(abc, 'C major', 100);
  assert.equal(tempo.abc, abc.replace('Q:1/4=90', 'Q:1/4=100'));
  assert.match(useSongInfo('X:1\nK:C\nC|', 'C major', 100).abc, /Q:1\/4=100\nK:C/);
  const enharmonic = useSongInfo('X:1\nK:Db\nD|', 'C# major', 0);
  assert.equal(enharmonic.key, 'Db major');
});

test('YuE2 compares the actual ABC key spelling', () => {
  assert.equal(abcMismatch('K:C#\nC2|', 'C# major', 0, true).keyDiffers, false);
  assert.equal(abcMismatch('K:C#\nC2|', 'Db major', 0, true).keyDiffers, true);
  assert.equal(abcMismatch('K:Bb\nB2|', 'A# major', 0, true).scoreKey, 'Bb major');
  assert.equal(abcMismatch('K:Cb\nC2|', 'B major', 0, true).keyDiffers, true);
});

test('compares and syncs opening ABC metadata', () => {
  const abc = 'X:1\nQ:1/4=74\nK:Bb\nB2|';
  assert.deepEqual(abcMismatch(abc, 'D major', 72), { scoreKey: 'A# major', scoreBpm: 74, keyDiffers: true, bpmDiffers: true });
  assert.equal(abcMismatch(abc, 'A# major', 74).keyDiffers, false);
  assert.equal(abcMismatch(abc, 'Bb major', 74).bpmDiffers, false);
  assert.equal(abcMismatch(abc, '', 0).keyDiffers, false);
  assert.equal(abcMismatch('Q:1/8=148\nK:Am\nA2|', 'A minor', 74).bpmDiffers, false);
  assert.equal(abcMismatch('K:C\nQ:1/4=90\nC2|', 'C major', 80).scoreBpm, 0);
  assert.equal(abcMismatch('Q:1/4=74\nK:Dmix\nD2|', 'D major', 74).scoreKey, '');
});
