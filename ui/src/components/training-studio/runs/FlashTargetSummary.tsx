// FlashTargetSummary.tsx — what a target-mode Flash run did: where Plan & score and the DiT stopped, and the
// meter readings that decided it, and whether the score test stopped Music. A fixed-budget run shows nothing.
import { useTranslation } from 'react-i18next';
import type { FlashScoreStopBlock, FlashTargetResult } from '../../../../../server/src/contracts/flashTraining';

export function FlashTargetSummary({ target, running }: { target?: FlashTargetResult; running: boolean }) {
  const { t } = useTranslation();
  if (!target) return null;
  const { plan, dit, musicStop, scoreStopBlocked: blocked } = target;
  const untested: Record<FlashScoreStopBlock, string> = {
    transcriber: t('trainingStudio.flash.scoreStopTranscriber', 'The score test did not run: SheetSage2 is not installed. Get it from Models.'),
    'no-score': t('trainingStudio.flash.scoreStopNoScore', 'The score test did not run: this LM writes no scores.'),
    base: t('trainingStudio.flash.scoreStopBase', 'The score test could not judge this run: the base model loses the same songs.'),
    error: t('trainingStudio.flash.scoreStopError', 'A score test failed, so it could not stop Music. The job log says why.'),
  };
  return <div className="mt-3 rounded-lg border border-zinc-300/70 dark:border-white/10 p-3 text-xs space-y-2" data-testid="flash-target-summary">
    <p className="font-semibold">{t('trainingStudio.flash.targetResult', 'Target mode')}</p>
    {plan && <div>
      <p><strong>{t('trainingStudio.flash.planScore', 'Plan & score')}</strong>{': '}{plan.step === undefined
        ? (running ? t('trainingStudio.flash.targetPlanRunning', 'still measuring likeness at each save.') : t('trainingStudio.flash.targetNoReading', 'no reading recorded.'))
        : plan.step === 0 ? t('trainingStudio.flash.targetPlanBase', 'kept the base plan: no saved step beat it.')
          : t('trainingStudio.flash.targetPlanKept', 'kept step {{step}}.', { step: plan.step })}</p>
      {plan.curve.length > 0 && <p className="text-zinc-500 tabular-nums" title={t('trainingStudio.flash.targetPlanCurveInfo', 'Likeness gain over the base plan, with its standard error, at each save. Invalid means a test song had no usable score, no key or time signature, or a tempo far from the album\'s. That reading does not count, and training goes on.')}>
        {plan.curve.map(p => `${p.step}: ${p.score === null || !p.eligible ? t('trainingStudio.flash.targetInvalid', 'invalid') : `${p.score >= 0 ? '+' : ''}${p.score.toFixed(2)} ± ${(p.se ?? 0).toFixed(2)}`}`).join(' · ')}
      </p>}
    </div>}
    <p><strong>{t('trainingStudio.flash.musicPhase', 'Music')}</strong>{': '}{musicStop !== undefined
      ? t('trainingStudio.flash.targetMusicStop', 'stopped at step {{step}}: two saves in a row no longer followed the score (budget {{budget}}).', { step: musicStop, budget: target.steps })
      : target.musicDone ? t('trainingStudio.flash.targetMusicResult', 'trained to its budget of {{steps}} steps.', { steps: target.steps })
      : running && target.scoreStop && !blocked ? t('trainingStudio.flash.targetMusicTesting', 'training; each save is tested against its written score, up to {{steps}} steps.', { steps: target.steps })
      : running ? t('trainingStudio.flash.targetMusicRunning', 'trains to its budget of {{steps}} steps.', { steps: target.steps })
        : t('trainingStudio.flash.targetMusicStopped', 'stopped before its budget of {{steps}} steps.', { steps: target.steps })}</p>
    {blocked && musicStop === undefined && <p className="text-amber-600 dark:text-amber-400">{untested[blocked]}</p>}
    {dit && <div>
      <p><strong>{t('trainingStudio.assets.dit', 'DiT')}</strong>{': '}{dit.withLm !== undefined && !running
        ? t('trainingStudio.flash.targetDitStoppedWithMusic', 'stopped with Music at step {{step}} (budget {{budget}}).', { step: dit.withLm, budget: dit.budget })
        : dit.stop !== undefined
        ? t('trainingStudio.flash.targetDitStopped', 'stopped at step {{step}}, its loss had levelled off (budget {{budget}}).', { step: dit.stop, budget: dit.budget })
        : target.done ? t('trainingStudio.flash.targetDitBudget', 'ran to its budget of {{budget}} steps: its loss never levelled off.', { budget: dit.budget })
          : running ? t('trainingStudio.flash.targetDitRunning', 'training; its loss is read at each save once it reaches 1,000 steps.')
            : t('trainingStudio.flash.targetDitInterrupted', 'interrupted before its loss levelled off or it reached its budget of {{budget}} steps.', { budget: dit.budget })}</p>
      {dit.curve.length > 0 && <p className="text-zinc-500 tabular-nums" title={t('trainingStudio.flash.targetDitCurveInfo', 'Share of the loss fall made in the last 500 steps. The DiT stops when it is under 15%.')}>
        {dit.curve.map(p => `${p.step}: ${Math.round(100 * p.recent / p.total)}%`).join(' · ')}
      </p>}
    </div>}
  </div>;
}
