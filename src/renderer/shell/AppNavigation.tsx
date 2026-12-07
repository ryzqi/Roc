import {DesktopIcon} from '../shared/DesktopIcon';
import { useId } from 'react';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {FileText} from 'reicon-react/icons/FileText';
import {House} from 'reicon-react/icons/House';
import {ListCheck} from 'reicon-react/icons/ListCheck';
import type { AppViewId } from '../app/routes';
import { SelectionIndicator } from '../shared/SelectionIndicator';
import './chrome.css';

export const workspaceModes = [
  { id: 'overview', label: '总览与发现', shortLabel: '总览', icon: House },
  { id: 'library', label: '文献与知识', shortLabel: '文献', icon: BookOpen },
  { id: 'writing', label: '论文写作', shortLabel: '写作', icon: FileText },
  { id: 'runs', label: '会话与任务', shortLabel: '任务', icon: ListCheck }
] as const;

export type WorkspaceMode = (typeof workspaceModes)[number]['id'];

export function AppNavigation({ view, onNavigate }: {
  view: AppViewId;
  onNavigate: (view: WorkspaceMode) => void;
}): React.JSX.Element {
  const selectionId = useId();
  return (
    <nav aria-label="项目导航" className="grid gap-1">
      {workspaceModes.map(({ id, label, shortLabel, icon: Icon }, index) => (
        <button key={id} type="button" className="chrome-control activity-destination relative w-9"
          aria-current={view === id ? 'page' : undefined} aria-label={label}
          aria-keyshortcuts={`Meta+Alt+${index + 1}`} title={`${label}（⌘⌥${index + 1}）`}
          data-testid={`activity-nav-${id}`} onClick={() => onNavigate(id)}>
          {view === id ? <SelectionIndicator layoutId={`${selectionId}-activity`} testId="activity-nav-selection"
            className="activity-selection" /> : null}
          <DesktopIcon glyph={Icon} />
          <span aria-hidden="true">{shortLabel}</span>
        </button>
      ))}
    </nav>
  );
}
