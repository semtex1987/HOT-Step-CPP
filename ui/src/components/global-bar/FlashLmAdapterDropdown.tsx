import { useQuery } from '@tanstack/react-query';
import { ChevronDown, FolderOpen, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backendModelsOptions } from '@/queries/global-models/options';
import { useBackendStore, type BackendModelCatalogue } from '@/stores/backendStore';
import { flashLmAdapterLabel, flashLmAdapterOptions } from '@/utils/flashLmAdapters';
import { setBackendParamsFor, useGlobalParamsStore } from '@/stores/globalParamsStore';
import { ParamLabel } from '@/components/shared/controls/ParamLabel';
import { StyledSelect } from '@/components/shared/controls/StyledSelect';
import { Slider } from '@/components/shared/controls/Slider';
import { QueryError } from '@/components/shared/feedback/QueryError';
import { FileBrowserModal } from '@/components/shared/overlays/FileBrowserModal';
import { flashLmMismatch } from '../../../../server/src/contracts/flashTraining';
import { backendInputClasses, useBackendExtensions } from './BackendExtensionControls';

const name = (value: string) => {
  const parts = value.split(/[\\/]/);
  return parts.slice(parts.at(-2) === 'music' || parts.at(-2) === 'plan' ? -3 : -2).join('/');
};
const folderButton = 'px-2 rounded-xl border border-zinc-300 dark:border-white/10 text-zinc-500 '
  + 'hover:text-zinc-700 dark:hover:text-zinc-300 disabled:opacity-40';

interface AdapterSlotProps {
  slot: 'flashLmAdapter' | 'flashDitAdapter' | 'flashPlanAdapter';
  onPick?: (value: string) => void;
  paths: string[];
  metadata?: BackendModelCatalogue['lmAdapterMeta'];
  savedFolder: string;
  disabled: boolean;
  mismatch?: string;
}

