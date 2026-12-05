import type { SearchBudget } from '../../../../shared/search';

/** Local budget boundaries use UTC; they do not claim to be an upstream balance reset. */
export function quotaPeriod(period: SearchBudget['period'], now: number): {start: string; end: string | null} {
  const date = new Date(now);
  if (!Number.isFinite(date.valueOf())) throw new Error('Invalid quota clock.');
  if (period === 'lifetime') return {start: new Date(0).toISOString(), end: null};
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const start = period === 'utc_day' ? Date.UTC(year, month, day) : Date.UTC(year, month, 1);
  const end = period === 'utc_day' ? Date.UTC(year, month, day + 1) : Date.UTC(year, month + 1, 1);
  return {start: new Date(start).toISOString(), end: new Date(end).toISOString()};
}
