// training/flashReview.ts — the listening test on a Flash LM run's ladder, the same one MM3
// and YuE2 have: blind rung letters (flashRuns.ts), likeness and corruption scores with notes
// per checkpoint, one album verdict per run, and cleanup once a rung is chosen.
//
// Scores live in their own tables (flash_rung_scores, flash_album_scores), so one family's
// verdicts never feed another's calibration. The routes (flashLadder.ts) hold the dataset's
// review lock and the stale checks.

import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../../db/database.js';
import { getAllPresets } from '../../db/lireekDb.js';
import type { FlashAlbumScore, FlashCleanupPlan, FlashRungScore, FlashTrainedDirection } from '../../contracts/flashTraining.js';
import { removeSync } from '../fsRemove.js';
import { flashAdapterFile, flashDitRunDir, flashStateFile } from './flashTrain.js';
import { flashAdapterSteps, flashBlindLabels, flashRungAdapters, flashStateSteps, lossAt, readFlashLog, type FlashRunInfo } from './flashRuns.js';
import { flashPreviewDir, listFlashPreviews } from './flashPreview.js';
import { dirBytes, type Yue2CleanupChoice, type Yue2CleanupItem } from './yue2Cleanup.js';

type Ds = { id: string; slug: string };

const rungRow = (r: Record<string, unknown>): FlashRungScore => ({
  run: r.run as string, step: r.step as number, checkpointDir: r.checkpoint_dir as string, loss: r.loss as number | null,
  likeness: r.likeness as number | null, corruption: r.corruption as number | null, notes: (r.notes as string) ?? '',
  blind: r.blind === 1, blindLabel: (r.blind_label as string) ?? '', updatedAt: r.updated_at as string,
});
const clamp = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null; };
const direction = (v: unknown): FlashTrainedDirection | null => v === 'under' || v === 'right' || v === 'over' ? v : null;
const note = (v: unknown) => String(v).slice(0, 4000);

/** A rung's score key: the adapter file, which is unique per run and step. */
const rungKey = (run: Pick<FlashRunInfo, 'musicDir'>, step: number) => flashAdapterFile(run.musicDir, step);

export function listFlashRungScores(datasetId: string, runName: string): FlashRungScore[] {
  return (getDb().prepare('SELECT * FROM flash_rung_scores WHERE dataset_id = ? AND run = ? ORDER BY step')
    .all(datasetId, runName) as Array<Record<string, unknown>>).map(rungRow);
}

/** Upsert the judgement on one checkpoint. A field the client did not send keeps its stored value;
 *  a blind rating must name the step's own letter. */
export function scoreFlashRung(ds: Ds, run: FlashRunInfo,
  input: { step: number; likeness?: number | null; corruption?: number | null; notes?: string; blind?: boolean; blindLabel?: string }): FlashRungScore {
  if (!run.steps.includes(input.step)) throw new Error(`No checkpoint at step ${input.step}`);
  const key = rungKey(run, input.step);
  const db = getDb();
  const prior = db.prepare('SELECT * FROM flash_rung_scores WHERE checkpoint_dir = ?').get(key) as Record<string, unknown> | undefined;
  const was = prior ? rungRow(prior) : null;
  const rated = input.likeness !== undefined || input.corruption !== undefined;
  if (rated && input.blind === true && (!input.blindLabel || input.blindLabel !== flashBlindLabels(run.dir, run.run, run.steps)[input.step]))
    throw new Error('Blind label does not match this checkpoint');
  const blind = rated ? input.blind === true : !!was?.blind;
  db.prepare(`INSERT INTO flash_rung_scores (checkpoint_dir, dataset_id, dataset_slug, run, step, loss, likeness, corruption, notes, blind, blind_label)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(checkpoint_dir) DO UPDATE SET loss = excluded.loss, likeness = excluded.likeness, corruption = excluded.corruption,
      notes = excluded.notes, blind = excluded.blind, blind_label = excluded.blind_label, updated_at = datetime('now')`)
    .run(key, ds.id, ds.slug, run.run, input.step, lossAt(readFlashLog(run.musicDir).loss, input.step) ?? null,
      input.likeness === undefined ? (was?.likeness ?? null) : clamp(input.likeness),
      input.corruption === undefined ? (was?.corruption ?? null) : clamp(input.corruption),
      input.notes === undefined ? (was?.notes ?? '') : note(input.notes),
      blind ? 1 : 0, rated ? (blind ? input.blindLabel! : '') : (was?.blindLabel ?? ''));
  return rungRow(db.prepare('SELECT * FROM flash_rung_scores WHERE checkpoint_dir = ?').get(key) as Record<string, unknown>);
}

export function getFlashAlbumScore(runName: string): FlashAlbumScore | null {
  const r = getDb().prepare('SELECT * FROM flash_album_scores WHERE run = ?').get(runName) as Record<string, unknown> | undefined;
  return r ? { run: r.run as string, score: r.score as number | null, instruments: direction(r.instruments), vocals: direction(r.vocals),
    notes: (r.notes as string) ?? '', updatedAt: r.updated_at as string } : null;
}

export function scoreFlashAlbum(ds: Ds, runName: string,
  input: { score?: number | null; instruments?: string | null; vocals?: string | null; notes?: string }): FlashAlbumScore {
  const prior = getFlashAlbumScore(runName);
  getDb().prepare(`INSERT INTO flash_album_scores (run, dataset_id, dataset_slug, score, instruments, vocals, notes) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(run) DO UPDATE SET score = excluded.score, instruments = excluded.instruments, vocals = excluded.vocals, notes = excluded.notes, updated_at = datetime('now')`)
    .run(runName, ds.id, ds.slug,
      input.score === undefined ? (prior?.score ?? null) : clamp(input.score),
      input.instruments === undefined ? (prior?.instruments ?? null) : direction(input.instruments),
      input.vocals === undefined ? (prior?.vocals ?? null) : direction(input.vocals),
      input.notes === undefined ? (prior?.notes ?? '') : note(input.notes));
  return getFlashAlbumScore(runName)!;
}