function FlashAdapterSlot({ slot, paths, metadata, savedFolder, disabled, mismatch, onPick }: AdapterSlotProps) {
  const { t } = useTranslation();
  const selectModels = useBackendStore(s => s.selectModels);
  const params = useGlobalParamsStore(s => s.backendParams);
  const set = useGlobalParamsStore(s => s.setBackendParam);
  const extensions = useBackendExtensions('adapter');
  const [folder, setFolder] = useState(savedFolder);
  const [browsing, setBrowsing] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanFailed, setScanFailed] = useState(false);
  useEffect(() => { setFolder(savedFolder); }, [savedFolder]);

  const lm = slot === 'flashLmAdapter';
  const plan = slot === 'flashPlanAdapter';
  const hasPlan = !!params?.flashPlanAdapter;
  const title = lm ? t('globalBar.flashAdapter', 'Flash LM adapter')
    : plan ? t('globalBar.flashPlanAdapter', 'Plan adapter') : t('globalBar.flashDitAdapter', 'Flash DiT adapter');
  const selected = String(params?.[slot] ?? '');
  const installed = paths.includes(selected);
  const missing = !!selected && !disabled && !installed;
  const lmSlot = lm || plan;
  const choices = lmSlot ? flashLmAdapterOptions(plan ? 'plan' : 'music', paths, metadata, t)
    : paths.map(value => ({ value, label: name(value) }));
  const selectedLabel = lmSlot ? flashLmAdapterLabel(selected, metadata?.[selected], t) : name(selected);
  const folderKey = slot + 'Folder';
  const locked = scanning || disabled;
  const browseLabel = t('adapter.browseFolder', 'Browse for folder');
  const scanLabel = t('adapter.scanFolder', 'Scan folder');
  const folderLabel = t('globalBar.flashAdapterFolder', 'Adapter folder');

  const scan = async (dir: string) => {
    setFolder(dir);
    setScanning(true);
    setScanFailed(false);
    try {
      setScanFailed(!await selectModels({ [folderKey]: dir.trim() }, 'flash'));
    } finally {
      setScanning(false);
    }
  };

  const dial = (suffix: string, label: string, info: string) => {
    const key = slot + suffix;
    const schema = extensions.find(p => p.key === key);
    if (!schema) return null;
    const { min = 0, max = 2, step = 0.05 } = schema;
    const stored = params?.[key];
    const value = typeof stored === 'number' && Number.isFinite(stored)
      ? Math.max(min, Math.min(max, stored)) : 1;
    return <Slider key={key} label={label} info={info} value={value} defaultValue={1}
      onChange={v => set(key, Math.max(min, Math.min(max, v)))} min={min} max={max} step={step}
      showInput disabled={locked} />;
  };

  const groupInfo = t('globalBar.flashAdapterGroupInfo', 'Multiplies the adapter strength on this group of layers.');
  const depthInfo = t('globalBar.flashAdapterDepthInfo', 'Multiplies the adapter strength in this third of the model layers.');
  return <section className="space-y-3">
    <div className="space-y-1.5">
      <ParamLabel label={title} info={lm
        ? t('globalBar.flashAdapterInfo', 'Choose a Flash LM adapter for this generation. None uses the base model.')
        : plan ? t('globalBar.flashPlanAdapterInfo', 'Writes the plan and ABC score. Picking an LM checkpoint from a two-phase run fills this slot automatically.')
        : t('globalBar.flashDitAdapterInfo', 'Choose a Flash DiT adapter for this generation. None uses the base model.')} />
      <StyledSelect accent="emerald" className="w-full" value={selected} disabled={locked} aria-label={title}
        title={lmSlot && selected ? selected : undefined}
        selectedOption={selected ? {
          value: selected,
          label: missing ? selectedLabel + ' ' + t('globalBar.flashAdapterFileMissing', '(file not found)') : selectedLabel,
        } : undefined}
        options={[
          { value: '', label: t('globalBar.flashAdapterNone', 'None, base model') },
          ...choices,
        ]}
        onChange={onPick ?? (value => set(slot, value))} />
      {mismatch && <p role="status" className="text-xs text-amber-600 dark:text-amber-400">{mismatch}</p>}
      {missing && <p className="text-xs text-amber-500">
        {t('globalBar.flashAdapterMissing', 'This adapter is no longer in the list. Check the folder, pick another adapter, or select None.')}
      </p>}
    </div>
    <div className="space-y-1.5">
      <ParamLabel label={folderLabel}
        info={t('globalBar.flashAdapterFolderInfo', 'Add adapter files from a folder on the server. Clear the path and scan to use the standard adapter folder only.')} />
      <div className="flex gap-1.5">
        <input aria-label={title + ' ' + folderLabel} className={backendInputClasses + ' min-w-0'} value={folder} disabled={locked}
          placeholder={t('globalBar.flashAdapterFolderPlaceholder', 'Optional folder')}
          onChange={e => setFolder(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void scan(folder); } }} />
        <button type="button" className={folderButton} disabled={locked} title={scanLabel} aria-label={scanLabel}
          onClick={() => void scan(folder)}>
          <Search size={14} />
        </button>
        <button type="button" className={folderButton} disabled={locked} title={browseLabel} aria-label={browseLabel}
          onClick={() => setBrowsing(true)}>
          <FolderOpen size={14} />
        </button>
      </div>
      {scanFailed && <p role="alert" className="text-xs text-amber-500">
        {t('globalBar.flashAdapterFolderFailed', 'Could not scan that folder. Enter the full path to an existing folder on the server.')}
      </p>}
      {!disabled && !paths.length && <p className="text-xs text-zinc-500">
        {t('globalBar.flashAdapterEmpty', 'No adapters found. Choose a folder with Flash adapter files.')}
      </p>}
    </div>
    <FileBrowserModal open={browsing} onClose={() => setBrowsing(false)}
      onSelect={dir => { setBrowsing(false); void scan(dir); }}
      mode="folder" startPath={folder || undefined} title={t('adapter.selectAdapterFolder', 'Select adapter folder')} />
    {installed && <>
      {dial('Scale', t('globalBar.flashAdapterStrength', 'Strength'),
        t('globalBar.flashAdapterStrengthInfo', 'Overall strength of this adapter. Zero uses the base model.'))}
      {lm && !hasPlan && dial('PlanScale', t('globalBar.flashAdapterPlanScale', 'Plan scale'),
        t('globalBar.flashAdapterPlanScaleInfo', 'Multiplies LM adapter strength for the plan and ABC score only. Zero uses the base LM for both. One follows the LM strength dial.'))}
      {!plan && <>
      {dial('ScaleAttn', t('globalBar.flashAdapterAttn', 'Attention'), groupInfo)}
      {dial('ScaleDelta', t('globalBar.flashAdapterDelta', 'Delta-net'), groupInfo)}
      {dial('ScaleMlp', t('globalBar.flashAdapterMlp', 'MLP'), groupInfo)}
      <details className="group/flash-depth">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-zinc-500">
          <ChevronDown size={12} className="-rotate-90 group-open/flash-depth:rotate-0" />
          {t('globalBar.flashAdapterDepth', 'Depth thirds')}
        </summary>
        <div className="mt-2 space-y-3 border-l-2 border-emerald-500/30 pl-3">
          {dial('ScaleEarly', t('globalBar.flashAdapterEarly', 'Early third'), depthInfo)}
          {dial('ScaleMid', t('globalBar.flashAdapterMid', 'Middle third'), depthInfo)}
          {dial('ScaleLate', t('globalBar.flashAdapterLate', 'Late third'), depthInfo)}
        </div>
      </details>
      </>}
    </>}
  </section>;
}

