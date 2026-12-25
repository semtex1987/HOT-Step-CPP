// training/datasetScores.ts — the dataset's ABC scores step: a SheetSage2 lead sheet
// (`<audio stem>.abc`, abcSidecar.ts) beside every track, whatever model trains on it.
//
// The step is a `yue2-sheet` job over a private manifest of the dataset's own tracks, run
// by the same pass as the YuE2 sheet stage (transcribeSheetManifest). Flash Prepare and
// YuE2 training read the sidecars it writes, and transcribe any still missing themselves
// (flashRunner, ensureYue2ManifestScores below), so a run never trains without its scores
// unnoticed.

import fs from 'node:fs';
import path from 'node:path';
import type { AbcScoresStatus } from '../../contracts/abcScores.js';
import { readAbcSidecar, writeAbcSidecar } from './abcSidecar.js';
import { getDataset } from './datasetsRepo.js';
import { buildSamples } from './datasetScan.js';
import { finishJob, isCancelled, type TrainingJob } from './labelingQueue.js';
import { jobsDir } from './paths.js';
import type { TrainingSample } from './types.js';
import { missingYue2SheetModels, readYue2AbcStatus, seedAbcManifestFromSidecars, yue2SheetsDone } from './yue2Sheet.js';
import { log, runYue2AceTrain } from './yue2TrainRunner.js';

/** Tracks the step scores: on disk and not excluded. An instrumental is left out:
 *  its score has no sung bar, so it is never saved (writeAbcSidecar). */
export const scoreTargets = (samples: TrainingSample[]): TrainingSample[] =>
  samples.filter(s => !s.excluded && !s.fileMissing && !s.isInstrumental);

export function abcScoresStatus(samples: TrainingSample[]): AbcScoresStatus {
  const targets = scoreTargets(samples);
  const scored = targets.filter(s => readAbcSidecar(s.audioPath)).length;
  return { total: targets.length, scored, missing: targets.length - scored, missingModels: missingYue2SheetModels() };
}

/** A private yue2-sheet manifest of `tracks`. The engine names a source by its basename;
 *  the unique `latents` key lets the runner tell same-named files in different folders apart. */
export function writeSheetManifest(file: string, tracks: TrainingSample[]): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sources = tracks.map((s, i) => ({ name: path.basename(s.audioPath), source: path.resolve(s.audioPath), latents: `abc-${i}` }));
  fs.writeFileSync(file, JSON.stringify({ sources }), 'utf8');
  return sources.length;
}

/** Save a private manifest's new scores beside the audio. Without `redo`, a score that
 *  appeared while the pass ran is kept; with it, the score replaced is backed up first. */
export function saveSheetManifestScores(file: string, redo: boolean): number {
  const { sources } = JSON.parse(fs.readFileSync(file, 'utf8')) as { sources: Array<{ source: string; abc?: unknown; abc_error?: unknown }> };
  let saved = 0;
  for (const row of sources) {
    if (typeof row.abc !== 'string' || !row.abc.trim() || (typeof row.abc_error === 'string' && row.abc_error.trim())) continue;
    const old = readAbcSidecar(row.source);
    if (old && (!redo || old === row.abc.trim())) continue;
    if (writeAbcSidecar(row.source, row.abc, { keepBackups: redo })) saved++;
  }
  return saved;
}

export interface AbcScoresJobOpts { redo: boolean }

/** POST /datasets/:id/abc-scores. The engine stays up, as for labelling's key pass;
 *  when the transcriber cannot load beside it, the pass runs again with it stopped. */
export async function runAbcScoresJob(job: TrainingJob, deps = { missingModels: missingYue2SheetModels, run: runYue2AceTrain }): Promise<void> {
  const { redo } = (job.opts ?? {}) as AbcScoresJobOpts;
  // The job's own folder (its _meta.json lives there too); only the manifest is removed after.
  const manifest = path.join(jobsDir(), job.id, 'abc-scores.json');
  try {
    const ds = getDataset(job.datasetId);
    if (!ds) throw new Error('Dataset not found');
    const targets = scoreTargets(await buildSamples(ds));
    const tracks = redo ? targets : targets.filter(s => !readAbcSidecar(s.audioPath));
    if (isCancelled(job)) return;
    if (!tracks.length) {
      log(job, 'info', 'Every track already has an ABC score.');
      finishJob(job, 'done');
      return;
    }
    writeSheetManifest(manifest, tracks);
    job.total = tracks.length;
    log(job, 'info', `Transcribing ${tracks.length} track(s) to ABC scores${redo ? ', replacing the scores they have (each kept as a backup)' : ''}.`);
    const { transcribeSheetManifest } = await import('./yue2ArTrainRunner.js');
    const opts = { manifest, only: '', force: redo, fast: false, datasetSlug: ds.slug };
    const save = (file: string) => saveSheetManifestScores(file, redo);
    let saved: number;
    try {
      saved = await transcribeSheetManifest(job, opts, deps, save, false);
    } catch (err) {
      if (isCancelled(job) || !/^SheetSage2 load failed/.test(err instanceof Error ? err.message : '')) throw err;
      log(job, 'info', 'The transcriber could not load beside the engine; stopping the engine for the pass and restarting it afterwards.');
      saved = await transcribeSheetManifest(job, opts, deps, save, true);
    }
    if (isCancelled(job)) return;
    log(job, 'info', `${saved} ABC score(s) saved beside the audio. A track whose score failed to render has none; run the step again or leave it, training goes on without it.`);
    finishJob(job, 'done');
  } catch (err) {
    if (!isCancelled(job) && job.status !== 'failed') finishJob(job, 'failed', err instanceof Error ? err.message : String(err));
  } finally {
    fs.rmSync(manifest, { force: true });
  }
}

/** Before YuE2 training: copy the scores beside the audio into the latent manifest and
 *  transcribe the sources still without one, so the trainer's cot=full draw has them.
 *  Without the transcriber installed it says so in the job log and training goes on. */
export async function ensureYue2ManifestScores(job: TrainingJob, manifest: string,
  deps = { missingModels: missingYue2SheetModels, run: runYue2AceTrain }): Promise<void> {
  // No manifest or no sources: preparation reports that itself.
  if (!readYue2AbcStatus(manifest)?.sources) return;
  seedAbcManifestFromSidecars(manifest);
  const status = readYue2AbcStatus(manifest);
  if (!status || yue2SheetsDone(status)) return;
  const without = status.sources - status.sourcesWithAbc - status.sourcesWithError;
  const missing = deps.missingModels();
  if (missing.length) {
    log(job, 'warn', `${without} song(s) have no ABC score and the transcriber is not installed (${missing.join(', ')}); they train without one.`);
    return;
  }
  log(job, 'info', `Transcribing ABC scores for the ${without} song(s) without one before training.`);
  const { transcribeSheetManifest } = await import('./yue2ArTrainRunner.js');
  await transcribeSheetManifest(job, { manifest, only: '', force: false, fast: false, datasetSlug: '' }, deps);
}