// ── cleanup ──────────────────────────────────────────────────────────────

function localDirectory(dir: string): boolean {
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Refusing to clean up a linked or invalid folder: ${dir}`);
  return true;
}

function localFile(file: string): void {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Refusing to clean up a linked or invalid file: ${file}`);
}

const pathKey = (file: string) => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);

export function flashPresetRefs(): Set<string> {
  return new Set(getAllPresets().flatMap(preset =>
    [preset.flash_lm_adapter_path, preset.flash_plan_adapter_path, preset.flash_dit_adapter_path]
      .filter((ref): ref is string => typeof ref === 'string' && ref !== '').map(pathKey)));
}

function parts(run: FlashRunInfo, step: number) {
  if (!run.steps.includes(step)) throw new Error(`No checkpoint at step ${step}`);
  if (!localDirectory(run.dir) || !localDirectory(run.musicDir)) throw new Error('Flash run folder is missing');
  const planDir = path.join(run.dir, 'plan');
  const ditDir = flashDitRunDir(run.run);
  const hasPlan = !!run.manifest.phases && localDirectory(planDir);
  const hasDit = !!run.manifest.dit && localDirectory(ditDir);

  const keptAdapters = flashRungAdapters(run.run, run.dir, run.manifest, step);
  const protectedRefs = flashPresetRefs();
  for (const adapter of Object.values(keptAdapters)) {
    if (!adapter) continue;
    localFile(adapter);
    protectedRefs.add(pathKey(adapter));
  }

  const others: string[] = [];
  const resume: string[] = [];
  const checkpoints = (dir: string, keptAdapter: string, keptStep?: number) => {
    for (const n of flashAdapterSteps(dir)) {
      const file = flashAdapterFile(dir, n);
      if (!protectedRefs.has(pathKey(file))) others.push(file);
    }
    for (const n of flashStateSteps(dir)) {
      const state = flashStateFile(dir, n);
      if (n === keptStep || flashAdapterFile(dir, n) === keptAdapter) resume.push(state);
      else others.push(state);
    }
  };
  checkpoints(run.musicDir, keptAdapters.flashLmAdapter, step);
  if (hasPlan) resume.push(...flashStateSteps(planDir).map(n => flashStateFile(planDir, n)));
  if (hasDit) {
    checkpoints(ditDir, keptAdapters.flashDitAdapter);
    // The trainer quarantines saves when a resume supersedes them.
    for (const name of fs.readdirSync(ditDir).filter(name => /^orphaned-[0-9a-f-]{36}$/i.test(name))) {
      const folder = path.join(ditDir, name);
      if (localDirectory(folder)) checkpoints(folder, '');
    }
  }

  const previews = [run.dir, ...(hasDit ? [ditDir] : [])].flatMap(dir => {
    const previewsDir = flashPreviewDir(dir);
    if (!localDirectory(previewsDir)) return [];
    return listFlashPreviews(dir).filter(v => !v.base && v.step !== step && !v.pruned)
      .map(record => ({ wav: path.join(previewsDir, record.file), record }));
  });
  for (const file of [...others, ...resume]) localFile(file);
  for (const { wav } of previews) {
    localFile(wav);
    localFile(`${wav}.json`);
  }
  return { others, resume, previews, keptAdapters };
}

const size = (files: string[]) => files.reduce((s, f) => { try { return s + fs.statSync(f).size; } catch { return s; } }, 0);

export function planFlashCleanup(run: FlashRunInfo, step: number, otherRuns: Yue2CleanupItem): FlashCleanupPlan {
  const { others, resume, previews, keptAdapters } = parts(run, step);
  return {
    run: run.run, step, keep: keptAdapters.flashLmAdapter, keptAdapters,
    caches: { count: 0, bytes: 0 },
    otherCheckpoints: { count: others.length, bytes: size(others), detail: others.map(f => path.relative(path.dirname(run.dir), f)) },
    otherRuns,
    resume: { count: resume.length, bytes: size(resume) },
    otherPreviews: { count: previews.length, bytes: size(previews.map(v => v.wav)) },
  };
}

/** Delete what `choice` names (other runs are the route's: each is re-checked under its own lock). */
export function runFlashCleanup(run: FlashRunInfo, step: number, choice: Yue2CleanupChoice): { freedBytes: number; done: string[] } {
  const { others, resume, previews } = parts(run, step);
  let freed = 0; const done: string[] = [];
  if (choice.otherCheckpoints && others.length) {
    freed += size(others); for (const f of others) removeSync(f, { force: true });
    done.push(`${others.length} other checkpoint file(s)`);
  }
  if (choice.otherPreviews && previews.length) {
    for (const { wav, record } of previews) {
      freed += size([wav]);
      removeSync(wav, { force: true });
      const { audioUrl: _url, ...rec } = record;
      fs.writeFileSync(`${wav}.json`, JSON.stringify({ ...rec, pruned: true }, null, 2), 'utf8');
    }
    done.push(`${previews.length} other preview(s)`);
  }
  if (choice.resume && resume.length) {
    freed += size(resume); for (const f of resume) removeSync(f, { force: true });
    done.push(`${resume.length} resume state file(s)`);
  }
  return { freedBytes: freed, done };
}

/** Bytes of a whole run folder, for the other-runs item. */
export const flashRunBytes = (run: Pick<FlashRunInfo, 'dir' | 'run'>): number => dirBytes(run.dir) + dirBytes(flashDitRunDir(run.run));
