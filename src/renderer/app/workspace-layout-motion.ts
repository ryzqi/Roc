import {flushSync} from 'react-dom';
import {motionDurationSeconds} from '../shared/motion';
import {motionMilliseconds} from '../shared/motion-input';
import {claimViewTransitionScope} from '../shared/view-transition-scope';

type Transition = {ready: Promise<void>; finished: Promise<void>; skipTransition: () => void};
type Region = HTMLElement & {startViewTransition?: (update: () => void) => Transition};
type Owner = {cancel: () => void; commit: () => void; discard: () => void; rect: DOMRect};
const owners = new WeakMap<HTMLElement, Owner>();
let applying = false;

/** Navigation accepts the pending pane action before leaving its capture scope. */
export function settleWorkspaceLayout(commit = true): void {
  const region = document.querySelector<HTMLElement>('[data-testid="canvas-column"]');
  const owner = region && owners.get(region);
  if (!owner) return;
  if (commit) owner.commit();
  else owner.discard();
  owner.cancel();
}

/** Capture only the resized canvas; chrome, panes and real input targets remain live. */
export function changeWorkspaceLayout(change: () => void): void {
  if (applying) { change(); return; }
  const region = document.querySelector<Region>('[data-testid="canvas-column"]');
  if (!region || !region.startViewTransition || !region.getClientRects().length) { change(); return; }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    region.closest('[data-motion-reduced="true"], [data-reduce-motion="true"], [data-reduced-motion="true"]') !== null;
  const previous = owners.get(region);
  previous?.commit();
  // ROC-005: Pair the canvas's current viewport endpoint with the upcoming layout commit; observer sizes cannot locate the interrupted capture.
  const before = region.getBoundingClientRect();
  const style = previous ? getComputedStyle(region, '::view-transition-new(root)') : null;
  const matrix = style ? new DOMMatrixReadOnly(style.transform) : null;
  const x = matrix ? previous!.rect.left + matrix.m41 : before.left;
  const y = matrix ? previous!.rect.top + matrix.m42 : before.top;
  const visualWidth = matrix ? previous!.rect.width * matrix.m11 : before.width;
  const visualHeight = matrix ? previous!.rect.height * matrix.m22 : before.height;
  previous?.cancel();
  const releaseScope = claimViewTransitionScope(region, () => {cancel(); commit();});
  let applied = false, transition: Transition | undefined, cleaned = false;
  const width = window.innerWidth, height = window.innerHeight;
  const clean = (): void => {
    if (cleaned) return;
    cleaned = true;
    releaseScope();
    observer.disconnect();
    preferenceObserver.disconnect();
    window.removeEventListener('resize', cancel);
    document.removeEventListener('scroll', cancel, true);
    preference.removeEventListener('change', cancel);
    if (owners.get(region) !== owner) return;
    owners.delete(region);
    region.removeAttribute('data-workspace-reflow');
    for (const property of ['--workspace-reflow-x', '--workspace-reflow-y', '--workspace-reflow-sx', '--workspace-reflow-sy', '--workspace-reflow-duration']) region.style.removeProperty(property);
  };
  const cancel = (): void => { transition?.skipTransition(); clean(); };
  const commit = (): void => {
    if (applied) return;
    applied = true;
    if (!region.isConnected) return;
    applying = true;
    try { flushSync(change); } finally { applying = false; }
  };
  const owner: Owner = {cancel, commit, discard: () => { applied = true; }, rect: before};
  const observer = new ResizeObserver(() => {
    if (!applied) return;
    // ROC-005: Compare the transformed viewport border box against the committed capture; observer box sizes omit transforms and use layout coordinates.
    const bounds = region.getBoundingClientRect();
    if (bounds.width !== owner.rect.width || bounds.height !== owner.rect.height) cancel();
  });
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const preferenceObserver = new MutationObserver(cancel);
  for (const root of [document.documentElement, document.body, document.getElementById('root')]) {
    if (root) preferenceObserver.observe(root, {attributes: true,
      attributeFilter: ['data-motion-reduced', 'data-reduce-motion', 'data-reduced-motion']});
  }
  owners.set(region, owner);
  region.dataset.workspaceReflow = reduced ? 'reduced' : 'normal';
  region.style.setProperty('--workspace-reflow-duration', `${reduced ? motionDurationSeconds.reduced * 1000 : motionMilliseconds(motionDurationSeconds.drawer)}ms`);
  window.addEventListener('resize', cancel, {passive: true});
  document.addEventListener('scroll', cancel, {capture: true, passive: true});
  preference.addEventListener('change', cancel);
  try {
    transition = region.startViewTransition(() => {
      // Superseding a capture still commits its logical action immediately.
      commit();
      // ROC-005: Read the destination immediately after the layout commit to derive its FLIP offset and scale before the native capture continues.
      owner.rect = region.getBoundingClientRect();
      if (cleaned || width !== window.innerWidth || height !== window.innerHeight) { cancel(); return; }
      region.style.setProperty('--workspace-reflow-x', `${x - owner.rect.left}px`);
      region.style.setProperty('--workspace-reflow-y', `${y - owner.rect.top}px`);
      region.style.setProperty('--workspace-reflow-sx', String(visualWidth / owner.rect.width));
      region.style.setProperty('--workspace-reflow-sy', String(visualHeight / owner.rect.height));
      if (before.left === owner.rect.left && before.top === owner.rect.top && before.width === owner.rect.width && before.height === owner.rect.height) cancel();
      else observer.observe(region);
    });
    void transition.ready.catch(() => {});
    void transition.finished.then(clean, clean);
  } catch {
    cancel();
    commit();
  }
}
