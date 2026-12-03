import {DesktopIcon} from '../shared/DesktopIcon';
import { useEffect, useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import {X} from 'reicon-react/icons/X';
import { OVERLAY_Z_INDEX, topOverlayId } from '../shell/overlay-stack';
import { ResizableDivider } from '../shell/ResizableDivider';
import { OverlayFocusRestore, useOverlayBehavior } from '../shell/use-overlay-behavior';
import {useRetainedPanelMotion} from '../shell/use-retained-panel-motion';
import {focusDialogInitialElement} from '../shell/focus-trap';
import { ViewActivity } from '../shared/view-activity';
import { ASSISTANT_WIDTH, SIDEBAR_WIDTH } from './ui-state';
import { ACTIVITY_RAIL_WIDTH, type LayoutPersistence } from './useLayoutPersistence';

function WorkspacePane({ open, floating, scopeKey, inactive = false, side, title, testId, trigger, width, onClose, children, ownHeader = false }: {
  open: boolean;
  floating: boolean;
  scopeKey: string;
  inactive?: boolean;
  side: 'start' | 'end';
  title: string;
  testId: string;
  trigger?: string;
  width: string;
  onClose: () => void;
  children: ReactNode;
  ownHeader?: boolean;
}): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const id = useId();
  const motion = useRetainedPanelMotion({open, layoutKey: `${scopeKey}:${floating}`, edge: side, hostRef: ref,
    trigger: trigger === undefined ? undefined : `[data-testid="${trigger}"]`});
  const wasOpen = useRef(open);
  const inlineFocus = useRef(false);
  if (open && !wasOpen.current) inlineFocus.current = !ownHeader && trigger !== undefined &&
    document.activeElement === document.querySelector(`[data-testid="${trigger}"]`);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (opening && inlineFocus.current && !floating && motion.animate && ref.current && !ref.current.contains(document.activeElement)) {
      focusDialogInitialElement(ref.current, null);
    }
  }, [open, floating, motion.animate]);
  useOverlayBehavior({
    open: open && floating && !inactive, panelRef: ref, onRequestClose: onClose, canClose: () => true,
    overlayId: id, layer: 'ambient', inertBackground: false, preserveFocus: ownHeader
  });
  return <aside ref={ref} data-testid={open ? `${testId}-${floating ? 'drawer' : 'column'}` : undefined} aria-label={title}
    role={floating ? 'dialog' : undefined} aria-hidden={!open || inactive || undefined} inert={!open || inactive}
    data-workspace-pane={testId} data-present={motion.present} data-motion-reduced={motion.reduced} data-open={open} data-floating={floating} data-side={side}
    className={`workspace-pane [contain:layout_style] min-h-0 min-w-0 shrink-0 flex-col ${floating || !open ? 'absolute inset-y-0' : 'relative'}`}
    style={floating || !open ? {
      width, maxWidth: `calc(100% - ${ACTIVITY_RAIL_WIDTH + 32}px)`, zIndex: OVERLAY_Z_INDEX.ambient + 1,
      ...(side === 'start' ? { insetInlineStart: ACTIVITY_RAIL_WIDTH } : { insetInlineEnd: 0 })
    } : { width }}>
    <OverlayFocusRestore present={open && (floating || inlineFocus.current)} panelRef={ref}
      returnFocusSelector={trigger === undefined ? undefined : `[data-testid="${trigger}"]`}
      restoreWhen={() => !inactive && (!ownHeader || !openRef.current || !ref.current?.isConnected) &&
        (topOverlayId() === null || topOverlayId() === id)} />
    <div ref={motion.frameRef} className="workspace-pane-frame" aria-hidden="true"/>
    <div ref={motion.surfaceRef} className="workspace-pane-content">
    {floating ? <>
      {ownHeader ? null : <header className="flex h-10 shrink-0 items-center justify-between border-b-[0.5px] border-line-default px-3">
        <span className="font-medium">{title}</span>
        <button type="button" aria-label={`关闭${title}`} title={`关闭${title} (Esc)`} data-testid={`${testId}-drawer-close`}
          onClick={onClose} className="ui-press grid size-7 place-items-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)]">
          <DesktopIcon glyph={X} />
        </button>
      </header>}
    </> : null}
    <ViewActivity active={open && !inactive}>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </ViewActivity>
    </div>
  </aside>;
}

