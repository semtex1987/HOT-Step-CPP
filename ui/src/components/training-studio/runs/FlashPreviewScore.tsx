import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { FlashLadderPreview } from '../../../../../server/src/contracts/flashTraining';
import { useBackdropDismiss } from '@/components/shared/overlays/useBackdropDismiss';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { runQueries } from '@/queries/training-runs/queries';
import { pausePreviewPlayers, PreviewPlayer } from './PreviewPlayer';
import { AbcScoreView } from './SampleScore';

interface ScoreProps {
  datasetId: string;
  run: string;
  preview: FlashLadderPreview;
  blind: boolean;
}

export function FlashPreviewScoreButton(props: ScoreProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { hasScore } = props.preview;
  return <>
    <span className="inline-flex items-center gap-1.5 ml-1">
      <button type="button" disabled={!hasScore} aria-haspopup="dialog"
        onClick={() => { pausePreviewPlayers(); setOpen(true); }}
        className="px-2 py-0.5 rounded border border-zinc-300/70 dark:border-white/10 enabled:hover:bg-zinc-500/10 disabled:opacity-40">
        {t('trainingStudio.flash.previewScore', 'Score')}
      </button>
      {!hasScore && <span className="text-zinc-500">
        {t('trainingStudio.flash.previewScoreMissing', 'No score saved')}
      </span>}
    </span>
    {open && <FlashPreviewScoreModal {...props} onClose={() => setOpen(false)} />}
  </>;
}

function FlashPreviewScoreModal({ datasetId, run, preview, blind, onClose }: ScoreProps & { onClose: () => void }) {
  const { t } = useTranslation();
  const score = useQuery(runQueries.flashPreviewScore(datasetId, run, preview.id));
  const dialogRef = useRef<HTMLDivElement>(null);
  const playbackRef = useRef<{ pausePlayback(): void }>(null);
  const backdropDismiss = useBackdropDismiss(onClose);
  const title = t('trainingStudio.flash.previewScoreTitle', 'Preview score');
  const takeLabel = t('trainingStudio.flash.previewScoreRender', 'Rendered take');
  useFocusTrap(dialogRef, true, { onEscape: onClose, consumeEscape: true });

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 p-3" {...backdropDismiss}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
        className="flex flex-col gap-3 w-[56rem] max-h-[90vh] overflow-auto rounded-xl bg-white dark:bg-suno-panel border border-zinc-200 dark:border-zinc-800 p-4 shadow-xl"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label={t('common.close', 'Close')}
            className="p-1 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/10">
            <X size={16} />
          </button>
        </div>
        {preview.audioUrl
          ? <div role="group" aria-label={takeLabel} onPlay={() => playbackRef.current?.pausePlayback()}>
            <PreviewPlayer src={preview.audioUrl} label={takeLabel} />
          </div>
          : <p className="text-xs text-zinc-500">{t('trainingStudio.refine.audioPruned', 'audio removed by cleanup')}</p>}
        {score.isPending ? (
          <p role="status" className="text-xs text-zinc-500">{t('trainingStudio.flash.previewScoreLoading', 'Loading score…')}</p>
        ) : score.isError ? (
          <p role="alert" className="text-xs text-rose-500">{t('trainingStudio.flash.previewScoreError', 'Could not load the saved score.')}</p>
        ) : (
          <AbcScoreView abc={score.data.abc} playbackRef={playbackRef} onPlay={pausePreviewPlayers} blind={blind} />
        )}
      </div>
    </div>,
    document.body,
  );
}
