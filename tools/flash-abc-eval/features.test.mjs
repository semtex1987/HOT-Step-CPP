import assert from 'node:assert/strict';
import test from 'node:test';
import { distance, features, longestShared, meanCI, profile, tonic } from './features.mjs';

const tune = (k, body) => `X:1\nM:4/4\nL:1/8\nQ:1/4=100\nV: Vocal\nV: Ins\nK:${k}\nV: Vocal\n${body}\nV: Ins\n${body}\n`;
const climb = tune('C', 'CDEF GABc|cBAG FEDC|CDEF GABc|cBAG FEDC|');
const leaps = tune('C', 'C2c2 C2c2|G,2g2 G,2g2|C2c2 C2c2|G,2g2 G,2g2|');

test('features: key-normalised degrees, intervals and lengths per voice', () => {
  assert.equal(tonic('K:F#m'), 6);
  const f = features(climb);
  assert.ok(f.voc && f.ins);
  assert.ok(f.voc.degree[0] > 0.2, 'C is the tonic of a C tune');
  assert.deepEqual(f.intervals.voc.slice(0, 3), [2, 2, 1]);
  const g = features(tune('G', 'GABc defg|gfed cBAG|GABc defg|gfed cBAG|'));
  assert.deepEqual(g.voc.degree.map((x) => x.toFixed(3)), f.voc.degree.map((x) => x.toFixed(3)), 'the same tune in G has the same degrees');
});

test('distance: a tune is nearer its own kind than a different one', () => {
  const steps = profile([features(climb)]), jumps = profile([features(leaps)]);
  const f = features(climb);
  assert.ok(distance(f, steps) < distance(f, jumps));
  assert.equal(distance(f, steps), 0);
});

test('longestShared finds a copied run; meanCI brackets the mean', () => {
  assert.equal(longestShared([1, 2, 3, 4, 9], [0, 2, 3, 4, 7]), 3);
  const c = meanCI([1, 2, 3, 4, 5]);
  assert.equal(c.mean, 3);
  assert.ok(c.lo <= 3 && c.hi >= 3 && c.lo >= 1 && c.hi <= 5);
});

test('chords: Vocal-voice symbols give key-relative roots, qualities and movements', async () => {
  const abc = 'X:1\nM:4/4\nL:1/8\nQ:1/4=100\nK:G\nV: Vocal\n"G"G4 "Em"E4|"C"c4 "D7"d4|"G"G4 "Em"E4|"C"c4 "D7"d4|\nV: Ins\n"F"F8|\n';
  const { chords } = await import('./features.mjs').then((m) => ({ chords: m.chords }));
  assert.deepEqual(chords(abc).slice(0, 4), [[7, 0], [4, 1], [0, 0], [2, 2]], 'the Ins voice chord is ignored');
  const f = features(abc);
  assert.ok(f.chd.root[0] > 0.2 && f.chd.quality[1] > 0.2 && f.chd.quality[2] > 0.2);
});
