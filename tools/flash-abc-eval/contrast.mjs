#!/usr/bin/env node
// Builds the contrast set eval.mjs measures against: the features of every ABC sidecar in every
// dataset with at least --min songs that have one, grouped by album, with an artist key so an
// album is never contrasted with the same artist's other albums. Reads datasets through the
// running app (--app, default http://localhost:3000) and writes --out (default the training
// folder's flash-abc-contrast.json). Copy the file to another PC to evaluate there.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { features } from './features.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
const app = String(args.app || 'http://localhost:3000');
const min = Number(args.min || 8);
const out = String(args.out || path.join(JSON.parse(execFileSync(process.execPath, [path.join(repo, 'server/node_modules/tsx/dist/cli.mjs'), 'scripts/data-paths.ts'],
  { cwd: path.join(repo, 'server'), encoding: 'utf8' })).children.training, 'flash-abc-contrast.json'));

export const artistKey = (d) => String(d.artistName || d.defaultArtist || d.slug.split('_')[0]).toLowerCase().replace(/[^a-z0-9]/g, '');
const list = await (await fetch(`${app}/api/training/datasets`)).json();
const albums = [];
for (const d of (list.datasets || list).filter((x) => !/-\d+$/.test(x.slug))) {
  const o = await (await fetch(`${app}/api/training/datasets/${d.id}`)).json();
  const songs = [];
  for (const s of (o.samples || []).filter((x) => !x.excluded && !x.fileMissing)) {
    const file = s.audioPath.replace(/\.[^.\\/]+$/, '') + '.abc';
    if (!fs.existsSync(file)) continue;
    try { const f = features(fs.readFileSync(file, 'utf8')); if (f.voc || f.ins) songs.push(f); } catch { /* unparsable */ }
  }
  if (songs.length >= min) albums.push({ slug: d.slug, artist: artistKey(d), songs });
}
fs.writeFileSync(out, JSON.stringify({ built: new Date().toISOString(), albums }));
console.log(`${albums.length} albums, ${albums.reduce((a, b) => a + b.songs.length, 0)} songs -> ${out}`);