export function WorkspaceLayout({ layout, assistantOpen, onCloseAssistant, activityRail, contextDrawer, canvas, assistant,
  inspector, inspectorOpen = false, onCloseInspector }: {
  layout: LayoutPersistence;
  assistantOpen: boolean;
  onCloseAssistant: () => void;
  activityRail: ReactNode;
  contextDrawer: ReactNode;
  canvas: ReactNode;
  assistant: ReactNode;
  inspector?: ReactNode;
  inspectorOpen?: boolean;
  /** Must use the artifact-change guard; Escape and the narrow-pane scrim use this entry. */
  onCloseInspector?: () => void;
}): React.JSX.Element {
  const { drawerFloating, assistantFloating } = layout;
  const drawerOverlay = drawerFloating && layout.drawerOpen;
  const inspectorVisible = inspectorOpen && !(assistantFloating && drawerOverlay);
  const assistantVisible = assistantOpen && !inspectorOpen && !(assistantFloating && drawerOverlay);
  const rightVisible = assistantVisible || inspectorVisible;
  const rightOverlay = assistantFloating && rightVisible;
  const closeRight = inspectorOpen ? () => onCloseInspector?.() : onCloseAssistant;
  const closeDrawer = (): void => layout.setDrawerOpen(false);
  const scrimRef = useRef<HTMLDivElement>(null);
  const scrimLayout = `${layout.scopeKey}:${drawerFloating}:${assistantFloating}`;
  const previousScrimLayout = useRef(scrimLayout);
  useLayoutEffect(() => {
    if (previousScrimLayout.current !== scrimLayout) scrimRef.current?.getAnimations().forEach(animation => animation.finish());
    previousScrimLayout.current = scrimLayout;
  }, [scrimLayout]);
  useEffect(() => {
    const settle = (): void => { scrimRef.current?.getAnimations().forEach(animation => animation.finish()); };
    window.addEventListener('resize', settle, {passive: true});
    return () => window.removeEventListener('resize', settle);
  }, []);
  return <div className="relative flex min-h-0 min-w-0 flex-1 overflow-clip" data-testid="workspace-layout"
    data-layout-mode={layout.mode} data-layout-preset={layout.preset}
    style={{ '--drawer-w': `${layout.drawerWidth}px`, '--assistant-w': `${layout.assistantWidth}px` } as CSSProperties}>
    {activityRail}
    <WorkspacePane open={layout.drawerOpen} floating={drawerFloating} scopeKey={layout.scopeKey} inactive={rightOverlay} side="start" title="项目上下文"
      testId="sidebar" trigger="titlebar-toggle-sidebar" width="var(--drawer-w)" onClose={closeDrawer}>
      {contextDrawer}
    </WorkspacePane>
    {!drawerFloating && layout.drawerOpen ? <ResizableDivider ariaLabel="调整左栏宽度" value={layout.drawerWidth}
      min={SIDEBAR_WIDTH.min} max={SIDEBAR_WIDTH.max} onResize={layout.resizeDrawer} onReset={layout.resetDrawer}
      onDragChange={layout.setResizing} testId="divider-sidebar" /> : null}
    <main id="roc-main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col [contain:layout_style]" data-testid="canvas-column"
      inert={drawerOverlay || rightOverlay}>
      {canvas}
    </main>
    {!assistantFloating && rightVisible && !drawerOverlay ? <ResizableDivider ariaLabel={inspectorOpen ? '调整检视区宽度' : '调整助手宽度'} value={layout.assistantWidth}
      min={ASSISTANT_WIDTH.min} max={layout.assistantMaxWidth} onResize={layout.resizeAssistant} onReset={layout.resetAssistant}
      onDragChange={layout.setResizing} growToward="start" testId={inspectorOpen ? 'divider-inspector' : 'divider-assistant'} /> : null}
    <WorkspacePane open={assistantVisible} floating={assistantFloating} scopeKey={layout.scopeKey} inactive={drawerOverlay || inspectorOpen} side="end" title="研究助手"
      testId="assistant" trigger="titlebar-toggle-assistant" width="var(--assistant-w)" onClose={onCloseAssistant}>
      {assistant}
    </WorkspacePane>
    <WorkspacePane open={inspectorVisible} floating={assistantFloating} scopeKey={layout.scopeKey} inactive={drawerOverlay} side="end" title="工件检视"
      testId="inspector" width="var(--assistant-w)" onClose={closeRight} ownHeader>
      {inspector}
    </WorkspacePane>
    <div ref={scrimRef} aria-hidden="true" inert={!drawerOverlay && !rightOverlay} data-open={drawerOverlay || rightOverlay}
      className="workspace-scrim absolute inset-y-0 end-0 bg-[var(--overlay-scrim)]"
      style={{ insetInlineStart: ACTIVITY_RAIL_WIDTH, zIndex: OVERLAY_Z_INDEX.ambient }}
      onClick={() => { if (drawerOverlay) closeDrawer(); else if (rightOverlay) closeRight(); }} />
  </div>;
}
