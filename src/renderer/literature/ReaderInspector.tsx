import {DesktopIcon} from '../shared/DesktopIcon';
import {useEffect, useId, useRef, type ReactNode} from 'react';
import {X} from 'reicon-react/icons/X';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {contentHandoffDirection, useContentHandoff} from '../shared/use-content-handoff';
import {useRetainedPanelMotion} from '../shell/use-retained-panel-motion';
import {ViewActivity, useViewSelected} from '../shared/view-activity';
import {useOverlayBehavior, OverlayFocusRestore} from '../shell/use-overlay-behavior';
import {focusDialogInitialElement} from '../shell/focus-trap';

export type ReaderInspectorTab = 'notes' | 'evidence' | 'network' | 'resources';

/** One fixed inspector slot; hiding panes preserves notes and resource drafts. */
export function ReaderInspector({open, activeTab, tabs, locked, scopeKey, prepareTab, onTabChange, onClose}: {
  open: boolean; activeTab: ReaderInspectorTab; scopeKey: string;
  prepareTab: (tab: ReaderInspectorTab) => Promise<void>;
  tabs: ReadonlyArray<{id: ReaderInspectorTab; label: string; content: ReactNode}>;
  locked: boolean; onTabChange: (tab: ReaderInspectorTab) => void; onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const selected = useViewSelected();
  const visible = open && selected;
  const panelRef = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  const contentRef = useRef<HTMLDivElement>(null);
  const motion = useRetainedPanelMotion({open: visible, layoutKey: scopeKey, hostRef: panelRef, edge: 'end',
    trigger: '[data-testid=reader-inspector-toggle]'});
  const handoff = useContentHandoff({active: visible, scopeKey, regionRef: contentRef});
  const current = useRef({activeTab, locked, onTabChange});
  current.current = {activeTab, locked, onTabChange};
  const chooseTab = (tab: ReaderInspectorTab): void => {
    if (tab === activeTab) { handoff.cancel(); return; }
    if (locked) return;
    handoff.run(() => current.current.onTabChange(tab), {
      direction: contentHandoffDirection(tabs.findIndex(entry => entry.id === activeTab), tabs.findIndex(entry => entry.id === tab)),
      prepare: () => prepareTab(tab),
      canCommit: () => !current.current.locked && current.current.activeTab === activeTab});
  };
  useOverlayBehavior({open: visible, panelRef, overlayId: id, layer: 'ambient', modal: false, inertBackground: false,
    manageFocus: false, captureEscape: true, canClose: () => !locked, onRequestClose: onClose});
  useEffect(() => {
    const panel = panelRef.current;
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (opening && selected && panel && !panel.contains(document.activeElement)) focusDialogInitialElement(panel, null);
  }, [open, selected]);
  return <>
    <button type="button" className="reading-inspector-scrim" data-open={visible} data-motion-reduced={motion.reduced}
      aria-label="关闭文献检视器" aria-hidden={!visible} inert={!visible} tabIndex={-1} disabled={locked}
      onClick={onClose}/>
    <aside ref={panelRef} id="reader-inspector" className="reading-paper-notes"
    data-open={visible} data-present={motion.present} data-motion-reduced={motion.reduced} aria-hidden={!visible} inert={!visible}
    aria-label="文献检视器" data-testid="reader-inspector">
    <OverlayFocusRestore present={visible} panelRef={panelRef} restoreWhen={() => selected} returnFocusSelector="[data-testid=reader-inspector-toggle]"/>
    <div ref={motion.frameRef} className="reading-inspector-frame" aria-hidden="true"/>
    <div ref={motion.surfaceRef} className="reading-inspector-content">
    <div className="reading-inspector-heading"><span>文献检视器</span><button type="button" className="ui-press"
      disabled={locked} aria-label="关闭检视器" data-testid="reader-inspector-close" onClick={onClose}><DesktopIcon glyph={X}/></button></div>
    <div className="reading-toolbar reading-inspector-tabs" role="tablist" aria-label="文献检视内容">
      {tabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`reader-inspector-tab-${tab.id}`}
        aria-controls={`reader-inspector-panel-${tab.id}`} aria-selected={activeTab === tab.id}
        className="ui-press relative isolate" disabled={locked} tabIndex={activeTab === tab.id ? 0 : -1}
        onClick={() => chooseTab(tab.id)} onKeyDown={event => {
          const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
          if (next === null) return;
          event.preventDefault(); chooseTab(tabs[next].id);
          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}>
        {activeTab === tab.id ? <SelectionIndicator layoutId={`${id}-selection`} testId="reader-inspector-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}{tab.label}
      </button>)}
    </div>
    <div ref={contentRef} className="reading-inspector-panel" aria-busy={handoff.preparing || undefined}>
      {tabs.map(tab => <div key={tab.id} className="reading-inspector-panel" role="tabpanel"
        id={`reader-inspector-panel-${tab.id}`} aria-labelledby={`reader-inspector-tab-${tab.id}`}
        hidden={activeTab !== tab.id} inert={!visible || activeTab !== tab.id}
        aria-hidden={!visible || activeTab !== tab.id ? true : undefined}>
        <ViewActivity active={visible && activeTab === tab.id}>{tab.content}</ViewActivity>
      </div>)}
    </div>
    </div>
  </aside></>;
}