function useFlashAdapterPicker() {
  const { t } = useTranslation();
  const query = useQuery(backendModelsOptions('flash'));
  const selected = useGlobalParamsStore(s => String(s.backendParams?.flashLmAdapter ?? ''));
  const trainedLm = query.data?.lmAdapterMeta?.[selected]?.trainedLm;
  const lm = String(query.data?.defaults?.lm ?? '');
  const mismatch = flashLmMismatch(trainedLm, lm)
    ? t('globalBar.flashAdapterLmMismatch', 'This adapter was trained on {{trainedLm}}. Generation is set to {{lm}}.', { trainedLm, lm })
    : undefined;
  return { query, selected, mismatch };
}

export function FlashLmAdapterDropdown() {
  const { query: { data, error, isPending, refetch }, mismatch } = useFlashAdapterPicker();
  const disabled = isPending || !!error;
  // YuE2 renders the music, so Flash's DiT and its adapter never run.
  const yue2Renders = useGlobalParamsStore(s => s.backendParams?.flashRenderer === 'yue2');
  return <div className="space-y-4 divide-y divide-zinc-200 dark:divide-white/10 [&>section+section]:pt-4">
    {error && <QueryError error={error} onRetry={() => void refetch()} compact />}
    <FlashAdapterSlot slot="flashLmAdapter" paths={data?.lmAdapters ?? []} metadata={data?.lmAdapterMeta} mismatch={mismatch}
      savedFolder={String(data?.defaults?.flashLmAdapterFolder ?? '')} disabled={disabled}
      onPick={value => {
        const planAdapter = data?.lmAdapterMeta?.[value]?.planAdapter;
        // The plan adapter belongs to the run, so an LM without one clears the slot.
        setBackendParamsFor('flash', { flashLmAdapter: value, flashPlanAdapter: planAdapter ?? '' });
      }} />
    <FlashAdapterSlot slot="flashPlanAdapter" paths={data?.planAdapters ?? []} metadata={data?.lmAdapterMeta}
      savedFolder={String(data?.defaults?.flashPlanAdapterFolder ?? '')} disabled={disabled} />
    {!yue2Renders && <FlashAdapterSlot slot="flashDitAdapter" paths={data?.adapters ?? []}
      savedFolder={String(data?.defaults?.flashDitAdapterFolder ?? '')} disabled={disabled} />}
  </div>;
}

export function FlashLmAdapterBadge() {
  const { t } = useTranslation();
  const { query: { data }, selected, mismatch } = useFlashAdapterPicker();
  return <span className="flex min-w-0 items-center gap-1 text-[10px] text-zinc-500 font-mono" title={mismatch ?? (selected || undefined)}>
    {mismatch && <TriangleAlert size={12} className="shrink-0 text-amber-500" aria-label={mismatch} />}
    <span className="truncate">{selected ? flashLmAdapterLabel(selected, data?.lmAdapterMeta?.[selected], t) : 'None'}</span>
  </span>;
}
