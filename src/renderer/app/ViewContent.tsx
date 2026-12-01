import { startTransition, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { m } from 'motion/react';
import type { AppSubview, AppViewId, AppViewTarget } from './routes';
import { DelayedFallback } from '../shell/DelayedFallback';
import { ErrorBar } from '../shell/ErrorBar';
import { LazyBoundary } from '../shell/LazyBoundary';
import { ViewActivity } from '../shared/view-activity';
import { getMotionTransition } from '../shared/motion';
import { useEffectiveReducedMotion } from '../shared/motion-preference';
import { isViewResolved, loadView, preloadView, retryView, useViewResolution, viewLoadError, type ViewProps } from './view-registry';
import { CanvasRetentionContext, createCanvasProtection } from './canvas-retention-scope';
import { retainedViewsAfterNavigation, viewHostFor } from './view-retention';

type ViewContentProps = {
  view: AppViewId;
  subview?: AppSubview | null;
  projectId: ViewProps['projectId'];
};

const viewLabels: Record<AppViewTarget, string> = {
  overview: '总览',
  discover: '发现',
  library: '文献库',
  knowledge: '知识库',
  writing: '论文写作',
  runs: '会话与任务'
};

/**
 * Keep the current canvas visible while a cold module loads, then swap immediately.
 * Pending edits and live sessions protect their host from eviction within one project. Hidden panels leave the keyboard/accessibility tree, while
 * ViewActivity lets hidden resources pause without removing draft guards.
 * The shell keys this host by project id so no cached workspace crosses project scope.
 */
export function ViewContent({ view, subview = null, projectId }: ViewContentProps): React.JSX.Element {
  useViewResolution();
  const reducedMotion = useEffectiveReducedMotion();
  const target = subview ?? view;
  const [protection] = useState(createCanvasProtection);
  const protectedHosts = useSyncExternalStore(protection.subscribe, protection.getSnapshot);
  const protectByHost = useMemo(() => ({
    overview: () => protection.protect('overview'),
    library: () => protection.protect('library'),
    writing: () => protection.protect('writing'),
    runs: () => protection.protect('runs')
  } satisfies Record<AppViewId, () => () => void>), [protection]);
  const [visited, setVisited] = useState<readonly AppViewTarget[]>(() => [target]);
  const shownView = visited.at(-1)!;
  const retained = retainedViewsAfterNavigation(visited, shownView, host => !protectedHosts.has(host));

  // Prune only after commit so a draft added during a pending transition is still checked.
  useLayoutEffect(() => {
    if (visited.length !== retained.length) {
      const evicted = new Set(visited.filter(id => !retained.includes(id)));
      setVisited(current => current.filter((id, index) => index === current.length - 1 || !evicted.has(id)));
    }
  }, [retained, visited]);
  const requestedResident = isViewResolved(target);
  const loadError = viewLoadError(target);
  const warming = target !== shownView;

  useEffect(() => {
    if (!requestedResident && loadError === null) {
      preloadView(target);
      return;
    }
    if (warming && requestedResident) {
      startTransition(() => setVisited(current => [...current.filter(id => viewHostFor(id) !== viewHostFor(target)), target]));
    }
  }, [warming, requestedResident, loadError, target]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {loadError === null ? null : <div className="shrink-0 p-2" data-testid="view-load-error">
        <ErrorBar error={{level: 'page', message: `${viewLabels[target]}加载失败：${loadError}`, retry: () => retryView(target)}} />
      </div>}
      <div className="relative flex min-h-0 w-full flex-1 flex-col">
      {!warming || requestedResident || loadError !== null ? null :
        <p role="status" data-testid="view-loading"
          className="absolute right-3 top-2 z-10 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2 py-1.5 text-ink-muted text-[length:var(--font-meta-size)]">
          正在加载{viewLabels[target]}…
        </p>}
      {[...retained].sort((left, right) => viewHostFor(left).localeCompare(viewHostFor(right))).map(id => {
        const View = loadView(id);
        const active = viewHostFor(id) === viewHostFor(shownView);
        return (
          <div key={viewHostFor(id)} className="min-h-0 w-full flex-1 overflow-y-auto" style={{ display: active ? 'block' : 'none' }}
            data-view={active ? view : undefined}
            data-shown-view={active ? shownView : undefined}
            data-project={projectId ?? ''}>
            <CanvasRetentionContext value={protectByHost[viewHostFor(id)]}>
            <ViewActivity active={active}><LazyBoundary fallback={<DelayedFallback />}
              testId="view-content-error" onRetry={() => retryView(id)}>
              {isViewResolved(id) ? <View view={id} projectId={projectId} /> :
                viewLoadError(id) === null ? <DelayedFallback /> : null}
            </LazyBoundary></ViewActivity>
            </CanvasRetentionContext>
          </div>
        );
      })}
      <m.div key={shownView} aria-hidden="true" data-testid="canvas-content-handoff"
        className="pointer-events-none absolute inset-0 bg-surface-base"
        initial={{ opacity: 0.08 }} animate={{ opacity: 0 }} transition={getMotionTransition('content-handoff', reducedMotion)} />
      </div>
    </div>
  );
}
