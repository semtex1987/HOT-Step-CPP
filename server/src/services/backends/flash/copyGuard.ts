// copyGuard.ts — the Flash score copy guard. A plan adapter can write a near-verbatim training
// melody. Before the music renders, its plan and score are written alone (score_only) and checked
// against the scores it trained on; a score sharing more than FLASH_COPY_LIMIT note steps with one
// is written again on a new seed, up to FLASH_COPY_RETRIES times, then the attempt sharing the
// fewest renders. The render itself is an ordinary one at the chosen seed: the engine writes the
// same plan and score again, so a clean first attempt renders exactly what it would without the guard.
import fs from 'node:fs';
import path from 'node:path';
import { MELODY, abcCopyTokens, longestShared, type MelodyVoice } from './abcCopy.js';

/** The measure tools/flash-abc-eval reports as `copy`: 2 of 128 renders at the plan budget passed it. */
export const FLASH_COPY_LIMIT = 30;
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

/** Write scores until one shares at most `limit` notes, or the retries run out; then the attempt
 *  that shares the fewest (the earliest on a tie). `write` returns the score written at a seed. */
export async function guardFlashScore(o: {
  seed: number; training: readonly ScoreTokens[]; write: (seed: number) => Promise<string>;
  log: (level: 'INFO' | 'WARNING', text: string) => void; limit?: number; retries?: number;
}): Promise<FlashGuardPick> {
  const limit = o.limit ?? FLASH_COPY_LIMIT, retries = o.retries ?? FLASH_COPY_RETRIES;
  let best: FlashGuardPick | undefined;
  for (let k = 0; k <= retries; k++) {
    const seed = flashGuardSeed(o.seed, k);
    const copy = flashScoreCopy(await o.write(seed), o.training);
    const pick = { seed, ...copy, attempts: k + 1 };
    if (!best || pick.notes < best.notes) best = pick;
    const shared = `${copy.notes} note steps shared with a training score${copy.song ? ` (${copy.song})` : ''}`;
    if (copy.notes <= limit) {
      o.log('INFO', `[Copy guard] Attempt ${k + 1}, seed ${seed}: ${shared}, at most ${limit}. Rendering.`);
      return pick;
    }
    o.log('WARNING', `[Copy guard] Attempt ${k + 1}, seed ${seed}: ${shared}, over ${limit}.${k < retries ? ' Writing the score again on a new seed.' : ''}`);
  }
  o.log('WARNING', `[Copy guard] Every attempt shared over ${limit} note steps. Rendering the closest to clean: seed ${best!.seed}, ${best!.notes} note steps.`);
  return { ...best!, attempts: retries + 1 };
}
