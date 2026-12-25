// Load drafts and manage the named snapshot in the current editor.
// The list refreshes on mount and whenever the control is pressed; choosing a
// draft asks before replacing unsaved edits and never starts a job.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { StudioDraftBody } from '../../../../../server/src/contracts/studioDrafts';
import type { StudioDraftDocument } from '@/services/studioDraftsApi';
import { studioDraftName, type StudioDraftControl } from '@/services/studioDraftMirror';
import { StyledSelect } from '@/components/shared/controls/StyledSelect';
import { formatDateTime } from '@/utils/format/dateUtils';

const labelOf = (doc: StudioDraftDocument, textKey: string) => {
  const draftName = studioDraftName(doc.body);
  if (draftName) return draftName;
  const text = doc.body.fields[textKey];
  const name = typeof text === 'string' && text.trim() ? text.trim().slice(0, 40) : doc.id.slice(0, 8);
  return `${formatDateTime(doc.updatedAt)} · ${name}`;
};

export const StudioDraftPicker: React.FC<{
  control: StudioDraftControl;
  /** The field that names a draft in the list (a title, caption or source name). */
  textKey: string;
  apply: (body: StudioDraftBody) => void;
  /** A reason this studio cannot take a draft, shown instead of loading it. */
  refuse?: (body: StudioDraftBody) => string;
  namedSave?: boolean;
  /** The surrounding fold or toolbar provides padding. */
  inline?: boolean;
}> = ({ control, textKey, apply, refuse, namedSave, inline }) => {
  const { t } = useTranslation();
  const [drafts, setDrafts] = useState<StudioDraftDocument[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const { list } = control;
  const refresh = () => { void list().then(setDrafts).catch(() => setDrafts([])); };
  const run = async (action: () => Promise<boolean>, clearName = false) => {
    setBusy(true);
    try {
      if (await action()) {
        if (clearName) setName('');
        refresh();
      }
    } finally {
      setBusy(false);
    }
  };
  useEffect(refresh, [list]);
  const draftNameLabel = t('studioDrafts.name', 'Draft name');
  const button = 'shrink-0 rounded-lg border border-zinc-300 dark:border-white/10 px-2 py-1.5 text-xs text-zinc-700 dark:text-zinc-200 disabled:opacity-50';
  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[11px]${inline ? '' : ' px-4 py-1'}`}>
      <div className="max-w-[18rem]" onPointerDownCapture={refresh} onFocus={refresh}>
        <StyledSelect<string> value="" size="sm" disabled={busy}
          options={drafts.map(doc => ({ value: doc.id, label: labelOf(doc, textKey) }))}
          onChange={id => { void run(() => control.load(id, apply, refuse)); }}
          placeholder={`${t('studioDrafts.load', 'Load saved draft')}…`}
          emptyLabel={t('studioDrafts.none', 'No saved drafts')}
          aria-label={t('studioDrafts.load', 'Load saved draft')} />
      </div>
      {(namedSave || control.named) && <button type="button" className={button}
        disabled={busy || !control.named?.dirty} onClick={() => void run(control.save)}>
        {t('common.save', 'Save')}
      </button>}
      {namedSave && <div className="flex min-w-0 items-center gap-2">
        <input value={name} onChange={event => setName(event.target.value)} disabled={busy}
          aria-label={draftNameLabel} placeholder={draftNameLabel}
          className="w-32 min-w-0 rounded-lg border border-zinc-300 dark:border-white/10 bg-transparent px-2 py-1.5 text-xs" />
        <button type="button" className={button} disabled={busy || !name.trim()}
          onClick={() => void run(() => control.saveAs(name), true)}>
          {t('studioDrafts.saveAs', 'Save as')}
        </button>
      </div>}
      {control.named && <span role="status" className="flex min-w-0 items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
        <span className="truncate font-medium" title={control.named.name}>{control.named.name}</span>
        <span className={control.named.dirty ? 'shrink-0 text-amber-600 dark:text-amber-400' : 'shrink-0'}>
          {control.named.dirty ? t('studioDrafts.unsaved', 'Unsaved changes') : t('studioDrafts.saved', 'Saved')}
        </span>
      </span>}
      {control.error && <span role="status" className="basis-full text-amber-600 dark:text-amber-400">{control.error}</span>}
    </div>
  );
};
