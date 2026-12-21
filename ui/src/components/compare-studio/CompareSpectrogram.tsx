import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MIN_DB, type Spectrogram } from './averageSpectrum';

const COLORS = [
  [18, 16, 39],
  [55, 36, 120],
  [187, 54, 106],
  [249, 139, 69],
  [252, 241, 171],
];
const FREQUENCY_LABELS = [
  { label: '20k Hz', percent: 0 },
  { label: '2k', percent: 100 / 3 },
  { label: '200', percent: 200 / 3 },
  { label: '20', percent: 100 },
];

function SpectrogramCanvas({ image, label, duration }: { image: Spectrogram; label: string; duration: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const pixels = context.createImageData(image.columns, image.rows);
    for (let index = 0; index < image.levels.length; index++) {
      const color = image.levels[index] * (COLORS.length - 1) / 255;
      const first = Math.min(COLORS.length - 2, Math.floor(color));
      const fraction = color - first;
      for (let channel = 0; channel < 3; channel++) {
        const low = COLORS[first][channel];
        pixels.data[index * 4 + channel] = low + (COLORS[first + 1][channel] - low) * fraction;
      }
      pixels.data[index * 4 + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
  }, [image]);
  return (
    <canvas ref={canvas} width={image.columns} height={image.rows}
      style={{ width: `${100 * image.duration / duration}%` }}
      className="block h-36" role="img" aria-label={label}
    />
  );
}

function timeLabel(seconds: number) {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function CompareSpectrogram({ traces }: {
  traces: { slot: string; label: string; color: string; image?: Spectrogram }[];
}) {
  const { t } = useTranslation();
  const duration = Math.max(0, ...traces.map(trace => trace.image?.duration ?? 0));
  const times = Array.from({ length: 5 }, (_, index) => duration * index / 4);
  return (
    <div className="mt-2 space-y-2 text-xs">
      {traces.map(({ slot, label, color, image }) => image && (
        <div key={slot} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2">
          <span className={`col-start-2 font-semibold ${color}`}>{slot}</span>
          <div className="relative text-right font-mono text-zinc-500 dark:text-zinc-400" aria-hidden="true">
            {FREQUENCY_LABELS.map(({ label: frequency, percent }) => (
              <span key={frequency} className="absolute right-0" style={{
                top: `${percent}%`,
                transform: `translateY(-${percent}%)`,
              }}>{frequency}</span>
            ))}
          </div>
          <div className="overflow-hidden rounded-sm bg-zinc-200 dark:bg-zinc-800">
            <SpectrogramCanvas image={image} duration={duration}
              label={t('compare.spectrogramGraph', '{{slot}} {{label}} spectrogram, time and frequency in Hz, level in dBFS', { slot, label })}
            />
          </div>
        </div>
      ))}
      {duration > 0 && (
        <>
          <div className="ml-12 flex justify-between font-mono text-zinc-500 dark:text-zinc-400" aria-hidden="true">
            {times.map((time) => (
              <span key={time}>{duration < 4 ? `${time.toFixed(1)} s` : timeLabel(time)}</span>
            ))}
          </div>
          <div className="ml-12 flex items-center gap-2 font-mono text-zinc-500 dark:text-zinc-400">
            <span>{MIN_DB}</span>
            <div className="h-2 w-24 rounded-sm" style={{
              background: `linear-gradient(to right, ${COLORS.map(color => `rgb(${color.join(',')})`).join(',')})`,
            }} />
            <span>0 dBFS</span>
          </div>
        </>
      )}
    </div>
  );
}
