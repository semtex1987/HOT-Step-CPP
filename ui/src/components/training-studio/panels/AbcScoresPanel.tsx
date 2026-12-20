// AbcScoresPanel.tsx — the dataset's ABC scores step: a SheetSage2 lead sheet beside
// every track (`<track>.abc`), whatever model trains on the dataset. Flash Prepare and
// YuE2 training read these, and transcribe any still missing before they run.

import React, { useEffect, useRef, useState } from 'react';
import { FileMusic, Loader2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SheetTranscriberPicker } from '@/components/cover-studio/lyrics/SheetTranscriberPicker';
import { Toggle } from '@/components/shared/controls/Toggle';
import { CARD } from '@/components/training-studio/lib/yue2CardUi';
import { queryManager } from '@/queries/invalidation';
import { trainingQueries } from '@/queries/training-data/queries';
import { useActiveTrainingJob } from '@/queries/training-runs/hooks';
import { useTrainingStore } from '@/stores/trainingStore';

export const AbcScoresPanel: React.FC = () => {
  const { t } = useTranslation();
  const client = useQueryClient();
  const datasetId = useTrainingStore(s => s.selectedDatasetId) ?? '';
  const worker = useTrainingStore(s => s.trainingWorker);
  const startAbcScores = useTrainingStore(s => s.startAbcScores);
  const job = useActiveTrainingJob();
  const busy = !!job && job.datasetId === datasetId && (job.status === 'queued' || job.status === 'running');
  const transcribing = busy && job?.kind === 'yue2-sheet';
  const query = useQuery({ ...trainingQueries.abcScores(worker, datasetId, transcribing), enabled: !!datasetId });
  const [redo, setRedo] = useState(false);
  const [starting, setStarting] = useState(false);

  // The last poll can predate the job's end: read once more when it finishes.
  const was = useRef(transcribing);
  useEffect(() => {
    if (was.current && !transcribing) void queryManager.invalidate(client, trainingQueries.abcScores(worker, datasetId, false).queryKey);
    was.current = transcribing;
  }, [transcribing, client, worker, datasetId]);

  const status = query.data;
  const missingModels = status?.missingModels ?? [];
  const start = async () => {
    setStarting(true);
    try { await startAbcScores({ redo }); } finally { setStarting(false); }
  };

  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <div className="flex items-start gap-3">
        <FileMusic size={16} className="text-amber-500 mt-0.5 flex-shrink-0" />
        <div>
          <h2 className="text-sm font-bold text-zinc-900 dark:text-white">{t('trainingStudio.abc.title', 'ABC scores')}</h2>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">{t('trainingStudio.abc.subtitle',
            'Transcribes each track into a lead sheet (melody and chords in ABC notation), saved beside the audio as <track>.abc. Flash and YuE2 train on these scores, and transcribe any that are still missing before a run starts. Instrumentals are skipped: their scores have no sung melody to keep.')}</p>
        </div>
      </div>

      <p className="text-xs text-zinc-500" aria-live="polite">
        {query.error ? <span className="text-red-500">{query.error.message}</span>
          : !status ? <Loader2 size={12} className="animate-spin inline" />
            : t('trainingStudio.abc.status', '{{scored}} of {{total}} tracks have a score · {{missing}} missing', { scored: status.scored, total: status.total, missing: status.missing })}
      </p>
      {missingModels.length > 0 && (
        <p className="text-xs text-amber-600 dark:text-amber-400">{t('trainingStudio.abc.missingModels',
          'Install the lead-sheet transcriber from Models first: {{files}}', { files: missingModels.join(', ') })}</p>
      )}

      <div className="max-w-xs"><SheetTranscriberPicker id="abc-scores-transcriber" accent="amber" disabled={busy} /></div>
      <Toggle accent="amber" checked={redo} disabled={busy} onChange={setRedo}
        label={t('trainingStudio.abc.redo', 'Redo every track')}
        info={t('trainingStudio.abc.redoInfo', 'Off: only tracks without a score are transcribed. On: every track is transcribed again, for example after choosing another transcriber; each score it replaces is kept as a .bak file beside it.')} />

      <button type="button" onClick={() => void start()}
        disabled={busy || starting || !status || missingModels.length > 0 || (!redo && status.missing === 0)}
        className="self-start flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-amber-500 text-black hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
        {starting || transcribing ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} />}
        {redo ? t('trainingStudio.abc.startRedo', 'Transcribe every track') : t('trainingStudio.abc.start', 'Transcribe missing scores')}
      </button>
    </div>
  );
};

export default AbcScoresPanel;
