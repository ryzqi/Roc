import type { AppViewId, AppViewTarget } from './routes';

export const MAX_RETAINED_CLEAN_HOSTS = 1;

/** Related literature destinations share drafts, selection and one host identity. */
export function viewHostFor(view: AppViewTarget): AppViewId {
  return view === 'discover' || view === 'knowledge' ? 'library' : view;
}

/** Preserve React's mount order while keeping only the newest eligible clean host. */
export function retainedViewsAfterNavigation(
  current: readonly AppViewTarget[],
  target: AppViewTarget,
  canEvictHost: (host: AppViewId) => boolean
): readonly AppViewTarget[] {
  const activeHost = viewHostFor(target);
  const recent = current.filter(view => viewHostFor(view) !== activeHost);
  const keep = new Set<AppViewId>([activeHost]);
  let clean = 0;
  for (let index = recent.length - 1; index >= 0; index--) {
    const host = viewHostFor(recent[index]);
    if (!canEvictHost(host)) keep.add(host);
    else if (host !== 'overview' && clean < MAX_RETAINED_CLEAN_HOSTS) {
      keep.add(host);
      clean++;
    }
  }
  return [...recent.filter(view => keep.has(viewHostFor(view))), target];
}
