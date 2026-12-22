import { transposeAbc } from '../../../../server/src/services/backends/yue2/abcTranspose';
import { splitYue2Tail } from '../../../../server/src/services/backends/yue2/style';
import abcjs from 'abcjs';
import { abcSectionMarks, lyricAlignmentBlocks, sectionAtChar } from '../../utils/abc/abcSections';

export { transposeAbc };

type LyricEvent = { el_type: string; startChar: number; pitches?: Array<{ endTie?: boolean }>; rest?: unknown; lyric?: Array<{ syllable: string; divider: string }> };
const isAttack = (event: LyricEvent) => event.el_type === 'note' && !!event.pitches?.length && !event.pitches.every(p => p.endTie);

export function requestedScoreKey(key: string | undefined, caption: string | undefined): string {
  return key?.trim() || splitYue2Tail(caption ?? '').key;
}

/** Shortest pitch shift to a requested major/minor key, when the modes agree. */
export function shiftToRequestedKey(abc: string, requested: string): number {
  const score = /^K:\s*([A-Ga-g])([#b]?)(maj(?:or)?|m(?:in(?:or)?)?)?(?:\s|%|$)/m.exec(abc);
  const target = /^\s*([A-Ga-g])([#b♯♭]?)\s*(major|minor|maj|m|min)?\s*$/i.exec(requested);
  if (!score || !target) throw new Error('A recognised score key and requested key are required.');
  const minor = (mode: string | undefined) => !!mode && /^m(?!aj)/i.test(mode);
  if (minor(score[3]) !== minor(target[3])) throw new Error('The score and requested key have different modes.');
  const pitch = (letter: string, accidental: string) => {
    const value = [0, 2, 4, 5, 7, 9, 11]['CDEFGAB'.indexOf(letter.toUpperCase())];
    return (value + (accidental === '#' || accidental === '♯' ? 1 : accidental === 'b' || accidental === '♭' ? -1 : 0) + 12) % 12;
  };
  const up = (pitch(target[1], target[2]) - pitch(score[1], score[2]) + 12) % 12;
  return up > 6 ? up - 12 : up;
}

/** A deliberately approximate vowel-group split. Existing hyphens mark syllables. */
function syllables(text: string): string[] {
  return text.split(/\s+/).filter(Boolean).flatMap(word => {
    const safe = word.replace(/[~*_\\|]/g, '');
    if (!safe) return [];
    const explicit = safe.split('-').filter(Boolean);
    const parts = explicit.length > 1 ? explicit : (safe.match(/[^aeiouyAEIOUY]*[aeiouyAEIOUY]+(?:[^aeiouyAEIOUY]*(?=[^aeiouyAEIOUY]*[aeiouyAEIOUY])|[^aeiouyAEIOUY]*$)/g) ?? [safe]);
    if (explicit.length === 1 && parts.length > 1 && /^e[.!?,;:]*$/i.test(parts[parts.length - 1])) parts[parts.length - 2] += parts.pop();
    return parts.map((part, i) => part + (i < parts.length - 1 ? '-' : ''));
  });
}

function alignmentLabel(label: string): string {
  const normal = label.trim().toLowerCase();
  return normal.match(/^(intro|verse|pre[ -]?chorus|chorus|post[ -]?chorus|bridge|outro|instrumental|interlude|solo|hook|refrain)(?:\s+\d+)?(?:\s+[-–—:]\s+.+)?$/)?.[1].replace(/[ -]/g, '') ?? normal;
}

/** Add editable w: lines, consuming lyric blocks in order for each section label. */
export function alignLyrics(abc: string, lyrics: string) {
  if (/^\s*w:/im.test(abc)) throw new Error('Remove existing w: lines before estimating an alignment.');
  const { blocks, untagged } = lyricAlignmentBlocks(lyrics);
  if (untagged) throw new Error(`Lyric line ${untagged.number} is above the first tag ("${untagged.text}"). Add a section tag above it.`);

  const normalized = abc.replace(/\r\n?/g, '\n');
  const marks = abcSectionMarks(normalized);
  const byLabel = new Map<string, Array<{ label: string; index: number; words: string[] }>>();
  blocks.forEach(({ label, lines }, index) => {
    const key = alignmentLabel(label);
    const queue = byLabel.get(key) ?? [];
    queue.push({ label, index, words: syllables(lines.join(' ')) });
    byLabel.set(key, queue);
  });
  const matched = marks.map(({ label }) => byLabel.get(alignmentLabel(label))?.shift()?.words);
  const unmatched = [...byLabel.values()].flat().filter(block => block.words.length)
    .sort((a, b) => a.index - b.index).map(({ label, index }) => `${index + 1}. ${label}`);
  const tune = abcjs.parseOnly(normalized)[0] as any;
  if (!tune) throw new Error('Could not parse the score.');
  const notes = new Map<number, boolean>();
  for (const line of tune.lines ?? []) for (const staff of line.staff ?? [])
    for (const voice of staff.voices ?? []) for (const event of voice)
      if (event.el_type === 'note' && event.pitches?.length && event.startChar >= 0)
        notes.set(event.startChar, !isAttack(event));
  let offset = 0, section = -1, active = '';
  const aligned = new Set<number>();
  const out: string[] = [];
  for (const line of normalized.split('\n')) {
    if (marks[section + 1]?.offset === offset) section++;
    const voice = /^\s*V:\s*(\S+)/i.exec(line);
    if (voice) active = voice[1].toLowerCase();
    out.push(line);
    const block = matched[section];
    if (block?.length && active === 'vocal' && !voice && !/^\s*(?:[A-Za-z]:|%)/.test(line)) {
      const starts = [...notes].filter(([pos]) => pos >= offset && pos < offset + line.length).sort((a, b) => a[0] - b[0]);
      const words = starts.map(([, tied]) => tied ? '*' : block.shift() ?? '*');
      if (words.some(word => word !== '*')) {
        aligned.add(section);
        out.push(`w:${words.join(' ')}`);
      }
    }
    offset += line.length + 1;
  }
  return {
    abc: aligned.size ? out.join(abc.includes('\r\n') ? '\r\n' : '\n') : abc,
    remaining: matched.reduce((n, block) => n + (block?.length ?? 0), 0),
    skipped: marks.flatMap(({ label }, i) => aligned.has(i) ? [] : [`${i + 1}. ${label}`]),
    unmatched,
  };
}

type LyricLine = { line: number; section: number; events: LyricEvent[]; words: number[] };
type LyricToken = { text: string; rendered: string };
const emptyLyric = '';
const renderedLyric = (event: LyricEvent, verse: number) => {
  const lyric = event.lyric?.[verse];
  return lyric?.syllable ? `${lyric.syllable}\u0000${lyric.divider}` : emptyLyric;
};

function scoreLines(abc: string) {
  const normalized = abc.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const marks = abcSectionMarks(normalized);
  const tune = abcjs.parseOnly(normalized)[0] as any;
  if (!tune) throw new Error('Could not parse the score.');
  const events: LyricEvent[] = [];
  for (const line of tune.lines ?? []) for (const staff of line.staff ?? [])
    for (const voice of staff.voices ?? []) for (const event of voice)
      if (event.el_type === 'note' && event.startChar >= 0) events.push(event);
  const groups: LyricLine[] = [];
  let offset = 0, vocal = false;
  lines.forEach((line, index) => {
    const voice = /^\s*V:\s*(\S+)/i.exec(line);
    if (voice) vocal = voice[1].toLowerCase() === 'vocal';
    if (vocal && !voice && !/^\s*(?:[A-Za-z]:|%|$)/.test(line)) {
      const notes = events.filter(event => event.startChar >= offset && event.startChar < offset + line.length)
        .sort((a, b) => a.startChar - b.startChar);
      const words: number[] = [];
      for (let j = index + 1; j < lines.length && /^\s*w:/i.test(lines[j]); j++) words.push(j);
      if (notes.length) groups.push({ line: index, section: sectionAtChar(marks, offset), events: notes, words });
    }
    offset += line.length + 1;
  });
  return { lines, groups };
}

/** Source note offsets for each editable verse, in the normalized ABC. */
export function lyricAttachments(abc: string) {
  try {
    const { groups } = scoreLines(abc);
    return groups.flatMap((group, index) => group.events.filter(isAttack).flatMap(event =>
      (event.lyric ?? []).flatMap((lyric, verse) => {
        if (!lyric.syllable || group.words[verse] === undefined) return [];
        let first = index, last = index;
        while (first > 0 && groups[first - 1].section === group.section && groups[first - 1].words[verse] !== undefined) first--;
        while (last + 1 < groups.length && groups[last + 1].section === group.section && groups[last + 1].words[verse] !== undefined) last++;
        const domain = groups.slice(first, last + 1).flatMap(part => part.events.filter(isAttack).map(note => note.startChar));
        return [{ char: event.startChar, verse, text: lyric.syllable, domain }];
      })));
  } catch { return []; }
}

function readTokens(text: string): string[] {
  const body = text.replace(/^\s*w:\s*/i, '').trim();
  if (/[|~\\%]/.test(body) || /(^|\s)-|--/.test(body)) throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
  const tokens: string[] = [];
  for (const part of body.split(/\s+/).filter(Boolean)) {
    if (part === '*' || part === '_') { tokens.push(part); continue; }
    if (/[*_]/.test(part)) throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
    const pieces = part.match(/[^-]+-?/g) ?? [];
    if (pieces.join('') !== part) throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
    tokens.push(...pieces);
  }
  return tokens;
}

/** Move one syllable within a section. A refused edit returns the original ABC. */
export function moveLyric(abc: string, char: number, verse: number, delta: number, single: boolean): { abc: string; message?: string; focusChar?: number } {
  try {
    if (!Number.isInteger(delta) || !delta) return { abc };
    const { lines, groups } = scoreLines(abc);
    const selected = groups.findIndex(group => group.events.some(event => event.startChar === char && isAttack(event)) && group.words[verse] !== undefined);
    if (selected < 0) throw new Error('This lyric cannot be moved; edit its w: text.');
    const section = groups[selected].section;
    let first = selected, last = selected;
    while (first > 0 && groups[first - 1].section === section && groups[first - 1].words[verse] !== undefined) first--;
    while (last + 1 < groups.length && groups[last + 1].section === section && groups[last + 1].words[verse] !== undefined) last++;
    const domain = groups.slice(first, last + 1);
    const slots: Array<{ event: LyricEvent; token: LyricToken }> = [];
    for (const group of domain) {
      const words = readTokens(lines[group.words[verse]]);
      let at = 0;
      for (const event of group.events) {
        const next = words[at];
        if (!event.pitches?.length) {
          if (next === '_') throw new Error('This verse uses a melisma across a rest; edit its w: text.');
          if (next === '*') at++;
          continue;
        }
        const text = words[at++] ?? '*';
        if (!isAttack(event)) { if (text !== '*') throw new Error('This verse uses tied-note lyrics; edit its w: text.'); continue; }
        const rendered = renderedLyric(event, verse);
        if ((text === '*' || text === '_') !== !rendered) throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
        slots.push({ event, token: { text, rendered } });
      }
      if (at < words.length) throw new Error('This verse has words beyond its notes; edit its w: text.');
    }
    const index = slots.findIndex(slot => slot.event.startChar === char);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= slots.length) throw new Error('No free notes left in this section.');
    const tokens = slots.map(slot => slot.token);
    if (!tokens[index].rendered) throw new Error('Select a syllable to move.');
    if (single) {
      if (tokens[index + 1]?.text === '_') throw new Error('A melisma cannot be moved alone; edit its w: text.');
      const step = Math.sign(delta);
      for (let i = index + step; step > 0 ? i <= target : i >= target; i += step)
        if (tokens[i].text !== '*') throw new Error('Occupied note: move blocked.');
      tokens[target] = tokens[index]; tokens[index] = { text: '*', rendered: emptyLyric };
    } else if (delta > 0) {
      if (tokens.slice(-delta).some(token => token.text !== '*')) throw new Error('No free notes left in this section.');
      tokens.splice(index, 0, ...Array.from({ length: delta }, () => ({ text: '*', rendered: emptyLyric })));
      tokens.splice(-delta);
    } else {
      if (tokens.slice(target, index).some(token => token.text !== '*')) throw new Error('Occupied note: move blocked.');
      tokens.splice(target, -delta);
      tokens.push(...Array.from({ length: -delta }, () => ({ text: '*', rendered: emptyLyric })));
    }
    let slot = 0;
    for (const group of domain) {
      const before = slot;
      const output: string[] = [];
      let rests = 0;
      for (const event of group.events) {
        if (!event.pitches?.length) { rests++; continue; }
        const token = isAttack(event) ? tokens[slot++].text : '*';
        if (token === '*' || token === '_') output.push(...Array(rests).fill('*'));
        output.push(token); rests = 0;
      }
      if (tokens.slice(before, slot).some((token, i) => token.text !== slots[before + i].token.text))
        lines[group.words[verse]] = `w:${output.join(' ')}`;
    }
    const result = lines.join(abc.includes('\r\n') ? '\r\n' : '\n');
    const checked = scoreLines(result).groups;
    const after = checked.slice(first, last + 1).flatMap(group => group.events.filter(isAttack));
    if (after.length !== slots.length || after.some((event, i) => renderedLyric(event, verse) !== tokens[i].rendered))
      throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
    if (checked.length !== groups.length || groups.some((group, i) => {
      const next = checked[i];
      return !next || next.events.length !== group.events.length || group.events.some((event, j) => {
        const other = next.events[j];
        const count = Math.max(event.lyric?.length ?? 0, other.lyric?.length ?? 0);
        return Array.from({ length: count }, (_, v) => v).some(v =>
          (v !== verse || i < first || i > last) && renderedLyric(event, v) !== renderedLyric(other, v));
      });
    })) throw new Error('This verse uses unsupported lyric controls; edit its w: text.');
    return { abc: result, focusChar: after[target].startChar };
  } catch (error) { return { abc, message: error instanceof Error ? error.message : String(error) }; }
}
