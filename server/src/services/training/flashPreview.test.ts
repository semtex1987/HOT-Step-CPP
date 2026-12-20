import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = fs.mkdtempSync(path.join(process.cwd(), '.test-flash-preview-'));
process.env.TRAINING_DIR = path.join(root, 'training');
process.env.DATA_DIR = path.join(root, 'library');
const { resolveFlashPreviewPrompt } = await import('./flashPreview.js');
const { PUSHED_PREVIEW_LYRICS } = await import('./yue2JointTrainRunner.js');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const sample = (over: Record<string, unknown>) => ({
  sampleId: 'a', filename: 'a.wav', tagTitle: '', caption: '', genre: '', isInstrumental: false, lyrics: '',
  excluded: false, fileMissing: false, ...over,
}) as any;
const samples = [
  sample({ sampleId: 'i', filename: 'intro.wav', caption: 'ambient intro', isInstrumental: true }),
  sample({ sampleId: 's', filename: 'song.wav', tagTitle: 'Song', caption: 'loud rock', lyrics: '[verse]\nla' }),
];

test('no track picked: the first sung track\'s caption with Lyric Studio lyrics, else the track\'s own', () => {
  const withGen = fs.mkdtempSync(path.join(root, 'gen-'));
  fs.writeFileSync(path.join(withGen, PUSHED_PREVIEW_LYRICS), JSON.stringify({ id: 7, title: 'New One', lyrics: '[chorus]\nnew words' }));
  assert.deepEqual(resolveFlashPreviewPrompt({ sourceDir: withGen }, samples, {}),
    { songId: 's', title: 'New One', caption: 'loud rock', lyrics: '[chorus]\nnew words', generationId: 7 });
  assert.deepEqual(resolveFlashPreviewPrompt({ sourceDir: withGen }, samples, { lyricsSource: 'dataset' }),
    { songId: 's', title: 'Song', caption: 'loud rock', lyrics: '[verse]\nla' }, 'dataset lyrics skip the generation');
  assert.deepEqual(resolveFlashPreviewPrompt({ sourceDir: path.join(root, 'none') }, samples, {}),
    { songId: 's', title: 'Song', caption: 'loud rock', lyrics: '[verse]\nla' }, 'no generation falls back to the track');
  assert.deepEqual(resolveFlashPreviewPrompt({ sourceDir: withGen }, samples, { songId: 'i' }),
    { songId: 'i', title: 'intro.wav', caption: 'ambient intro', lyrics: '[Instrumental]' }, 'a picked track gives both');
});
