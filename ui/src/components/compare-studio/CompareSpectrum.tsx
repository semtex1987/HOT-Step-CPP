import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Toggle } from '@/components/shared/controls/Toggle';
import { usePersistedState } from '@/hooks/usePersistedState';
import { averageSpectrum, FFT_SIZE, FULL_SCALE_POWER, MAX_HZ, MIN_DB, MIN_HZ, type AverageSpectrum } from './averageSpectrum';
import { CompareSpectrogram } from './CompareSpectrogram';
import type { AbEngine } from './useAbEngine';

type Smoothing = 'raw' | '1/48' | '1/12';
type Mode = 'average' | 'live' | 'spectrogram';
export const HEIGHT = 236;
export const LEFT = 47;
const TOP = 25;
const BOTTOM = HEIGHT - 27;
export const FREQUENCIES = [20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000];
const LEVELS = [0, -20, -40, -60, -80, -100];

const yAt = (db: number) => TOP + (BOTTOM - TOP) * Math.min(1, Math.max(0, db / MIN_DB));

function plot(values: Float32Array, binHz: number, xAt: (hz: number) => number): string {
  const start = Math.ceil(MIN_HZ / binHz);
  const end = Math.min(values.length - 1, Math.floor(MAX_HZ / binHz));
  const points: string[] = [];
  for (let bin = start; bin <= end; bin++) {
    points.push(`${xAt(bin * binHz).toFixed(2)},${yAt(values[bin]).toFixed(2)}`);
  }
  return points.join(' ');
}

/** Average linear power in each fractional-octave band before plotting in dB. */
function octaveSmoother(length: number, smoothing: Smoothing) {
  if (smoothing === 'raw') return (db: Float32Array) => db;
  const halfBand = 2 ** (1 / (smoothing === '1/48' ? 96 : 24));
  const cumulative = new Float64Array(length + 1);
  const smoothed = new Float32Array(length);
  const bands = Array.from({ length }, (_, bin) => ({
    first: Math.ceil(bin / halfBand),
    last: Math.min(length - 1, Math.floor(bin * halfBand)),
  }));
  return (db: Float32Array) => {
    for (let bin = 0; bin < length; bin++) {
      cumulative[bin + 1] = cumulative[bin] + 10 ** (db[bin] / 10);
    }
    for (let bin = 0; bin < length; bin++) {
      const { first, last } = bands[bin];
      const power = (cumulative[last + 1] - cumulative[first]) / (last - first + 1);
      smoothed[bin] = 10 * Math.log10(power);
    }
    return smoothed;
  };
}

type Result = {
  id: string;
  spectrum: AverageSpectrum | null;
};

function useSpectrum(id: string, loadBuffer: AbEngine['loadBuffer'], smoothing: Smoothing) {
  const [result, setResult] = useState<Result | null>(null);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    async function analyse() {
      try {
        const buffer = await loadBuffer(id);
        const spectrum = buffer ? await averageSpectrum(buffer, signal) : null;
        if (!signal.aborted) setResult({ id, spectrum });
      } catch {
        if (!signal.aborted) setResult({ id, spectrum: null });
      }
    }
    void analyse();
    return () => request.abort();
  }, [id, loadBuffer]);
  return useMemo(() => {
    if (result?.id !== id) return null;
    const spectrum = result.spectrum;
    if (!spectrum || smoothing === 'raw') return result;
    const smooth = octaveSmoother(spectrum.averageDb.length, smoothing);
    const averageDb = smooth(spectrum.averageDb).slice();
    const peakDb = smooth(spectrum.peakDb);
    return { id, spectrum: { ...spectrum, averageDb, peakDb } };
  }, [id, result, smoothing]);
}

const FULL_SCALE_DB = 10 * Math.log10(FULL_SCALE_POWER);

interface Props {
  a: { id: string; label: string };
  b: { id: string; label: string };
  loadBuffer: AbEngine['loadBuffer'];
  getAnalyser: AbEngine['getAnalyser'];
  isPlaying: boolean;
  modeStorageKey: string;
}

