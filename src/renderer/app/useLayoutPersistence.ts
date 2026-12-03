import { useEffect, useRef, useState } from 'react';
import type { LayoutPreset } from './routes';
import {changeWorkspaceLayout} from './workspace-layout-motion';
import {
  ASSISTANT_WIDTH, SIDEBAR_WIDTH, defaultWorkspaceLayout, readWorkspaceLayout, writeWorkspaceLayout,
  type WorkspaceLayoutPreference
} from './ui-state';

export const ACTIVITY_RAIL_WIDTH = 52;
export const CANVAS_MIN_WIDTH = 760;

export function layoutModeForWidth(width: number): 'wide' | 'balanced' | 'drawers' {
  return width >= 1440 ? 'wide' : width >= 1100 ? 'balanced' : 'drawers';
}

export type LayoutPersistence = ReturnType<typeof useLayoutPersistence>;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function useLayoutPersistence(preset: LayoutPreset, projectId: string | null = null): {
  mode: ReturnType<typeof layoutModeForWidth>;
  scopeKey: string;
  preset: LayoutPreset;
  drawerWidth: number;
  drawerOpen: boolean;
  assistantWidth: number;
  assistantMaxWidth: number;
  assistantFloating: boolean;
  drawerFloating: boolean;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
  resizeDrawer: (width: number) => void;
  resizeAssistant: (width: number) => void;
  setResizing: (resizing: boolean, cancelled?: boolean) => void;
  resetDrawer: () => void;
  resetAssistant: () => void;
  applyPreset: (preset: LayoutPreset) => void;
  reset: () => void;
} {
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const key = JSON.stringify([projectId, preset]);
  const [saved, setSaved] = useState(() => ({key, value: readWorkspaceLayout(projectId, preset)}));
  const current = saved.key === key ? saved.value : readWorkspaceLayout(projectId, preset);

  // Resolve a new project/preset from storage after commit. The render already uses
  // the value for the new key, so this only synchronizes the local write-through cache.
  useEffect(() => {
    setSaved(previous => previous.key === key ? previous : {key, value: current});
  }, [current, key]);

  const latest = useRef({key, value: current});
  latest.current = {key, value: current};
  const resizeSession = useRef<{key: string; baseline: WorkspaceLayoutPreference} | null>(null);
  if (resizeSession.current?.key !== key) resizeSession.current = null;
  const [floating, setFloating] = useState({key, open: false});
  const mode = layoutModeForWidth(windowWidth);
  const drawerWidth = current.sidebarWidth;
  const drawerOpen = mode !== 'drawers' ? !current.collapsed : floating.key === key && floating.open;
  const update = (patch: Partial<WorkspaceLayoutPreference>): void => {
    // A divider can finish while its original project/preset is being removed.
    if (latest.current.key !== key) return;
    const value = {...latest.current.value, ...patch};
    latest.current = {key, value};
    setSaved({key, value});
    const session = resizeSession.current;
    if (session === null) writeWorkspaceLayout(projectId, preset, value);
    else if (patch.collapsed !== undefined) {
      // A visibility/reset action survives cancellation of the pointer resize.
      session.baseline = {...session.baseline, ...patch};
      writeWorkspaceLayout(projectId, preset, session.baseline);
    }
  };
  const setResizing = (resizing: boolean, cancelled = false): void => {
    if (latest.current.key !== key) return;
    if (resizing) {
      resizeSession.current = {key, baseline: latest.current.value};
      return;
    }
    const session = resizeSession.current;
    resizeSession.current = null;
    if (session === null) return;
    if (cancelled) {
      latest.current = {key, value: session.baseline};
      setSaved(latest.current);
      return;
    }
    const value = latest.current.value;
    if (value.sidebarWidth !== session.baseline.sidebarWidth ||
      value.assistantWidth !== session.baseline.assistantWidth ||
      value.collapsed !== session.baseline.collapsed) {
      writeWorkspaceLayout(projectId, preset, value);
    }
  };
  const visibleDrawerWidth = Math.min(drawerWidth, Math.max(SIDEBAR_WIDTH.min, windowWidth - ACTIVITY_RAIL_WIDTH - CANVAS_MIN_WIDTH));
  const drawerInline = mode !== 'drawers' && drawerOpen;
  const assistantMaxWidth = clamp(
    windowWidth - ACTIVITY_RAIL_WIDTH - CANVAS_MIN_WIDTH - (drawerInline ? visibleDrawerWidth : 0),
    ASSISTANT_WIDTH.min, ASSISTANT_WIDTH.max);
  const requestedAssistantWidth = current.assistantWidth;
  const assistantFloating = mode !== 'wide' ||
    windowWidth - ACTIVITY_RAIL_WIDTH - (drawerInline ? visibleDrawerWidth : 0) - requestedAssistantWidth < CANVAS_MIN_WIDTH;

  useEffect(() => {
    let frame: number | null = null;
    const onResize = (): void => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const nextWidth = window.innerWidth;
        if (layoutModeForWidth(nextWidth) !== mode) setFloating({key, open: false});
        setWindowWidth(previous => previous === nextWidth ? previous : nextWidth);
      });
    };
    window.addEventListener('resize', onResize, {passive: true});
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    };
  }, [mode, key]);

  const setDrawerOpen = (open: boolean): void => {
    if (open === drawerOpen) return;
    if (mode !== 'drawers') changeWorkspaceLayout(() => update({collapsed: !open}));
    else setFloating({key, open});
  };
  const resetDrawer = (): void => update({sidebarWidth: SIDEBAR_WIDTH.default});
  const resetAssistant = (): void => update({assistantWidth: ASSISTANT_WIDTH.default});
  const applyPreset = (): void => setFloating({key, open: false});

  return {
    mode, scopeKey: key, preset, drawerWidth: visibleDrawerWidth, drawerOpen,
    drawerFloating: mode === 'drawers', assistantFloating,
    assistantWidth: clamp(requestedAssistantWidth, ASSISTANT_WIDTH.min, assistantFloating ? ASSISTANT_WIDTH.max : assistantMaxWidth),
    assistantMaxWidth,
    setDrawerOpen,
    toggleDrawer: () => setDrawerOpen(!drawerOpen),
    resizeDrawer: width => update({sidebarWidth: clamp(width, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max)}),
    resizeAssistant: width => {
      const next = clamp(width, ASSISTANT_WIDTH.min, assistantMaxWidth);
      update({assistantWidth: next});
    },
    setResizing, resetDrawer, resetAssistant, applyPreset,
    reset: () => {
      update(defaultWorkspaceLayout(preset));
      setFloating({key, open: false});
    }
  };
}
