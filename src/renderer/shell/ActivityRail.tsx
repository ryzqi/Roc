import {DesktopIcon} from '../shared/DesktopIcon';
import {Moon} from 'reicon-react/icons/Moon';
import {RotateLeft} from 'reicon-react/icons/RotateLeft';
import {Settings} from 'reicon-react/icons/Settings';
import {Sun} from 'reicon-react/icons/Sun';
import {SunFog} from 'reicon-react/icons/SunFog';
import { m } from 'motion/react';
import {IconTransition} from '../shared/IconTransition';
import { THEME_LABELS } from '../app/hooks/useThemeSync';
import type { AppViewId } from '../app/routes';
import type { ThemeOverride } from '../app/ui-state';
import { AppNavigation, type WorkspaceMode } from './AppNavigation';

const themeIcons = { system: SunFog, dark: Moon, light: Sun };

export function ActivityRail({ view, onNavigate, themeOverride, onCycleTheme, onResetLayout, onOpenSettings }: {
  view: AppViewId | null;
  onNavigate: (view: WorkspaceMode) => void;
  themeOverride: ThemeOverride;
  onCycleTheme: () => void;
  onResetLayout: () => void;
  onOpenSettings: () => void;
}): React.JSX.Element {
  const themeLabel = THEME_LABELS[themeOverride];
  const ThemeIcon = themeIcons[themeOverride];
  return (
    <m.aside layoutScroll aria-label="活动栏" data-testid="activity-rail"
      className="flex w-[52px] shrink-0 flex-col justify-between gap-2 bg-surface-rail p-2">
      {view === null ? null : <AppNavigation view={view} onNavigate={onNavigate} />}
      <div className="mt-auto grid gap-1">
        <button type="button" onClick={onCycleTheme} className="chrome-control size-9"
          aria-label={`切换外观，当前${themeLabel}`} aria-keyshortcuts="Meta+D"
          title={`切换外观（⌘D），当前${themeLabel}`} data-testid="activity-theme">
          <IconTransition identity={themeOverride}><DesktopIcon glyph={ThemeIcon}/></IconTransition>
        </button>
        <button type="button" onClick={onResetLayout} className="chrome-control size-9" disabled={view === null}
          aria-label="重置布局" title="重置布局" data-testid="activity-reset-layout">
          <DesktopIcon glyph={RotateLeft} />
        </button>
        <button type="button" onClick={onOpenSettings} className="chrome-control size-9"
          aria-label="设置" aria-keyshortcuts="Meta+," title="设置（⌘,）" data-testid="activity-settings">
          <DesktopIcon glyph={Settings} />
        </button>
      </div>
    </m.aside>
  );
}
