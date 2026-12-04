import {DesktopIcon} from './DesktopIcon';
import {useId, useLayoutEffect, useRef, type ReactNode} from 'react';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {FlowMotion} from './FlowMotion';
import './choice-controls.css';

export type DisclosureBodyProps = {
  open: boolean;
  children: ReactNode;
  testId?: string;
  className?: string;
  id?: string;
};

/** Layout always commits once, including inside virtualized rows. */
export function DisclosureBody({open, children, testId, className = '', id}: DisclosureBodyProps): React.JSX.Element {
  return <div id={id} className={`ui-disclosure-body ${className}`} data-open={open}
    data-testid={testId} inert={!open} aria-hidden={!open}>
    <div className="ui-disclosure-inner">{children}</div>
  </div>;
}

export type DisclosurePanelProps = Omit<DisclosureBodyProps, 'id'> & {
  summary: ReactNode;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
};

/** Independent vertical details only. Toolbar tools belong in AnchoredPopover. */
export function DisclosurePanel({open, onOpenChange, summary, children, testId, className = '', disabled}: DisclosurePanelProps): React.JSX.Element {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const latestOpen = useRef(open);
  latestOpen.current = open;
  useLayoutEffect(() => {
    if (!open && root.current?.contains(document.activeElement)) trigger.current?.focus({preventScroll: true});
  }, [open]);
  return <FlowMotion change={open}><section className={`ui-disclosure ${className}`} data-testid={testId}>
    <button ref={trigger} type="button" className="ui-disclosure-trigger ui-press" disabled={disabled}
      aria-expanded={open} aria-controls={id} onClick={() => onOpenChange(!latestOpen.current)}>
      <DesktopIcon glyph={ChevronDown} /><span>{summary}</span>
    </button>
    <div ref={root}><DisclosureBody id={id} open={open}
      testId={testId ? `${testId}-body` : undefined}>{children}</DisclosureBody></div>
  </section></FlowMotion>;
}
