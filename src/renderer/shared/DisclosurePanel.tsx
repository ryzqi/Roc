import {DesktopIcon} from './DesktopIcon';
import {useId, useLayoutEffect, useRef, type ReactNode} from 'react';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {useEffectiveReducedMotion} from './motion-preference';
import './choice-controls.css';

export type DisclosureBodyProps = {
  open: boolean;
  children: ReactNode;
  testId?: string;
  className?: string;
  immediate?: boolean;
  id?: string;
};

/** Use immediate height inside virtualized rows to avoid per-frame measurement. */
export function DisclosureBody({open, children, testId, className = '', immediate = false, id}: DisclosureBodyProps): React.JSX.Element {
  const reduced = useEffectiveReducedMotion();
  return <div id={id} className={`ui-disclosure-body ${className}`} data-open={open}
    data-immediate={immediate || reduced} data-testid={testId} inert={!open} aria-hidden={!open}>
    <div className="ui-disclosure-inner">{children}</div>
  </div>;
}

export type DisclosurePanelProps = Omit<DisclosureBodyProps, 'id'> & {
  summary: ReactNode;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
};

/** Independent vertical details only. Toolbar tools belong in AnchoredPopover. */
export function DisclosurePanel({open, onOpenChange, summary, children, testId, className = '', immediate, disabled}: DisclosurePanelProps): React.JSX.Element {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!open && root.current?.contains(document.activeElement)) trigger.current?.focus({preventScroll: true});
  }, [open]);
  return <section className={`ui-disclosure ${className}`} data-testid={testId}>
    <button ref={trigger} type="button" className="ui-disclosure-trigger ui-press" disabled={disabled}
      aria-expanded={open} aria-controls={id} onClick={() => onOpenChange(!open)}>
      <DesktopIcon glyph={ChevronDown} /><span>{summary}</span>
    </button>
    <div ref={root}><DisclosureBody id={id} open={open} immediate={immediate}
      testId={testId ? `${testId}-body` : undefined}>{children}</DisclosureBody></div>
  </section>;
}
