// abcCopy.ts — the verbatim-copy measure for ABC scores: the longest run of melody note steps a
// score shares with another. Shared by the Flash score copy guard (copyGuard.ts) and the
// tools/flash-abc-eval report, which imports this file directly (Node strips the types), so it
// keeps to erasable TypeScript and has no relative imports.
import abcjs from 'abcjs';

/** The two melody voices: Vocal and Ins. Chord symbols are not compared. */
export const MELODY = ['voc', 'ins'] as const;
export type MelodyVoice = typeof MELODY[number];
export interface AbcNote { s: number; d: number; p: number }

/** Notes of each melody voice as {s, d, p}: start and length in quarter notes, MIDI pitch. */
export function parseVoices(abc: string): { voices: Record<MelodyVoice, AbcNote[]>; warnings: number } {
  const tune = abcjs.parseOnly(abc)[0];
  if (!tune) throw new Error('unparsable');
  const audio = tune.setUpAudio({});
  const ids = [...new Set([...abc.matchAll(/^V:\s*(\S+)/gm)].map(m => m[1]))];
  const voices = {} as Record<MelodyVoice, AbcNote[]>;
  for (const [name, re] of [['voc', /^vocal/i], ['ins', /^ins/i]] as const) {
    const i = ids.findIndex(id => re.test(id));
    const track = (i >= 0 ? audio.tracks[i] ?? [] : []) as Array<{ cmd: string; start: number; duration: number; pitch: number }>;
    voices[name] = track.filter(n => n.cmd === 'note').map(n => ({ s: n.start * 4, d: n.duration * 4, p: n.pitch }));
  }
  return { voices, warnings: (tune.warnings ?? []).length };
}

/** Interval and length of each step, with repeats collapsed: a held or repeated note shared by
 *  every song is not a copied phrase. */
export function copyTokens(notes: readonly AbcNote[]): string[] {
  return notes.slice(1).map((n, j) => `${n.p - notes[j].p}:${Math.round(Math.log2(n.d) * 2)}`)
    .filter((t, j, all) => t !== all[j - 1]);
}

/** Copy tokens per melody voice; empty voices when the score does not parse. */
export function abcCopyTokens(abc: string): Record<MelodyVoice, string[]> {
  try {
    const { voices } = parseVoices(abc);
    return { voc: copyTokens(voices.voc), ins: copyTokens(voices.ins) };
  } catch {
    return { voc: [], ins: [] };
  }
}

/** Longest run of identical consecutive items two sequences share (a verbatim-copy signal). */
export function longestShared<T>(a: readonly T[], b: readonly T[]): number {
  let best = 0;
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
    prev = cur;
  }
  return best;
}
