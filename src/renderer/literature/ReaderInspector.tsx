import {useId, useRef, type ReactNode} from 'react';
import {X} from 'lucide-react';
import {m} from 'motion/react';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {getMotionVariants} from '../shared/motion';
import {useEffectiveReducedMotion} from '../shared/motion-preference';
import {useViewSelected} from '../shared/view-activity';
import {useOverlayBehavior, OverlayFocusRestore} from '../shell/use-overlay-behavior';

export type ReaderInspectorTab = 'notes' | 'evidence' | 'network' | 'resources';

/** One fixed inspector slot; hiding panes preserves notes and resource drafts. */
export function ReaderInspector({open, activeTab, tabs, locked, onTabChange, onClose}: {
  open: boolean; activeTab: ReaderInspectorTab;
  tabs: ReadonlyArray<{id: ReaderInspectorTab; label: string; content: ReactNode}>;
  locked: boolean; onTabChange: (tab: ReaderInspectorTab) => void; onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const reducedMotion = useEffectiveReducedMotion();
  const selected = useViewSelected();
  const visible = open && selected;
  const panelRef = useRef<HTMLElement>(null);
  useOverlayBehavior({open: visible, panelRef, overlayId: id, layer: 'ambient', modal: false, inertBackground: false,
    manageFocus: false, captureEscape: true, canClose: () => !locked, onRequestClose: onClose});
  return <>
    <button type="button" className="reading-inspector-scrim" data-open={visible} data-motion-reduced={reducedMotion}
      aria-label="关闭文献检视器" aria-hidden={!visible} inert={!visible} tabIndex={-1} disabled={locked}
      onClick={onClose}/>
    <aside ref={panelRef} id="reader-inspector" className="reading-paper-notes"
    data-open={visible} data-motion-reduced={reducedMotion} aria-hidden={!visible} inert={!visible}
    aria-label="文献检视器" data-testid="reader-inspector">
    <OverlayFocusRestore present={visible} panelRef={panelRef} restoreWhen={() => selected} returnFocusSelector="[data-testid=reader-inspector-toggle]"/>
    <div className="reading-inspector-heading"><span>文献检视器</span><button type="button" className="ui-press"
      disabled={locked} aria-label="关闭检视器" data-testid="reader-inspector-close" onClick={onClose}><X size={14} aria-hidden="true"/></button></div>
    <div className="reading-toolbar reading-inspector-tabs" role="tablist" aria-label="文献检视内容">
      {tabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`reader-inspector-tab-${tab.id}`}
        aria-controls={`reader-inspector-panel-${tab.id}`} aria-selected={activeTab === tab.id}
        className="ui-press relative isolate" disabled={locked} tabIndex={activeTab === tab.id ? 0 : -1}
        onClick={() => onTabChange(tab.id)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
          if (next === null) return;
          event.preventDefault(); onTabChange(tabs[next].id);
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}>
        {activeTab === tab.id ? <SelectionIndicator layoutId={`${id}-selection`} testId="reader-inspector-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}{tab.label}
      </button>)}
    </div>
    {tabs.map(tab => <m.div key={tab.id} className="reading-inspector-panel" role="tabpanel"
      variants={getMotionVariants('content-handoff', reducedMotion, 1)} initial={false}
      animate={visible && activeTab === tab.id ? 'animate' : 'initial'}
      id={`reader-inspector-panel-${tab.id}`} aria-labelledby={`reader-inspector-tab-${tab.id}`} hidden={activeTab !== tab.id}>{tab.content}</m.div>)}
  </aside></>;
}
