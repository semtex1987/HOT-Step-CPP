export const DEFAULT_GENERATION_TIMEOUT_MINUTES = 45;

/** Older requests omit the timeout. Use the caller's existing default in that case. */
export function generationTimeoutMinutes(value: unknown, fallback = DEFAULT_GENERATION_TIMEOUT_MINUTES): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(5, Math.min(360, value))
    : fallback;
}
