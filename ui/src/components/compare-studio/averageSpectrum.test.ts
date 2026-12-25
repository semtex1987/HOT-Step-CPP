import assert from 'node:assert/strict';
import { test } from 'node:test';
import { averageSpectrum, FFT_SIZE } from './averageSpectrum';

const SAMPLE_RATE = 48_000;
const TONE_BIN = 128;

function tone(length: number, start = 0): Float32Array {
  const samples = new Float32Array(length);
  for (let index = start; index < length; index++) {
    samples[index] = Math.sin(2 * Math.PI * TONE_BIN * index / FFT_SIZE);
  }
  return samples;
}

function audio(...channels: Float32Array[]): AudioBuffer {
  return {
    getChannelData: (channel: number) => channels[channel],
    length: channels[0].length,
    numberOfChannels: channels.length,
    sampleRate: SAMPLE_RATE,
  } as AudioBuffer;
}

test('a bin-centred full-scale tone measures 0 dBFS even in opposite-phase stereo', async () => {
  const left = tone(FFT_SIZE * 2);
  const input = audio(left, left.map(value => -value));
  const signal = new AbortController().signal;
  const result = await averageSpectrum(input, signal);
  assert.equal(result.binHz, SAMPLE_RATE / FFT_SIZE);
  assert.ok(Math.abs(result.averageDb[TONE_BIN]) < 0.0001);
  assert.ok(Math.abs(result.peakDb[TONE_BIN]) < 0.0001);
  assert.ok(result.averageDb[TONE_BIN + 8] < -100);
  assert.equal(await averageSpectrum(input, signal), result);
});

test('the final windows contribute to the average and the end of the spectrogram', async () => {
  const length = FFT_SIZE * 4 + 37;
  const input = audio(tone(length, length - FFT_SIZE));
  const result = await averageSpectrum(input, new AbortController().signal);
  const { columns, rows, duration, levels } = result.spectrogram;
  assert.equal(columns, 8);
  assert.equal(duration, length / SAMPLE_RATE);
  assert.ok(result.averageDb[TONE_BIN] > -10 && result.averageDb[TONE_BIN] < -4);
  assert.ok(Math.abs(result.peakDb[TONE_BIN]) < 0.0001);
  let strongestRow = 0;
  for (let row = 0; row < rows; row++) {
    assert.equal(levels[row * columns], 0);
    if (levels[row * columns + columns - 1] > levels[strongestRow * columns + columns - 1]) {
      strongestRow = row;
    }
  }
  const expectedRow = rows * Math.log(20_000 / (result.binHz * TONE_BIN)) / Math.log(1_000);
  assert.ok(Math.abs(strongestRow - expectedRow) < 2);
  assert.equal(levels[strongestRow * columns + columns - 1], 255);
});

test('short buffers are zero-padded and silence stays at the display floor', async () => {
  const signal = new AbortController().signal;
  const shortTone = await averageSpectrum(audio(tone(FFT_SIZE / 2)), signal);
  assert.ok(Number.isFinite(shortTone.averageDb[TONE_BIN]));
  const silence = await averageSpectrum(audio(new Float32Array(64)), signal);
  assert.equal(silence.averageDb[TONE_BIN], -Infinity);
  assert.equal(silence.spectrogram.columns, 1);
  assert.ok(silence.spectrogram.levels.every(level => level === 0));
});

test('cancelling between batches rejects the unfinished analysis', async () => {
  const input = audio(new Float32Array(FFT_SIZE * 512));
  const controller = new AbortController();
  const result = averageSpectrum(input, controller.signal);
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
});
