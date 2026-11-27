import { Component, Suspense, createContext, useCallback, useContext, type ComponentType, type ReactNode } from 'react';
import { errorMessage } from '../app/loaded-state';
import { ErrorBar } from './ErrorBar';

const initialAttempt = {};
const LazyAttempt = createContext<object>(initialAttempt);

export type LazyPreloadable = { preload: (attempt: object) => Promise<void> };
type LazyModule<Props extends object> = {
  default: ComponentType<Props>;
  /** Modules mounted automatically by this view, including data-dependent children. */
  preload?: (attempt: object) => Promise<void>;
};

/** A stable, per-retry Suspense resource also supports preparing without mounting. */
export function retryableLazy<Props extends object>(
  load: () => Promise<LazyModule<Props>>
): ComponentType<Props> & LazyPreloadable {
  type Attempt = { promise: Promise<LazyModule<Props>>; module?: LazyModule<Props>; failed: boolean; error?: unknown };
  const attempts = new WeakMap<object, Attempt>();
  const getAttempt = (key: object): Attempt => {
    let attempt = attempts.get(key);
    if (attempt !== undefined) return attempt;
    const entry: Attempt = { promise: Promise.resolve().then(load), failed: false };
    entry.promise = entry.promise.then(module => { entry.module = module; return module; }, error => {
      entry.failed = true; entry.error = error; throw error;
    });
    attempts.set(key, entry);
    return entry;
  };
  function RetryableContent(props: Props): React.JSX.Element {
    const attempt = getAttempt(useContext(LazyAttempt));
    if (attempt.failed) throw attempt.error;
    if (attempt.module === undefined) throw attempt.promise;
    const Content = attempt.module.default;
    return <Content {...props} />;
  }
  return Object.assign(RetryableContent, { preload: async (attempt: object): Promise<void> => {
    const module = await getAttempt(attempt).promise;
    await module.preload?.(attempt);
  }});
}

/** Match the attempt inherited by a newly mounted local LazyBoundary. */
export function useLazyPreload(): (contents: readonly LazyPreloadable[]) => Promise<void> {
  const attempt = useContext(LazyAttempt);
  return useCallback(async contents => { await Promise.all(contents.map(content => content.preload(attempt))); }, [attempt]);
}

export type LazyBoundaryProps = {
  children: ReactNode;
  fallback: ReactNode;
  label?: string;
  testId?: string;
  active?: boolean;
  resetKey?: string | number;
  onRetry?: () => void;
  onDismiss?: () => void;
  renderError?: (content: ReactNode) => ReactNode;
};

type BoundaryProps = LazyBoundaryProps & { parentAttempt: object };
type BoundaryState = { error: string | null; attempt: object | null; resetKey: string | number | undefined };

class ContentBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null, attempt: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error: errorMessage(error) };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: BoundaryState): Partial<BoundaryState> | null {
    return props.resetKey === state.resetKey ? null : { error: null, attempt: null, resetKey: props.resetKey };
  }

  private retry = (): void => {
    this.props.onRetry?.();
    this.setState({ error: null, attempt: {} });
  };

  override render(): ReactNode {
    const { children, fallback, label = '内容加载失败', testId = 'content-load-error',
      active = true, onDismiss, renderError } = this.props;
    if (this.state.error !== null) {
      if (!active) return null;
      const content = <div className="min-w-0 p-2" data-testid={testId}>
        <ErrorBar error={{ level: 'page', message: `${label}：${this.state.error}`, retry: this.retry }}
          {...(onDismiss === undefined ? {} : { onDismiss })} />
      </div>;
      return renderError === undefined ? content : renderError(content);
    }
    return <LazyAttempt.Provider value={this.state.attempt ?? this.props.parentAttempt}>
      <Suspense fallback={active ? <><span hidden data-lazy-pending="true"/>{fallback}</> : null}>{children}</Suspense>
    </LazyAttempt.Provider>;
  }
}

/** Failures stay within the owning surface, including delayed rejections while hidden. */
export function LazyBoundary(props: LazyBoundaryProps): React.JSX.Element {
  const parentAttempt = useContext(LazyAttempt);
  return <ContentBoundary {...props} parentAttempt={parentAttempt} />;
}
