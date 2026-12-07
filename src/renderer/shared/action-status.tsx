import {DesktopIcon} from './DesktopIcon';
import { Children, isValidElement, useEffect, useState, type ComponentPropsWithRef, type ReactNode } from 'react';
import {TickCircle} from 'reicon-react/icons/TickCircle';
import {Loader} from 'reicon-react/icons/Loader';
import {TriangleWarning} from 'reicon-react/icons/TriangleWarning';
import {AnimatePresence, m, useIsPresent} from 'motion/react';
import {ErrorMotion} from './ErrorMotion';
import {FlowMotion} from './FlowMotion';
import {IconTransition} from './IconTransition';
import {getMotionTransition} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';

export type ActionState = 'idle' | 'pending' | 'success' | 'error';

/** Text identity survives ordinary element recreation; callers can distinguish equal-text receipts. */
function errorTextIdentity(children: ReactNode): string {
  return Children.toArray(children).map(child => typeof child === 'string' || typeof child === 'number'
    ? String(child) : isValidElement<{children?: ReactNode}>(child) ? errorTextIdentity(child.props.children) : '').join('\u001f');
}

/** Keep the boundary mounted around conditional feedback so its removal also
 * captures neighboring content. No wrapper changes the owner's layout. */
export function FeedbackMotion({children}: {children: ReactNode}): React.JSX.Element {
  const errors: (string | number)[] = [];
  const visit = (nodes: ReactNode): void => {Children.forEach(nodes, node => {
    if (!isValidElement<{children?: ReactNode; state?: ActionState; errorId?: string | number}>(node)) return;
    if (node.type === ActionStatus && node.props.state === 'error' || node.type === ErrorMotion) {
      errors.push(node.props.errorId ?? errorTextIdentity(node.props.children));
    } else visit(node.props.children);
  });};
  visit(children);
  return <FlowMotion change={JSON.stringify(errors)}>{children}</FlowMotion>;
}

export type ActionStatusProps = ComponentPropsWithRef<'div'> & {
  state: ActionState;
  /** The owning status/alert can announce this content instead. */
  announce?: boolean;
  icon?: ReactNode;
  testId?: string;
  /** Supply a receipt identity when different failures can have identical text. */
  errorId?: string | number;
};

/** Controlled display: requests, retries, permissions and drafts stay with the caller. */
export function ActionStatus({
  state,
  announce = true,
  icon,
  children,
  className,
  hidden,
  role,
  testId,
  errorId,
  ...props
}: ActionStatusProps): React.JSX.Element | null {
  if (hidden) return null;

  const statusIcon = state === 'pending'
    ? <DesktopIcon glyph={Loader} className="shrink-0 motion-safe:animate-spin" />
    : state === 'success'
      ? <DesktopIcon glyph={TickCircle} className="shrink-0 text-[var(--st-good)]" />
      : state === 'error'
        ? <DesktopIcon glyph={TriangleWarning} className="shrink-0 text-[var(--st-bad)]" />
        : null;
  const statusRole = state === 'error' ? 'alert' : state === 'idle' ? undefined : 'status';
  const content = <>
    {icon === undefined && statusIcon !== null ? <IconTransition identity={state} className="ui-icon-first-line" enter={state === 'success'}>{statusIcon}</IconTransition> : icon}
    <span className="min-w-0 break-words">{children}</span>
  </>;

  return (
    <div
      data-testid={testId}
      {...props}
      role={role ?? (announce ? statusRole : undefined)}
      data-action-state={state}
      className={`ui-action-status${state === 'error' ? '' : ' ui-feedback-enter'} inline-flex min-w-0 items-start gap-1.5${className ? ` ${className}` : ''}`}
    >
      {state === 'error' ? <ErrorMotion errorId={errorId ?? errorTextIdentity(children)}>{content}</ErrorMotion> : content}
    </div>
  );
}

export const TRANSIENT_SUCCESS_MS = 2500;

export type TransientStatusProps = Omit<ActionStatusProps, 'state'> & {
  /** A real completed operation or receipt identity; null means no completion. */
  completionId: string | number | null;
};

/** Only successful completion expires; errors and unsaved work use ActionStatus. */
export function TransientStatus({ completionId, hidden, ...props }: TransientStatusProps): React.JSX.Element {
  const [expiredId, setExpiredId] = useState<string | number | null>(null);

  useEffect(() => {
    if (completionId === null) return;
    const handle = window.setTimeout(() => setExpiredId(completionId), TRANSIENT_SUCCESS_MS);
    return () => window.clearTimeout(handle);
  }, [completionId]);

  return <AnimatePresence initial={false}>
    {completionId === null || completionId === expiredId || hidden ? null : <TransientSuccess key={completionId} {...props}/>}
  </AnimatePresence>;
}

function TransientSuccess(props: Omit<ActionStatusProps, 'state'>): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const present = useIsPresent();
  return <m.div className="ui-transient-status" inert={!present} aria-hidden={!present || undefined}
    initial={{opacity: 0}} animate={{opacity: 1, transition: getMotionTransition('icon', reduced)}}
    exit={{opacity: 0, transition: getMotionTransition('feedback', reduced, 'exit')}}>
    <ActionStatus {...props} state="success" announce={present && props.announce !== false}/>
  </m.div>;
}
