import type { TFunction } from 'i18next';
import type { FlashLmAdapterMeta } from '../../../server/src/contracts/flashTraining';
import type { SelectOption } from '@/components/shared/controls/StyledSelect';

export function flashLmAdapterLabel(file: string, meta: Partial<FlashLmAdapterMeta> | undefined, t: TFunction): string {
  const parts = file.split(/[\\/]/);
  if (!meta?.datasetName || meta.step === undefined) {
    return parts.slice(parts.at(-2) === 'music' || parts.at(-2) === 'plan' ? -3 : -2).join('/');
  }
  const date = new Date(meta.runCreatedAt ?? NaN);
  return [
    meta.datasetName,
    Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '',
    t('flashAdapters.step', 'Step {{step}}', { step: meta.step }),
    meta.kept ? t('flashAdapters.kept', 'kept') : '',
  ].filter(Boolean).join(' · ');
}

export function flashLmAdapterOptions(
  slot: 'plan' | 'music',
  paths: readonly string[],
  metadata: Record<string, Partial<FlashLmAdapterMeta>> | undefined,
  t: TFunction,
): SelectOption<string>[] {
  const groups = slot === 'plan'
    ? [
        { kind: 'kept', label: t('flashAdapters.keptPlan', 'Kept Plan adapters') },
        { kind: 'plan', label: t('flashAdapters.otherPlan', 'Other Plan saves') },
      ]
    : [{ kind: 'music', label: t('flashAdapters.music', 'Music saves') }];
  groups.push(
    { kind: 'combined', label: t('flashAdapters.combined', 'Combined adapters') },
    { kind: 'unknown', label: t('flashAdapters.unknown', 'Unclassified adapters') },
  );
  const groupOf = (file: string) => metadata?.[file]?.kept ? 'kept' : metadata?.[file]?.flashKind ?? 'unknown';
  const newestFirst = (a: string, b: string) =>
    (metadata?.[b]?.runCreatedAt ?? 0) - (metadata?.[a]?.runCreatedAt ?? 0)
    || (metadata?.[b]?.step ?? 0) - (metadata?.[a]?.step ?? 0);
  return groups.flatMap(({ kind, label }) => paths.filter(file => groupOf(file) === kind).sort(newestFirst)
    .map(file => ({ value: file, label: flashLmAdapterLabel(file, metadata?.[file], t), hint: file, group: label })));
}
