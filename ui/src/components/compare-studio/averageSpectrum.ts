// Match Web Audio's 8192-point Blackman-windowed analyser for the offline view.
export const FFT_SIZE = 8192;
export const FULL_SCALE_POWER = (0.42 / 2) ** 2;
export const MIN_HZ = 20;
export const MAX_HZ = 20_000;
export const MIN_DB = -100;

const HOP_SIZE = FFT_SIZE / 2;
const SPECTROGRAM_COLUMNS = 640;
const SPECTROGRAM_ROWS = 180;
const SLICE_MS = 6;

export interface Spectrogram {
  columns: number;
  rows: number;
  duration: number;
  levels: Uint8ClampedArray;
}

export interface AverageSpectrum {
  binHz: number;
  averageDb: Float32Array;
  peakDb: Float32Array;
  spectrogram: Spectrogram;
}

const blackman = Float64Array.from({ length: FFT_SIZE }, (_, index) => {
  const angle = 2 * Math.PI * index / FFT_SIZE;
  return 0.42 - 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
});
const reversed = new Uint16Array(FFT_SIZE);
for (let index = 1; index < FFT_SIZE; index++) {
  reversed[index] = (reversed[index >> 1] >> 1) | ((index & 1) * HOP_SIZE);
}
const cos = Float64Array.from({ length: HOP_SIZE }, (_, index) => Math.cos(2 * Math.PI * index / FFT_SIZE));
const sin = Float64Array.from({ length: HOP_SIZE }, (_, index) => -Math.sin(2 * Math.PI * index / FFT_SIZE));

function addChannelPower(samples: Float32Array, offset: number, real: Float64Array, imaginary: Float64Array, power: Float64Array) {
  for (let index = 0; index < FFT_SIZE; index++) {
    real[reversed[index]] = (samples[offset + index] ?? 0) * blackman[index];
  }
  imaginary.fill(0);

  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let index = 0; index < half; index++) {
        const first = start + index;
        const second = first + half;
        const twiddle = index * step;
        const re = real[second] * cos[twiddle] - imaginary[second] * sin[twiddle];
        const im = real[second] * sin[twiddle] + imaginary[second] * cos[twiddle];
        real[second] = real[first] - re;
        imaginary[second] = imaginary[first] - im;
        real[first] += re;
        imaginary[first] += im;
      }
    }
  }

  for (let bin = 0; bin < power.length; bin++) {
    power[bin] += real[bin] ** 2 + imaginary[bin] ** 2;
  }
}

const cache = new WeakMap<AudioBuffer, AverageSpectrum>();
const toDb = (power: number) => 10 * Math.log10(power / (FFT_SIZE ** 2 * FULL_SCALE_POWER));

export async function averageSpectrum(audio: AudioBuffer, signal: AbortSignal): Promise<AverageSpectrum> {
  signal.throwIfAborted();
  const cached = cache.get(audio);
  if (cached) return cached;

  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  const binHz = audio.sampleRate / FFT_SIZE;
  const lastStart = Math.max(0, audio.length - FFT_SIZE);
  const frames = Math.ceil(lastStart / HOP_SIZE) + 1;
  const stride = lastStart / Math.max(1, frames - 1);
  const shortTrackOffset = Math.min(0, Math.floor((audio.length - FFT_SIZE) / 2));
  const real = new Float64Array(FFT_SIZE);
  const imaginary = new Float64Array(FFT_SIZE);
  const power = new Float64Array(HOP_SIZE);
  const totalPower = new Float64Array(HOP_SIZE);
  const peakPower = new Float64Array(HOP_SIZE);

  const rows = SPECTROGRAM_ROWS;
  const columns = Math.min(SPECTROGRAM_COLUMNS, frames);
  const imagePower = new Float32Array(rows * columns);
  const rowEdges = Array.from({ length: rows + 1 }, (_, row) => {
    const hz = MAX_HZ * (MIN_HZ / MAX_HZ) ** (row / rows);
    return Math.min(HOP_SIZE, Math.ceil(hz / binHz));
  });

  let sliceStart = performance.now();
  for (let frame = 0; frame < frames; frame++) {
    const offset = Math.round(frame * stride) + shortTrackOffset;
    power.fill(0);
    for (const samples of channels) {
      addChannelPower(samples, offset, real, imaginary, power);
    }
    for (let bin = 0; bin < power.length; bin++) {
      power[bin] /= channels.length;
      totalPower[bin] += power[bin];
      peakPower[bin] = Math.max(peakPower[bin], power[bin]);
    }

    // Pool the strongest bin into each log-frequency pixel and the strongest
    // frame into each time column. The image stays bounded on long tracks.
    const column = Math.floor(frame * columns / frames);
    for (let row = 0; row < rows; row++) {
      const first = rowEdges[row + 1];
      const last = Math.max(first + 1, rowEdges[row]);
      let level = 0;
      for (let bin = first; bin < Math.min(last, HOP_SIZE); bin++) {
        level = Math.max(level, power[bin]);
      }
      const pixel = row * columns + column;
      imagePower[pixel] = Math.max(imagePower[pixel], level);
    }

    if (performance.now() - sliceStart >= SLICE_MS) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      sliceStart = performance.now();
    }
  }

  const result = {
    binHz,
    averageDb: Float32Array.from(totalPower, value => toDb(value / frames)),
    peakDb: Float32Array.from(peakPower, toDb),
    spectrogram: {
      columns,
      rows,
      duration: audio.length / audio.sampleRate,
      levels: Uint8ClampedArray.from(imagePower, value => 255 * (1 - toDb(value) / MIN_DB)),
    },
  };
  cache.set(audio, result);
  return result;
}
