import {useId, useRef, type ReactNode} from 'react';
import {m, useIsPresent} from 'motion/react';
import {getMotionVariants} from '../shared/motion';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import {useViewSelected} from '../shared/view-activity';
import {OverlayFocusRestore, useOverlayBehavior} from '../shell/use-overlay-behavior';

/** Presence owns visual exit; the reader's translation guard owns whether closing is allowed. */
export function ReaderTranslationRegion({children, onClose}: {children: ReactNode; onClose: () => void}): React.JSX.Element {
  const present = useIsPresent();
  const selected = useViewSelected();
  const visible = present && selected;
  const panelRef = useRef<HTMLDivElement>(null);
  const overlayId = useId();
  const reduced = useEffectiveReducedMotion();
  useOverlayBehavior({open: visible, panelRef, overlayId, layer: 'ambient', modal: false, inertBackground: false,
    manageFocus: false, captureEscape: true, canClose: () => true, onRequestClose: onClose});
  return <m.div ref={panelRef} className="reading-translation-region" aria-hidden={!visible} inert={!visible}
    variants={getMotionVariants('drawer', reduced, 1)} initial="initial" animate="animate" exit="exit">
    <OverlayFocusRestore present={visible} panelRef={panelRef} restoreWhen={() => selected} returnFocusSelector="[data-testid=reader-reading-tools]"/>
    {children}
  </m.div>;
}