export function LiveTrace({ id, getAnalyser, xAt, color, peakHold, smoothing = '1/12' }: {
  id: string;
  getAnalyser: (id: string) => AnalyserNode | null;
  xAt: (hz: number) => number;
  color: string;
  peakHold: boolean;
  smoothing?: Smoothing;
}) {
  const line = useRef<SVGPolylineElement>(null);
  const peakLine = useRef<SVGPolylineElement>(null);
  const [bins, smooth, peaks] = useMemo(() => {
    const size = FFT_SIZE / 2;
    return [new Float32Array(size), octaveSmoother(size, smoothing), new Float32Array(size).fill(-Infinity)] as const;
  }, [smoothing]);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const analyser = getAnalyser(id);
      if (analyser) {
        const binHz = analyser.context.sampleRate / analyser.fftSize;
        analyser.getFloatFrequencyData(bins);
        for (let i = 0; i < bins.length; i++) bins[i] -= FULL_SCALE_DB;
        const values = smooth(bins);
        for (let i = 0; i < values.length; i++) peaks[i] = Math.max(peaks[i], values[i]);
        line.current?.setAttribute('points', plot(values, binHz, xAt));
        if (peakLine.current) peakLine.current.setAttribute('points', plot(peaks, binHz, xAt));
      } else {
        line.current?.removeAttribute('points');
        peakLine.current?.removeAttribute('points');
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [id, getAnalyser, xAt, bins, smooth, peaks]);

  return (
    <g className={color} fill="none" stroke="currentColor">
      <polyline ref={line} strokeWidth={2} />
      {peakHold && <polyline ref={peakLine} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.7} />}
    </g>
  );
}

export const spectrumLabels = (width: number) => (width < 440 ? [20, 100, 1_000, 5_000, 20_000] : FREQUENCIES);

export function SpectrumGrid({ xAt, right, labels }: { xAt: (hz: number) => number; right: number; labels: number[] }) {
  return (
    <>
        <g className="stroke-zinc-200 dark:stroke-zinc-700">
          {FREQUENCIES.map(hz => <line key={hz} x1={xAt(hz)} x2={xAt(hz)} y1={TOP} y2={BOTTOM} />)}
          {LEVELS.map(db => <line key={db} x1={LEFT} x2={right} y1={yAt(db)} y2={yAt(db)} />)}
        </g>
        <g className="fill-zinc-500 font-mono text-xs dark:fill-zinc-400">
          <text x={LEFT - 6} y={14} textAnchor="end">dBFS</text>
          {LEVELS.map(db => <text key={db} x={LEFT - 6} y={yAt(db) + 5} textAnchor="end">{db}</text>)}
          {labels.map(hz => (
            <text key={hz} x={xAt(hz)} y={HEIGHT - 8} textAnchor="middle">
              {hz < 1000 ? hz : `${hz / 1000}k`}
            </text>
          ))}
          <text x={LEFT - 20} y={HEIGHT - 8} textAnchor="end">Hz</text>
        </g>
    </>
  );
}

