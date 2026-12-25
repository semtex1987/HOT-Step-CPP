// SheetTranscriberPicker.tsx — the lead-sheet transcriber choice: SheetSage2 or
// SheetSage2-Refined, and Refined's modal keys. One server-stored preference
// (sheetTranscriber.ts), shown in the YuE2 Models dropdown and on the Flash
// Lead sheets card.

import React from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ParamLabel } from '@/components/shared/controls/ParamLabel';
import { StyledSelect } from '@/components/shared/controls/StyledSelect';
import { Toggle, type ToggleAccent } from '@/components/shared/controls/Toggle';
import { snapshotOptions } from '@/queries/cover-lyrics/reads';
import type { Yue2CoverReadiness } from '@/services/yue2CoverApi';
import { useSheetTranscriber, type SheetTranscriber } from './sheetTranscriber';

export const SheetTranscriberPicker: React.FC<{ id: string; accent?: ToggleAccent; disabled?: boolean }> = ({ id, accent, disabled }) => {
  const { t } = useTranslation();
  const { choice, set: setSheetTranscriberChoice } = useSheetTranscriber();
  const { data: readiness } = useQuery(snapshotOptions<Yue2CoverReadiness>('cover', '/yue2-cover/readiness'));
  const refinedInstalled = readiness?.refined === true;
  const refined = choice.transcriber === 'sheetsage2-refined';
  return (
    <div>
      <label htmlFor={id}>
        <ParamLabel
          label={t('globalBar.yue2SheetTranscriber', 'Lead-sheet transcriber')}
          info={t('globalBar.yue2SheetTranscriberInfo', 'Writes the ABC lead sheets that YuE2 covers follow, that the AR sheet stage trains on and that labelling saves beside each track. SheetSage2-Refined (anime-song) reads odd meters, slash chords and tension chords that SheetSage2 writes as 4/4 and plain triads. It needs SheetSage2 installed too: it reuses its encoder.')}
          className="text-xs font-medium text-zinc-500 uppercase tracking-wider"
          rootClassName="block mb-1.5" />
      </label>
      <StyledSelect<SheetTranscriber>
        id={id}
        accent={accent}
        disabled={disabled}
        value={choice.transcriber}
        onChange={(v) => setSheetTranscriberChoice({ transcriber: v })}
        options={[
          { value: 'sheetsage2', label: 'SheetSage2' },
          { value: 'sheetsage2-refined', label: `SheetSage2-Refined${refinedInstalled ? '' : ' (not installed)'}`,
            disabled: !refinedInstalled && !refined },
        ]}
        className="w-full"
      />
      {refined && (
        <Toggle
          className="mt-2"
          accent={accent}
          disabled={disabled}
          checked={choice.keyMode}
          onChange={(v) => setSheetTranscriberChoice({ keyMode: v })}
          label={t('globalBar.yue2SheetKeyMode', 'Keys with modes (dorian, mixolydian, ...)')}
        />
      )}
      {refined && !refinedInstalled && (
        <p className="text-[10px] text-amber-500 mt-1.5">
          {t('globalBar.yue2SheetRefinedMissing', 'Not installed: get yue2-sheetsage2-refined-f16 in Model Manager.')}
        </p>
      )}
    </div>
  );
};
