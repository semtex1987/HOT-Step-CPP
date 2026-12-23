// The Plan adapter can copy a training melody or write a long intro.
// Flash checks the score before rendering, then renders normally with the chosen seed.
import fs from 'node:fs';
import path from 'node:path';
import { scoreBarClock, scoreVocalNoteOnsets } from '../yue2/scoreClock.js';
import { withoutLyricSectionTags } from '../yue2/scoreHealth.js';
import { MELODY, abcCopyTokens, longestShared, type MelodyVoice } from './abcCopy.js';

/** The measure tools/flash-abc-eval reports as `copy`: 2 of 128 renders at the plan budget passed it. */
export const FLASH_COPY_LIMIT = 30;
const FLASH_VOCAL_START_LIMIT_SECONDS = 40;
const FLASH_SUNG_BAR_RUN = 3;
// A malformed multibar rest can otherwise make the clock allocate an enormous grid.
const FLASH_SCORE_MAX_BARS = 10_000;
/** Score rewrites after the first attempt. Each costs one plan and score pass (about 15-30 s). */
export const FLASH_COPY_RETRIES = 3;
/** Written beside a plan adapter when its phase finishes: the ABC scores of the songs it trained on. */
export const FLASH_TRAINING_SCORES = 'training-scores.json';

export interface FlashTrainingScores { songs: Array<{ id: string; abc: string }> }
export interface ScoreTokens { id: string; tokens: Record<MelodyVoice, string[]> }

/** The training scores beside a plan adapter, as copy tokens, or null when there is no copy. */
export function readFlashTrainingScores(planAdapter: string): ScoreTokens[] | null {
  let data: FlashTrainingScores;
  try { data = JSON.parse(fs.readFileSync(path.join(path.dirname(planAdapter), FLASH_TRAINING_SCORES), 'utf8')); } catch { return null; }
  if (!Array.isArray(data?.songs)) return null;
  return data.songs.filter(s => typeof s?.abc === 'string' && s.abc.trim())
    .map(s => ({ id: String(s.id), tokens: abcCopyTokens(s.abc) }));
}

/** The longest run of note steps a score shares with any training score, voice against voice.
 *  An unreadable or empty score shares nothing, as in the eval tool. */
export function flashScoreCopy(abc: string, training: readonly ScoreTokens[]): { notes: number; song?: string } {
  const tokens = abcCopyTokens(abc);
  let best: { notes: number; song?: string } = { notes: 0 };
  for (const song of training) {
    for (const v of MELODY) {
      const notes = longestShared(tokens[v], song.tokens[v]);
      if (notes > best.notes) best = { notes, song: song.id };
    }
  }
  return best;
}

/** Seed of the k-th attempt (k = 0 is the requested seed). Derived, so a seed always picks the same render. */
export function flashGuardSeed(seed: number, k: number): number {
  return k === 0 ? seed : (seed + k * 1_000_033) % 2 ** 32;
}

export interface FlashGuardPick { seed: number; notes: number; song?: string; attempts: number }

/** First note in three consecutive sounding Vocal bars. Null means no such run.
 *  Undefined means the score could not be timed. */
function flashVocalStart(abc: string): number | null | undefined {
  try {
    const bars = scoreBarClock(abc, true, { allowEmptyVocal: true, maxBars: FLASH_SCORE_MAX_BARS });
    const onsets = scoreVocalNoteOnsets(abc, bars, { strict: true });
    let run = 0;
    for (const [i, onset] of onsets.entries()) {
      run = onset === null ? 0 : run + 1;
      if (run === FLASH_SUNG_BAR_RUN) return onsets[i - run + 1];
    }
    return null;
  } catch {
    return undefined;
  }
}

function describeVocalStart(start: number | null | undefined): string {
  if (start === undefined) return 'vocal timing unavailable';
  if (start === null) return `vocals never start (no run of ${FLASH_SUNG_BAR_RUN} sung bars)`;
  return `vocals start at ${start.toFixed(1)} s`;
}

interface FlashGuardAttempt {
  pick: FlashGuardPick;
  copyPassed: boolean;
  vocalStart: number | null | undefined;
}

function isBetterAttempt(attempt: FlashGuardAttempt, best: FlashGuardAttempt): boolean {
  if (attempt.copyPassed !== best.copyPassed) return attempt.copyPassed;
  const start = attempt.vocalStart ?? Infinity;
  const bestStart = best.vocalStart ?? Infinity;
  if (start !== bestStart) return start < bestStart;
  return attempt.pick.notes < best.pick.notes;
}

/** Write scores until one passes the applicable checks or the retries run out. */
export async function guardFlashScore(o: {
  seed: number; lyrics?: string; training: readonly ScoreTokens[] | null; write: (seed: number) => Promise<string>;
  log: (level: 'INFO' | 'WARNING', text: string) => void; limit?: number; retries?: number;
}): Promise<FlashGuardPick> {
  const limit = o.limit ?? FLASH_COPY_LIMIT, retries = o.retries ?? FLASH_COPY_RETRIES;
  const training = o.training?.length ? o.training : null;
  const checkVocals = !!withoutLyricSectionTags(o.lyrics ?? '').trim();
  if (!training && !checkVocals) {
    o.log('INFO', '[Copy guard] Off: no training scores and no sung lyrics.');
    return { seed: o.seed, notes: 0, attempts: 0 };
  }
  let best: FlashGuardAttempt | undefined;
  for (let k = 0; k <= retries; k++) {
    const seed = flashGuardSeed(o.seed, k);
    const abc = await o.write(seed);
    const copy = training ? flashScoreCopy(abc, training) : { notes: 0 };
    const copyPassed = !training || copy.notes <= limit;
    const vocalStart = checkVocals ? flashVocalStart(abc) : undefined;
    // The clock adds fractional bar durations, so allow rounding error at the cutoff.
    const late = vocalStart != null && vocalStart - FLASH_VOCAL_START_LIMIT_SECONDS > 1e-7;
    const vocalsPassed = vocalStart !== null && !late;
    const pick = { seed, ...copy, attempts: k + 1 };
    const attempt = { pick, copyPassed, vocalStart };
    if (!best || isBetterAttempt(attempt, best)) best = attempt;
    const copyStatus = training
      ? `${copy.notes} note steps shared with a training score${copy.song ? ` (${copy.song})` : ''}, ${copyPassed ? 'at most' : 'over'} ${limit}`
      : 'copy check skipped (no training scores)';
    const vocalStatus = checkVocals
      ? ` ${describeVocalStart(vocalStart)}${late ? `, over ${FLASH_VOCAL_START_LIMIT_SECONDS} s` : ''}.`
      : '';
    const message = `[Copy guard] Attempt ${k + 1}, seed ${seed}: ${copyStatus}.${vocalStatus}`;
    if (copyPassed && vocalsPassed) {
      o.log('INFO', `${message} Rendering.`);
      return pick;
    }
    o.log('WARNING', `${message}${k < retries ? ' Writing the score again on a new seed.' : ' Rejected.'}`);
  }
  const { pick: picked, vocalStart } = best!;
  const failure = checkVocals ? 'Every attempt failed a score check' : `Every attempt shared over ${limit} note steps`;
  const shared = training ? `, ${picked.notes} note steps` : '';
  const vocals = checkVocals ? `, ${describeVocalStart(vocalStart)}` : '';
  o.log('WARNING', `[Copy guard] ${failure}. Rendering the closest to clean: seed ${picked.seed}${shared}${vocals}.`);
  return { ...picked, attempts: retries + 1 };
}
