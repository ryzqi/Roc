import {useEffect, useLayoutEffect, useRef, type ReactNode} from 'react';
import {m, useAnimationControls} from 'motion/react';
import {getMotionVariants} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';
import './feedback-motion.css';

/** The error identity changes only for new feedback; inputs and retry actions stay owned by the caller. */
export function ErrorMotion({errorId, children, inline = false, contentClassName = 'flex min-w-0 items-start gap-1.5'}: {
  errorId: string | number;
  children: ReactNode;
  inline?: boolean;
  contentClassName?: string;
}): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  const ref = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const controls = useAnimationControls();
  const lastError = useRef<string | number | null>(null);
  const Root = inline ? 'span' : 'div';
  const Content = inline ? m.span : m.div;
  useLayoutEffect(() => {
    // A virtualizer must observe the final row height once, never interpolated heights.
    const element = ref.current;
    if (element) element.dataset.immediate = String(Boolean(element.closest('[data-item-index], [data-virtuoso-scroller]')));
  }, []);
  useEffect(() => {
    if (lastError.current !== errorId) {
      lastError.current = errorId;
      void controls.start('animate');
    } else if (reduced) {
      // Stop an in-flight shake immediately; turning motion back on is not a new error.
      void controls.start('animate');
    }
  }, [controls, errorId, reduced]);
  return <Root ref={ref} className="ui-error-motion" data-motion-reduced={reduced || undefined}>
    <Root className="ui-error-motion__clip">
      <Content className={contentClassName} variants={getMotionVariants('error', reduced)}
        transformTemplate={reduced ? () => 'none' : undefined} initial="initial" animate={controls}>
        {children}
      </Content>
    </Root>
  </Root>;
}
