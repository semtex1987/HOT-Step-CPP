// Melody and rhythm features of an ABC score, and the distances the evaluation uses.
// Pure functions: eval.mjs does the sampling and the report, features.test.mjs checks these.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const abcjs = createRequire(path.join(here, '../../server/package.json'))('abcjs');

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const VOICES = ['voc', 'ins'];
export const KEYS = ['degree', 'interval', 'dur', 'pos'];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Tonic pitch class from the first K: line; C when absent or unreadable. */
export function tonic(abc) {
  const m = /^K:\s*([A-G])([#b]?)/m.exec(abc);
  return m ? (PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12 : 0;
}

/** Normalised histogram with a small floor, so the Jensen-Shannon divergence stays finite. */
export function hist(values, bins) {
  const h = new Array(bins).fill(1e-3);
  for (const v of values) h[v]++;
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((x) => x / sum);
}

/** Notes of each voice (Vocal, Ins) as {s, d, p}: start and length in quarter notes, MIDI pitch. */
export function parseVoices(abc) {
  const tune = abcjs.parseOnly(abc)[0];
  if (!tune) throw new Error('unparsable');
  const audio = tune.setUpAudio();
  const ids = [...new Set([...abc.matchAll(/^V:\s*(\S+)/gm)].map((m) => m[1]))];
  const voices = {};
  for (const [name, re] of [['voc', /^vocal/i], ['ins', /^ins/i]]) {
    const i = ids.findIndex((id) => re.test(id));
    voices[name] = (i >= 0 ? audio.tracks[i] ?? [] : []).filter((n) => n.cmd === 'note')
      .map((n) => ({ s: n.start * 4, d: n.duration * 4, p: n.pitch }));
  }
  return { voices, warnings: (tune.warnings ?? []).length };
}

/** Per voice with at least 8 notes: scale degree, melodic interval, note length and onset-in-beat histograms. */
export function features(abc) {
  const { voices, warnings } = parseVoices(abc);
  const k = tonic(abc);
  const f = { warnings, intervals: {}, tokens: {} };
  for (const v of VOICES) {
    const notes = voices[v];
    f.intervals[v] = notes.slice(1).map((n, j) => n.p - notes[j].p);
    // Interval and length of each step, with repeats collapsed, for the copy check: a held or
    // repeated note shared by every song is not a copied phrase.
    f.tokens[v] = notes.slice(1).map((n, j) => `${f.intervals[v][j]}:${Math.round(Math.log2(n.d) * 2)}`).filter((t, j, all) => t !== all[j - 1]);
    if (notes.length < 8) { f[v] = null; continue; }
    f[v] = {
      degree: hist(notes.map((n) => (((n.p - k) % 12) + 12) % 12), 12),
      interval: hist(f.intervals[v].map((x) => clamp(x, -12, 12) + 12), 25),
      dur: hist(notes.map((n) => clamp(Math.round(Math.log2(n.d) + 4), 0, 7)), 8),  // 1/16 to 8 beats
      pos: hist(notes.map((n) => Math.round((n.s % 1) * 4) % 4), 4),               // 16th position in the beat
    };
  }
  return f;
}

export function js(p, q) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const m = (p[i] + q[i]) / 2;
    s += 0.5 * p[i] * Math.log(p[i] / m) + 0.5 * q[i] * Math.log(q[i] / m);
  }
  return s;
}

/** An album's profile: the mean histogram per voice and feature over its songs. */
export function profile(featureList) {
  const out = {};
  for (const v of VOICES) {
    const have = featureList.filter((f) => f[v]);
    if (!have.length) continue;
    out[v] = {};
    for (const k of KEYS) out[v][k] = have[0][v][k].map((_, i) => have.reduce((a, f) => a + f[v][k][i], 0) / have.length);
  }
  return out;
}

/** Mean Jensen-Shannon divergence of a song's features from a profile, over the voices and features both have. */
export function distance(f, prof) {
  let s = 0, n = 0;
  for (const v of VOICES) for (const k of KEYS) {
    if (!f[v] || !prof[v]) continue;
    s += js(f[v][k], prof[v][k]); n++;
  }
  return n ? s / n : NaN;
}

/** Expected log-likelihood ratio per note, album against the other albums pooled, averaged over voices and
 *  features. Positive: the score's notes are more typical of the album than of the rest. A featureless
 *  average score lands below the album's own songs, so it does not reward a generic score. */
export function llr(f, own, others) {
  let s = 0, n = 0;
  for (const v of VOICES) for (const k of KEYS) {
    if (!f[v] || !own[v] || !others[v]) continue;
    s += f[v][k].reduce((a, h, i) => a + h * Math.log(own[v][k][i] / others[v][k][i]), 0); n++;
  }
  return n ? s / n : NaN;
}

/** Longest run of identical consecutive items two sequences share (a verbatim-copy signal). */
export function longestShared(a, b) {
  let best = 0;
  let prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) if (a[i - 1] === b[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
    prev = cur;
  }
  return best;
}

/** Mean and 95% bootstrap interval of the mean. */
export function meanCI(values, rounds = 2000, seed = 1) {
  const xs = values.filter(Number.isFinite);
  if (!xs.length) return { mean: NaN, lo: NaN, hi: NaN, n: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  let state = seed >>> 0;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const means = [];
  for (let r = 0; r < rounds; r++) {
    let s = 0;
    for (let i = 0; i < xs.length; i++) s += xs[Math.floor(rand() * xs.length)];
    means.push(s / xs.length);
  }
  means.sort((a, b) => a - b);
  return { mean, lo: means[Math.floor(rounds * 0.025)], hi: means[Math.floor(rounds * 0.975)], n: xs.length };
}
