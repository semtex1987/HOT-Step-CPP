import React, { useRef } from 'react';
import ReactDOM from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { useYue2LeadSheet } from '@/components/cover-studio/build/useYue2LeadSheet';
import { useBackdropDismiss } from '@/components/shared/overlays/useBackdropDismiss';
import { useFocusTrap } from '@/hooks/useFocusTrap';

/** A song's ABC score as notation, with playback. */
export function SongLeadSheet({ abc }: { abc: string }) {
  const { t } = useTranslation();
  const { notation, audio, previewValid } = useYue2LeadSheet({ abc, maxHeight: '50vh' });
  return (
    <>
      {!previewValid && <p className="text-xs text-amber-700 dark:text-amber-300">
        {t('details.yue2LeadSheetUnavailable', 'This ABC score could not be displayed.')}
      </p>}
      {notation}
      {audio}
    </>
  );
}

export const SongScoreModal: React.FC<{ title: string; abc: string; onClose: () => void }> = ({ title, abc, onClose }) => {
  const { t } = useTranslation();
  const backdropDismiss = useBackdropDismiss(onClose);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true, { onEscape: onClose, consumeEscape: true });
  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60" {...backdropDismiss}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-[56rem] max-w-[95vw] max-h-[90vh] overflow-auto rounded-xl bg-white dark:bg-suno-panel border border-zinc-200 dark:border-zinc-800 p-4 shadow-xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 mb-3">
          <h2 className="text-sm font-semibold truncate">{title}</h2>
          <button type="button" onClick={onClose} aria-label={t('common.close', 'Close')}
            className="ml-auto p-1 rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/10">
            <X size={16} />
          </button>
        </div>
        <SongLeadSheet abc={abc} />
      </div>
    </div>,
    document.body,
  );
};