function SpectrumOptions<Value extends string>({ label, value, onChange, options }: {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  options: Record<Value, string>;
}) {
  return (
    <div role="group" aria-label={label} className="flex overflow-hidden rounded-md border border-zinc-300 text-xs dark:border-zinc-700">
      {(Object.keys(options) as Value[]).map(option => (
        <button key={option} type="button" aria-pressed={value === option} onClick={() => onChange(option)}
          className={`whitespace-nowrap px-2 py-0.5 ${value === option ? 'bg-pink-600 text-white' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}
        >
          {options[option]}
        </button>
      ))}
    </div>
  );
}

export function CompareSpectrum({ a, b, loadBuffer, getAnalyser, isPlaying, modeStorageKey }: Props) {
  const { t } = useTranslation();
  const [peakHold, setPeakHold] = useState(false);
  const [mode, setMode] = usePersistedState<Mode>(modeStorageKey, 'average');
  const [smoothing, setSmoothing] = usePersistedState<Smoothing>(modeStorageKey + '-smoothing', '1/12');
  const live = mode === 'live';
  const spectrogram = mode === 'spectrogram';
  const graphRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(640);
  const resultA = useSpectrum(a.id, loadBuffer, smoothing);
  const resultB = useSpectrum(b.id, loadBuffer, smoothing);
  useEffect(() => {
    if (spectrogram) return;
    const graph = graphRef.current;
    if (!graph) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(graph.clientWidth, 260)));
    observer.observe(graph);
    return () => observer.disconnect();
  }, [spectrogram]);
  const right = width - 22;
  const xAt = useCallback(
    (hz: number) => LEFT + (right - LEFT) * Math.log(hz / MIN_HZ) / Math.log(MAX_HZ / MIN_HZ),
    [right],
  );
  const labels = spectrumLabels(width);
  const traces = [
    { slot: 'A', id: a.id, label: a.label, result: resultA, color: 'text-pink-600 dark:text-pink-400' },
    { slot: 'B', id: b.id, label: b.label, result: resultB, color: 'text-sky-700 dark:text-sky-400' },
  ];

  return (
    <section className="shrink-0 rounded-xl border border-zinc-200 bg-white/60 p-3 dark:border-white/5 dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SpectrumOptions label={t('compare.spectrumMode', 'Spectrum mode')} value={mode} onChange={setMode} options={{
          average: t('compare.spectrumAverage', 'Average'),
          live: t('compare.spectrumLive', 'Live'),
          spectrogram: t('compare.spectrogram', 'Spectrogram'),
        }} />
        {!spectrogram && (
          <div className="flex flex-wrap items-center gap-2">
            <SpectrumOptions label={t('compare.spectrumSmoothing', 'Spectrum smoothing')} value={smoothing} onChange={setSmoothing} options={{
              raw: t('compare.spectrumRaw', 'Raw'),
              '1/48': t('compare.spectrum48Octave', '1/48 oct'),
              '1/12': t('compare.spectrum12Octave', '1/12 oct'),
            }} />
            <Toggle size="sm" accent="pink" checked={peakHold} onChange={setPeakHold}
              aria-label={t('compare.peakHold', 'Peak hold')}
              label={t('compare.peakHold', 'Peak hold')}
              info={t('compare.peakHoldInfo', 'Dashed lines show the highest level at each frequency over the whole track in Average or since playback or the current smoothing setting started in Live.')}
            />
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-live="polite">
        {traces.map(({ slot, label, result, color }) => (
          <span key={slot} className={color}>
            <strong>{slot}</strong> {label}
            {!result && <span className="text-zinc-500"> · {t('compare.spectrumLoading', 'Analysing…')}</span>}
            {result && !result.spectrum && <span className="text-zinc-500"> · {t('compare.spectrumUnavailable', 'Spectrum unavailable')}</span>}
          </span>
        ))}
      </div>
      {spectrogram ? (
        <CompareSpectrogram traces={traces.map(({ slot, label, color, result }) => ({
          slot, label, color, image: result?.spectrum?.spectrogram,
        }))} />
      ) : (
        <svg ref={graphRef} viewBox={`0 0 ${width} ${HEIGHT}`} className="mx-auto mt-1 block h-[236px] w-full" role="img"
          aria-label={t('compare.spectrumGraph', 'Spectrum of A and B in dBFS, 20 Hz to 20 kHz')}
        >
          <SpectrumGrid xAt={xAt} right={right} labels={labels} />
          {live && isPlaying ? traces.map(({ slot, id, color }) => (
            <LiveTrace key={JSON.stringify([slot, id])} id={id} getAnalyser={getAnalyser}
              xAt={xAt} color={color} peakHold={peakHold} smoothing={smoothing} />
          )) : traces.map(({ slot, color, result }) => {
            const spectrum = result?.spectrum;
            if (!spectrum) return null;
            return (
              <g key={slot} className={color} fill="none" stroke="currentColor" opacity={live ? 0.3 : 1}>
                <polyline points={plot(spectrum.averageDb, spectrum.binHz, xAt)} strokeWidth={2} />
                {peakHold && (
                  <polyline points={plot(spectrum.peakDb, spectrum.binHz, xAt)} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.7} />
                )}
              </g>
            );
          })}
        </svg>
      )}
      {live && !isPlaying && (
        <p className="text-xs text-zinc-500">{t('compare.liveIdle', 'Press play to see the live spectrum.')}</p>
      )}
    </section>
  );
}
