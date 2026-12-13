import type {ReactNode} from 'react';
import {AnimatePresence, m} from 'motion/react';
import {getMotionTransition, getMotionVariants} from './motion';
import {useEffectiveReducedMotion} from './motion-preference';

/** Retain one fixed glyph slot; a changed semantic icon is the only replay trigger. */
export function IconTransition({identity, children, className, glyphClassName, enter = false}: {
  identity: string; children: ReactNode; className?: string; glyphClassName?: string; enter?: boolean;
}): React.JSX.Element {
  return <span aria-hidden="true" className={className}
    style={{display: 'inline-grid', flexShrink: 0, width: 24, height: 24}}>
    <AnimatePresence initial={enter}>
      <IconGlyph key={identity} className={glyphClassName}>{children}</IconGlyph>
    </AnimatePresence>
  </span>;
}

function IconGlyph({children, className}: {children: ReactNode; className?: string}): React.JSX.Element {
  // An exiting glyph also observes preference changes while AnimatePresence retains it.
  const reduced = useEffectiveReducedMotion();
  const variants = getMotionVariants('icon', reduced);
  return <m.span className={`ui-icon-transition ${className ?? ''}`} data-motion-reduced={reduced} style={{gridArea: '1 / 1', display: 'inline-flex'}}
    variants={{...variants, exit: {opacity: 0, scale: reduced ? 1 : 0.72, transition: getMotionTransition('icon', reduced)}}}
    transformTemplate={reduced ? () => 'none' : undefined} initial="initial" animate="animate" exit="exit">
    {children}
  </m.span>;
}
