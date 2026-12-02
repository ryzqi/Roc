import {DesktopIcon} from './DesktopIcon';
import {useEffect, useState, type ReactNode} from 'react';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {formSecondaryButtonClass} from './form-ui';
import {useViewSelected} from './view-activity';
import './tool-popover.css';

/** Secondary tools remain anchored without changing their owner's layout. */
export function ToolPopover({label, children, testId, triggerTestId, open: controlledOpen,
  onOpenChange, disabled = false, className}: {
  label: string; children: ReactNode; testId?: string; triggerTestId?: string;
  open?: boolean; onOpenChange?: (open: boolean) => void; disabled?: boolean; className?: string;
}): React.JSX.Element {
  const [localOpen, setLocalOpen] = useState(false);
  const selected = useViewSelected();
  const open = selected && (controlledOpen ?? localOpen);
  useEffect(() => {
    if (selected) return;
    setLocalOpen(false);
    if (controlledOpen) onOpenChange?.(false);
  }, [selected, controlledOpen, onOpenChange]);
  return <AnchoredPopover open={open} onOpenChange={onOpenChange ?? setLocalOpen} label={label}
    testId={testId} className={`tool-popover ${className ?? ''}`}
    renderTrigger={props => <button {...props} disabled={disabled} className={`${formSecondaryButtonClass} ui-press`}
      data-testid={triggerTestId}>
      {label}<DesktopIcon glyph={ChevronDown} className="tool-popover-chevron" data-open={open}/>
    </button>}>
    {children}
  </AnchoredPopover>;
}
