import {useCallback, useRef} from 'react';
import {useSharedNavigation, type NavigationElements} from '../shared/use-shared-navigation';
import {prepareView} from './view-registry';
import type {AppRoute} from './routes';

const shown = (element: HTMLElement | null | undefined): element is HTMLElement =>
  !!element?.isConnected && element.getClientRects().length > 0;

/** Route-owned title continuity. The retained portal keeps the actual clicked
 * instance (recent entry or main row), its filter and scroll position. */
export function useProjectHandoff() {
  const {run, cancel} = useSharedNavigation({scopeKey: 'project-navigation', active: true});
  const origins = useRef(new Map<string, HTMLElement>());
  const elements = useCallback((route: AppRoute): NavigationElements => {
    if (route.projectId === null) return {};
    const heading = document.querySelector<HTMLElement>('[data-testid="overview-header"] h1');
    const chrome = document.querySelector<HTMLElement>('[data-testid="titlebar-project-name"]');
    return {title: shown(heading) ? heading : chrome,
      body: shown(heading) ? document.querySelector<HTMLElement>('[data-testid="overview"]') : null};
  }, []);
  const row = useCallback((id: string): NavigationElements => {
    const remembered = origins.current.get(id);
    const element = shown(remembered) ? remembered : Array.from(document.querySelectorAll<HTMLElement>(
      `[data-project-origin="${CSS.escape(id)}"]`)).find(shown);
    return {anchor: element, title: element?.querySelector<HTMLElement>('[data-project-title]'),
      body: element?.closest<HTMLElement>('[data-testid="portal-column"]'),
      details: element ? [...element.querySelectorAll<HTMLElement>('.project-row-meta, .project-row-goal, .project-row-updated')] : []};
  }, []);
  const navigate = useCallback((previous: AppRoute, next: AppRoute, commit: () => void, valid: () => boolean): void => {
    if (!valid()) return;
    if (previous.projectId === next.projectId) {cancel(); commit(); return;}
    const id = next.projectId ?? previous.projectId!;
    if (previous.projectId === null) {
      const clicked = document.activeElement?.closest<HTMLElement>('[data-project-origin]');
      const source = clicked?.dataset.projectOrigin === id ? clicked : row(id).anchor;
      if (source) origins.current.set(id, source);
    }
    const from = (): NavigationElements => previous.projectId === null ? row(id) : elements(previous);
    const to = (): NavigationElements => next.projectId === null ? row(id) : elements(next);
    if (!shown(from().title)) {cancel(); commit(); return;}
    const start = (): void => {
      if (!valid()) return;
      run(commit, {from, to, identity: id, canCommit: valid, focus: () => {
        const destination = to();
        const target = next.projectId === null
          ? destination.anchor?.matches('button') ? destination.anchor : destination.anchor?.querySelector<HTMLElement>('[data-project-body]')
          : destination.title;
        if (target) {if (!target.matches('button')) target.tabIndex = -1; target.focus({preventScroll: true});}
      }});
    };
    if (next.projectId === null) start();
    else void prepareView(next.subview ?? next.view).then(start, () => {if (valid()) commit();});
  }, [cancel, elements, row, run]);
  return {navigate, cancel};
}
