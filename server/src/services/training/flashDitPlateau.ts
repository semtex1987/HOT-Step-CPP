// training/flashDitPlateau.ts — when a Flash DiT adapter's training loss has levelled off (HOTSTEP-1759).
//
// The loss is noisy: it swings with which song and flow time a step drew. The fit is HOTSTEP-1729's: log(loss) ~ one
// effect per 100-step block + one per song + one per flow-time tenth (least squares). The block effects are the
// de-noised curve; each has a standard error near 0.02, so a stop rule reads windows of blocks, not single saves.
//
// Rule: stop at the first save where the last 500 steps gained less than 15% of everything gained from the first
// block to them. The HOTSTEP-1729 plateau (95% of an exponential's gain) fitted on the steps so far cannot be the
// rule: on all eleven runs the loss is not an exponential, so the plateau of a partial fit trails the run (about 500
// to 600 steps at every save up to 800, against 930 to 2260 once the run had finished) and would stop at half the
// step an ear test found as good as 2000. The windowed rule (replay: _experiments/hotstep-1759/rules.mjs) stops those
// runs between 1200 and 2000, at or past the plateaus the ear test heard on its three albums (1000, 1600, 1200).

import type { FlashDitMeterPoint, FlashDitTarget } from '../../contracts/flashTraining.js';

export const FLASH_DIT_BLOCK = 100;
/** Blocks per window: the last window is compared with the one before it, so the rule needs two of them. */
export const FLASH_DIT_WINDOW_BLOCKS = 5;
/** The loss must have fallen at least this far (log units, a few block standard errors) before flat means level. */
export const FLASH_DIT_MIN_GAIN = 0.05;
/** The last window's gain, as a share of the total gain, below which the DiT counts as level. */
export const FLASH_DIT_LEVEL_SHARE = 0.15;

export interface FlashDitLossRow { step: number; loss: number; song: string; t: number }

/** `{"step": 7, "loss": 0.18, "last": "a04@1628 t=0.30"}` lines; rows without a usable loss or sample label are skipped. */
export function parseFlashDitLog(text: string): FlashDitLossRow[] {
  const rows = new Map<number, FlashDitLossRow>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { step?: number; loss?: number; last?: string };
      const m = /^(\w+)@\d+ t=([\d.]+)/.exec(r.last ?? '');
      if (typeof r.step === 'number' && typeof r.loss === 'number' && r.loss > 0 && Number.isFinite(r.loss) && m) {
        rows.set(r.step, { step: r.step, loss: r.loss, song: m[1], t: Number(m[2]) });
      }
    } catch { /* torn line */ }
  }
  return [...rows.values()].sort((a, b) => a.step - b.step);
}

/** Least squares by Gauss-Jordan on the normal equations; undefined when there are too few rows or the columns are collinear. */
function leastSquares(x: number[][], y: number[]): number[] | undefined {
  const p = x[0].length, n = x.length;
  if (n <= p) return undefined;
  const a = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) {
    if (!x[i][j]) continue;
    b[j] += x[i][j] * y[i];
    for (let k = 0; k < p; k++) a[j][k] += x[i][j] * x[i][k];
  }
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < p; c++) {
    let piv = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-12) return undefined;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < p; r++) if (r !== c) {
      const f = m[r][c] / m[c][c];
      if (f) for (let k = c; k <= p; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[p] / row[i]);
}

/** The block effects on log loss through step `through`, whole blocks only. Undefined with fewer than two windows of them. */
export function flashDitBlockEffects(rows: readonly FlashDitLossRow[], through: number): number[] | undefined {
  const blocks = Math.floor(Math.min(through, rows.at(-1)?.step ?? 0) / FLASH_DIT_BLOCK);
  if (blocks < 2 * FLASH_DIT_WINDOW_BLOCKS) return undefined;
  const use = rows.filter(r => r.step >= 1 && Math.floor((r.step - 1) / FLASH_DIT_BLOCK) < blocks);
  const songs = [...new Set(use.map(r => r.song))].sort();
  const width = blocks + songs.length - 1 + 9;
  const x = use.map(r => {
    const row = new Array<number>(width).fill(0);
    row[Math.floor((r.step - 1) / FLASH_DIT_BLOCK)] = 1;
    const s = songs.indexOf(r.song);
    if (s > 0) row[blocks + s - 1] = 1;
    const tenth = Math.min(9, Math.max(0, Math.floor(r.t * 10)));
    if (tenth > 0) row[blocks + songs.length - 1 + tenth - 1] = 1;
    return row;
  });
  // A flow-time tenth nobody drew yet is an all-zero column; leave it out so the fit stays solvable.
  const live = x[0].map((_, j) => x.some(row => row[j]));
  const beta = leastSquares(x.map(row => row.filter((_, j) => live[j])), use.map(r => Math.log(r.loss)));
  return beta?.slice(0, blocks);
}

/** The meter reading at a save, or undefined when there is not yet enough run (or no usable fit) to read. */
export function flashDitMeterPoint(rows: readonly FlashDitLossRow[], step: number): FlashDitMeterPoint | undefined {
  const e = flashDitBlockEffects(rows, step);
  if (!e) return undefined;
  const w = FLASH_DIT_WINDOW_BLOCKS;
  const mean = (from: number, to: number) => e.slice(from, to).reduce((s, v) => s + v, 0) / (to - from);
  const last = mean(e.length - w, e.length);
  return { step, recent: mean(e.length - 2 * w, e.length - w) - last, total: e[0] - last };
}

/** True once the last window gained under the level share of the total gain. A loss that has not fallen by more than
 *  noise never counts: flat from the start is not a plateau. */
export const flashDitLevel = (point: Pick<FlashDitMeterPoint, 'recent' | 'total'>): boolean =>
  point.total >= FLASH_DIT_MIN_GAIN && point.recent < FLASH_DIT_LEVEL_SHARE * point.total;

/** The record with the reading at save `step` added, and the stop when the DiT has levelled off. Unchanged when the DiT
 *  has stopped already, the step was read before, or the log does not yet reach two windows. */
export function flashDitTargetAt(target: FlashDitTarget, rows: readonly FlashDitLossRow[], step: number): FlashDitTarget {
  if (target.stop !== undefined || target.curve.some(point => point.step === step)) return target;
  const point = flashDitMeterPoint(rows, step);
  return !point ? target : { curve: [...target.curve, point], ...(flashDitLevel(point) ? { stop: step } : {}) };
}
