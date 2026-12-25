// The dataset's ABC scores step, shared by the Node server and the React UI (types only).
//   GET  /api/training/datasets/:id/abc-scores -> AbcScoresStatus
//   POST /api/training/datasets/:id/abc-scores <- AbcScoresRequest, -> { jobId, job }

/** Tracks on disk, not excluded and not instrumental, and how many have a `<stem>.abc` score. */
export interface AbcScoresStatus {
  total: number;
  scored: number;
  missing: number;
  /** The transcriber files that are not installed; empty when it can run. */
  missingModels: string[];
}

export interface AbcScoresRequest {
  /** Transcribe every track again, not only those without a score. Replaced scores are backed up. */
  redo?: boolean;
}
