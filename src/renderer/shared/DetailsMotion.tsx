import {useImperativeHandle, useRef, useState, type ComponentPropsWithRef} from 'react';
import {FlowMotion} from './FlowMotion';

/** Native disclosure semantics and DOM identity, with one final layout commit.
 * Reading-position restoration can still set .open through the real details ref. */
export function DetailsMotion({open, ref, onClick, onToggle, children, ...props}: ComponentPropsWithRef<'details'>): React.JSX.Element {
  const element = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(Boolean(open));
  const [previousOpen, setPreviousOpen] = useState(open);
  const [restoration, setRestoration] = useState(0);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    setExpanded(Boolean(open));
  }
  const latest = useRef(expanded);
  latest.current = expanded;
  useImperativeHandle(ref, () => element.current!, []);
  return <FlowMotion change={expanded} resetKey={restoration}><details {...props} ref={element} open={expanded}
    onClick={event => {
      onClick?.(event);
      const target = event.target;
      if (event.defaultPrevented || !(target instanceof Element)) return;
      const summary = target.closest('summary');
      if (!summary || summary.parentElement !== event.currentTarget ||
        target.closest('button,a[href],input,select,textarea,[contenteditable=true]')) return;
      event.preventDefault();
      if (latest.current && event.currentTarget.contains(document.activeElement)) summary.focus({preventScroll: true});
      latest.current = !latest.current;
      setExpanded(latest.current);
    }}
    onToggle={event => {
      // A controlled commit queues this same native event. Only an external DOM
      // toggle (reading restore, find-in-page, details name group) changes state.
      if (event.currentTarget.open !== expanded) {
        latest.current = event.currentTarget.open;
        setExpanded(event.currentTarget.open);
        setRestoration(value => value + 1);
      }
      onToggle?.(event);
    }}>{children}</details></FlowMotion>;
}
