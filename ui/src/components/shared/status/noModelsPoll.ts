// The engine's ready flag is set right after spawn, before the model scan, so a
// health read can say ready=true and the next one noModels=true. Never stop
// polling on ready: the banner has to catch that later transition.
import { pollWhile } from '@/queries/contract';
import type { HealthResponse } from '../../../../../server/src/contracts/health';

export const NO_MODELS_POLL_MS = 5000;
export const noModelsRefetchInterval = pollWhile<HealthResponse>(() => true, NO_MODELS_POLL_MS);

/** Health reports the same stop reason used by the paused-engine request error. */
export function enginePauseReason(engine?: Pick<HealthResponse['engine'], 'ready' | 'bootStatus'>): string | undefined {
  if (!engine || engine.ready) return undefined;
  return /^Paused for (.+)$/i.exec(engine.bootStatus)?.[1];
}

/** Failure takes priority even if the model scan also reported an empty folder. */
export function engineNotice(engine?: Pick<HealthResponse['engine'], 'failed' | 'noModels'>): 'failed' | 'no-models' | null {
  if (engine?.failed === true) return 'failed';
  if (engine?.noModels === true) return 'no-models';
  return null;
}
