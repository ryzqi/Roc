import {useState, type ReactNode} from 'react';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {formSecondaryButtonClass} from './form-ui';

/** Diagnostic identifiers stay available without displacing the user's content. */
export function TechnicalDetails({children, label = '技术详情', testId}: {children: ReactNode; label?: string; testId?: string}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return <AnchoredPopover label={label} open={open} onOpenChange={setOpen}
    renderTrigger={props => <button {...props} data-testid={testId} className={`${formSecondaryButtonClass} self-start`}>{label}</button>}>
    <div className="flex min-w-0 max-w-[560px] flex-col gap-2 p-3 text-ink-muted">{children}</div>
  </AnchoredPopover>;
}
