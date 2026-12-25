// routes/training/abcScores.ts — the dataset's ABC scores step (contracts/abcScores.ts):
// a SheetSage2 lead sheet beside every track, for whichever model trains on the dataset.
// Mounted at /api/training by index.ts.

import { Router, type Request } from 'express';
import * as repo from '../../services/training/datasetsRepo.js';
import { buildSamples } from '../../services/training/datasetScan.js';
import { abcScoresStatus, type AbcScoresJobOpts } from '../../services/training/datasetScores.js';
import * as queue from '../../services/training/labelingQueue.js';
import { hasActivePipeline } from '../../services/training/pipelineRunner.js';
import { trainingOp, TrainingOperationFailure } from '../../services/training/operations.js';
import { aceTrainExe } from '../../services/training/aceTrain.js';
import type { TrainingDatasetRow } from '../../services/training/types.js';

const router = Router();

const dataset = (req: Request): TrainingDatasetRow => {
  const ds = repo.getDataset(String(req.params.id));
  if (!ds) throw new TrainingOperationFailure(404, { error: 'Dataset not found' });
  return ds;
};

/** GET /datasets/:id/abc-scores — how many tracks have a score, and whether the transcriber is installed. */
router.get('/datasets/:id/abc-scores', trainingOp(async req => abcScoresStatus(await buildSamples(dataset(req)))));

/** POST /datasets/:id/abc-scores — body AbcScoresRequest: transcribe the tracks without a score, or all with `redo`. */
router.post('/datasets/:id/abc-scores', trainingOp(async (req, res) => {
  const ds = dataset(req);
  const redo = (req.body as { redo?: unknown } | undefined)?.redo;
  if (redo !== undefined && typeof redo !== 'boolean') throw new TrainingOperationFailure(400, { error: 'redo must be true or false' });
  if (queue.activeJobForDataset(ds.id) || hasActivePipeline()) throw new TrainingOperationFailure(409, { error: 'A job or pipeline is queued or running for this dataset.' });
  const { missingModels } = abcScoresStatus([]);
  if (missingModels.length) throw new TrainingOperationFailure(409, { error: `Install the lead-sheet transcriber from Models first: ${missingModels.join(', ')}` });
  if (!aceTrainExe()) throw new TrainingOperationFailure(409, { error: 'ace-train is not in this build: rebuild the engine.' });
  const opts: AbcScoresJobOpts = { redo: redo === true };
  const job = queue.startAbcScoresJob(ds.id, opts);
  res.status(202).json({ jobId: job.id, job: queue.toSummary(job) });
}));

export default router;
