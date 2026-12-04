import {createContext, useLayoutEffect, useRef, type ReactNode} from 'react';
import {ListMotion} from './ListMotion';

const identities = new WeakMap<HTMLElement, string>();
let sequence = 0;
export const FlowMotionContext = createContext(false);
function identity(row: HTMLElement): string {
  let id = identities.get(row);
  if (!id) {id = `flow-${++sequence}`; identities.set(row, id);}
  return id;
}

/** A local disclosure/feedback boundary. Only visual descendants are captured;
 * the containing layout and virtualizer commit once and controls remain live. */
export function FlowMotion({children, change, appear = false, includeParent = false, resetKey = 0}: {
  children: ReactNode; change: string | number | boolean | null; appear?: boolean; includeParent?: boolean;
  /** External native restoration has already committed layout; reconcile without capture. */
  resetKey?: number;
}): React.JSX.Element {
  const anchor = useRef<HTMLSpanElement>(null);
  const region = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const parent = anchor.current?.parentElement;
    // ErrorMotion often lives inside an alert/field-feedback wrapper. Include
    // that wrapper's siblings, without crossing the owning pane or virtual row.
    region.current = includeParent || parent?.matches('[role=alert]') ? parent?.parentElement ?? null : parent ?? null;
  });
  return <FlowMotionContext value={true}><span ref={anchor} hidden data-flow-anchor="" aria-hidden="true"/>
    <ListMotion regionRef={region} ids={[String(change)]} scope={resetKey} appear={appear}
      selector=":scope > :not([data-flow-anchor])" attribute={identity}>{children}</ListMotion>
  </FlowMotionContext>;
}
