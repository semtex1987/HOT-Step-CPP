import { keyOption, normalizeKeyScale } from '../../utils/abc/keyScale';
import { splitYue2Tail } from '../../../../server/src/services/backends/yue2/style';
import { shiftToRequestedKey, transposeAbc } from './scoreTransforms';

/** Read only the opening header, not later key or tempo changes. */
export function abcMismatch(abc: string, key: string, bpm: number, exactSpelling = false) {
  const header = abc.split(/^\s*K:/m, 2);
  const keyMatch = /^\s*K:\s*([A-Ga-g])([#b♯♭]?)(maj(?:or)?|m(?:in(?:or)?)?)?(?:\s|%|$)/im.exec(abc);
  const format = (value: string) => exactSpelling ? normalizeKeyScale(value).replace(/♯/g, '#').replace(/♭/g, 'b') : keyOption(value);
  const scoreKey = keyMatch ? format(`${keyMatch[1].toUpperCase()}${keyMatch[2]} ${keyMatch[3]?.toLowerCase().startsWith('m') && !keyMatch[3].toLowerCase().startsWith('maj') ? 'minor' : 'major'}`) : '';
  const q = /^\s*Q:\s*(?:(\d+)\s*\/\s*(\d+)\s*=\s*)?(\d+(?:\.\d+)?)\s*(?:%.*)?$/m.exec(header[0]);
  const tempo = q ? Number(q[3]) * (q[1] ? Number(q[1]) / Number(q[2]) * 4 : 1) : 0;
  const scoreBpm = Number.isInteger(tempo) && tempo > 0 && tempo <= 240 ? tempo : 0;
  const validKey = scoreKey && /^[A-G](?:#|b)? (?:major|minor)$/.test(scoreKey) ? scoreKey : '';
  return { scoreKey: validKey, scoreBpm, keyDiffers: !!validKey && !!key && format(key) !== validKey, bpmDiffers: !!scoreBpm && bpm > 0 && bpm !== scoreBpm };
}

/** Compare the score with the tail that YuE2 will compose from the chosen caption. */
export function yue2Mismatch(abc: string, key: string, bpm: number, caption: string, includeTail: boolean, scoreTempo: boolean, resolved = false) {
  const song = abcMismatch(abc, key, bpm, true);
  const tail = splitYue2Tail(caption);
  const styleKey = includeTail ? key || tail.key : '';
  const styleBpm = includeTail ? (scoreTempo && song.scoreBpm ? song.scoreBpm : bpm || Number(tail.bpm) || 0) : 0;
  const style = abcMismatch(abc, styleKey, styleBpm, true);
  // Some adapter paths send the caption as typed, without composing the fields.
  // Require an explicit choice if that tail disagrees too; the choice forces
  // the final tail on the server.
  const typed = includeTail && !resolved ? abcMismatch(abc, tail.key, Number(tail.bpm) || 0, true) : null;
  return { ...song, styleKey, styleBpm, styleKeyDiffers: style.keyDiffers, styleBpmDiffers: style.bpmDiffers,
    differs: song.keyDiffers || song.bpmDiffers || style.keyDiffers || style.bpmDiffers || !!typed?.keyDiffers || !!typed?.bpmDiffers };
}

/** Transpose the score where possible, then align the opening quarter-note tempo. */
export function useSongInfo(abc: string, key: string, bpm: number) {
  const mismatch = abcMismatch(abc, key, bpm, true);
  const semitones = mismatch.keyDiffers ? shiftToRequestedKey(abc, key) : 0;
  let result = semitones ? transposeAbc(abc, semitones) : abc;
  if (bpm > 0 && mismatch.scoreBpm !== bpm) {
    const keyAt = result.search(/^\s*K:/m);
    if (keyAt < 0) throw new Error('The lead sheet needs a K: header before its tempo can be updated.');
    const header = result.slice(0, keyAt);
    const remainder = result.slice(keyAt);
    const q = /^\s*Q:[^\r\n]*/m;
    result = q.test(header) ? header.replace(q, `Q:1/4=${bpm}`) + remainder : `${header}Q:1/4=${bpm}\n${remainder}`;
  }
  const actual = abcMismatch(result, '', 0, true);
  return { abc: result, key: actual.scoreKey || key, semitones };
}
