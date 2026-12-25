import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyYue2StyleTemplate, stripYue2Bpm, yue2StyleSelfCheck } from './style.js';

test('branch table still matches the engine', () => {
  assert.deepEqual(yue2StyleSelfCheck(), []);
});

// #238 is fixed at the origin (the create path no longer prefixes the trigger for
// YuE2), so a bare "<trigger>, " is caption content and must survive.
test('a first genre equal to the trigger word is kept without adding an opener', () => {
  assert.equal(applyYue2StyleTemplate({ trigger: 'rock', caption: 'rock, pop' }), 'rock, pop');
});

test('a trigger already at the start is not prefixed', () => {
  assert.equal(applyYue2StyleTemplate({ trigger: 'tag', caption: 'TAG, synths', bpm: 100 }), 'TAG, synths 100 BPM.');
  assert.equal(applyYue2StyleTemplate({ trigger: 'tag', caption: 'tagged synths' }), 'tag, in the style of tag. tagged synths');
});

test('an already composed caption keeps a first genre equal to the trigger word', () => {
  const composed = 'rock, in the style of rock. rock, pop';
  assert.equal(applyYue2StyleTemplate({ trigger: 'rock', caption: composed }), composed);
});

test('#238: the trigger appears once in the opener when the caption carries none', () => {
  const style = applyYue2StyleTemplate({ trigger: 't', caption: 'warm synths' });
  assert.equal(style, 't, in the style of t. warm synths');
  assert.equal(style.split('t,').length - 1, 1);
});

test('stays idempotent', () => {
  const once = applyYue2StyleTemplate({ trigger: 't', caption: 't, rock' });
  assert.equal(applyYue2StyleTemplate({ trigger: 't', caption: once }), once);
});

test('#391: a BPM followed by more text is stripped, anywhere in the caption', () => {
  assert.deepEqual(stripYue2Bpm('dark trap, 128 BPM, deep 808 bass'), { caption: 'dark trap, deep 808 bass', bpms: ['128'] });
  assert.deepEqual(stripYue2Bpm('128bpm, lofi. 90.5 BPM tape hiss'), { caption: 'lofi. tape hiss', bpms: ['128', '90.5'] });
  assert.deepEqual(stripYue2Bpm('no tempo here, 808s'), { caption: 'no tempo here, 808s', bpms: [] });
});
