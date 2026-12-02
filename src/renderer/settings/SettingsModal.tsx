import {DesktopIcon} from '../shared/DesktopIcon';
import { Fragment, useId, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {AlertTriangle} from 'reicon-react/icons/AlertTriangle';
import {ArchiveUp} from 'reicon-react/icons/ArchiveUp';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {Microchip} from 'reicon-react/icons/Microchip';
import {CalendarDate} from 'reicon-react/icons/CalendarDate';
import {Cpu} from 'reicon-react/icons/Cpu';
import {Database} from 'reicon-react/icons/Database';
import {DocumentCode} from 'reicon-react/icons/DocumentCode';
import {Flask} from 'reicon-react/icons/Flask';
import {Key} from 'reicon-react/icons/Key';
import {Layers} from 'reicon-react/icons/Layers';
import {Shield} from 'reicon-react/icons/Shield';
import {Sliders} from 'reicon-react/icons/Sliders';
import {ProgrammingArrows} from 'reicon-react/icons/ProgrammingArrows';
import type {IconComponent} from 'reicon-react/createIcon';
import {ModalShell} from '../shell/ModalShell';
import {ConfirmDialog} from '../shell/ConfirmDialog';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {ErrorMotion} from '../shared/ErrorMotion';
import {useContentHandoff} from '../shared/use-content-handoff';
import { EmptyState } from '../shell/EmptyState';
import { readSettingsSection, writeSettingsSection, type ThemeOverride } from '../app/ui-state';
import type { RocClient } from '../shared/roc-client';
import { SETTINGS_SECTIONS, highImpactChanges, sectionForDraftPath, type SettingsSectionId } from './settings-rules';
import { useSettingsStore, type SettingsStore } from './settings-scope';
import { BEFORE_NAVIGATE, type NavigationRequest } from '../app/navigation-guard';
import { SettingsEditorGuardContext, useSettingsEditorGuards } from './settings-editor-guard';
import { AppSection, TasksSection } from './sections/AppSections';
import { AuthorizationSection } from './sections/AuthorizationSection';
import { BackupSection } from './sections/BackupSection';
import { DefaultModelSection } from './sections/DefaultModelSection';
import { HooksSection } from './sections/HooksSection';
import { ModelsSection } from './sections/ModelsSection';
import { RagSection } from './sections/RagSection';
import { LiteratureSection, SandboxSection } from './sections/ReadOnlySections';
import { PilotSection } from './sections/PilotSection';
import { GuardrailSection, MemorySection } from './sections/SecuritySections';
import { SETTINGS_DOMAINS, domainForSection, settingsSearchText, type SettingsDomainId } from './settingsRegistry';
import { StickySaveBar } from './StickySaveBar';
import './settings-layout.css';

/**
 * Section glyphs.
 *
 * The settings rail carries an icon on every row (`Layers` / `Database` /
 * `BookOpen` / `DocumentCode` / `Shield` / `Sliders`), and that is most of what makes the rail
 * scannable at a glance. They live here rather than in `settings-rules.ts` on purpose: that
 * module holds pure data and is imported by `tests/unit/renderer-settings.test.mjs`, so
 * pulling a React component library into it would make the rules layer depend on the view
 * layer. The glyphs come from one vocabulary and cover every section.
 *
 * Monochrome by design — only the selected state tints its icon, and the hue
 * a selected row needs is already carried by the row's own surface.
 */
const SECTION_ICONS: Readonly<Record<SettingsSectionId, IconComponent>> = {
  models: Layers,
  'default-model': Cpu,
  rag: Database,
  literature: BookOpen,
  sandbox: DocumentCode,
  guardrail: Shield,
  app: Sliders,
  tasks: CalendarDate,
  authorization: Key,
  hooks: ProgrammingArrows,
  memory: Microchip,
  pilot: Flask,
  backup: ArchiveUp
};

/**
 * Settings centre (P8/T8.2–T8.4).
 *
 * ## Fixed shape
 *
 * `min(1100px, 92vw)` × `min(86vh, 760px)`, a 208px grouped section list and a form capped at 680px, an action footer
 * pinned below the scrolling form, and the thirteen sections in their normative order. The height is passed through `widthClassName` because `ModalShell` only caps its panel; a
 * settings window that scrolls the whole modal (header and section list included) loses the
 * dirty bar exactly when it matters.
 *
 * ## One draft, one save
 *
 * `settings.save` is whole-document (F22), so the surface is a document editor: the dirty bar
 * shows `store.diff.count`, the section dots come from `store.diff.sections`, and 「保存设置」
 * writes everything. Two consequences are deliberate:
 *
 *  - Shared document edits survive section changes. Independent secret and embedding editors
 *    guard their own transient drafts before a section change can unmount them.
 *  - **A discard is explicit and its own button**; closing with unsaved edits opens a
 *    confirmation that offers 继续编辑 first and focuses cancel (MASTER §11).
 *
 * ## Dirty dots are not colour-only
 *
 * A dirty row carries a glyph, a `title`, and a screen-reader-only sentence, and the row
 * element exposes `data-dirty` — so the state is assertable by the P8 gate without reading
 * pixels.
 */

export type SettingsModalProps = {
  open: boolean;
  client: RocClient;
  projectId: string | null;
  workspacePath: string | null;
  themeOverride: ThemeOverride;
  onThemeOverrideChange: (next: ThemeOverride) => void;
  onResetUiPreferences: () => void;
  onClose: () => void;
};

function renderSection(
  id: SettingsSectionId,
  store: SettingsStore,
  props: SettingsModalProps
): React.JSX.Element {
  switch (id) {
    case 'models':
      return <ModelsSection store={store} />;
    case 'default-model':
      return <DefaultModelSection store={store} />;
    case 'rag':
      return <RagSection store={store} />;
    case 'literature':
      return <LiteratureSection store={store} />;
    case 'sandbox':
      return <SandboxSection store={store} />;
    case 'guardrail':
      return <GuardrailSection store={store} />;
    case 'app':
      return (
        <AppSection
          store={store}
          themeOverride={props.themeOverride}
          onThemeOverrideChange={props.onThemeOverrideChange}
        />
      );
    case 'tasks':
      return <TasksSection store={store} />;
    case 'authorization':
      return <AuthorizationSection store={store} />;
    case 'hooks':
      return <HooksSection store={store} />;
    case 'memory':
      return <MemorySection store={store} />;
    case 'pilot':
      return <PilotSection client={props.client} />;
    case 'backup':
      return (
        <BackupSection
          store={store}
          workspacePath={props.workspacePath}
          onResetUiPreferences={props.onResetUiPreferences}
        />
      );
  }
}

/**
 * The panel body: error, loading (the draft is not built yet — the settings document and the
 * per-project index status are two loads), or the section itself.
 *
 * A function rather than a nested ternary inside the JSX so the three states stay readable and
 * the loader cannot be mistaken for an empty form.
 */
function renderPanel(
  id: SettingsSectionId,
  store: SettingsStore,
  props: SettingsModalProps
): React.JSX.Element {
  if (store.status === 'error') {
    return (
      <EmptyState
        tone="error"
        title="读取设置失败"
        action={{ label: '重试', onClick: () => store.reload() }}
        testId="settings-load-error"
      />
    );
  }
  if (store.draft === null) {
    return <EmptyState tone="loading" title="正在读取设置…" testId="settings-loading" />;
  }
  return renderSection(id, store, props);
}

export function SettingsModal(props: SettingsModalProps): React.JSX.Element {
  const store = useSettingsStore(props.client, props.projectId);
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(() => {
    const recent = readSettingsSection();
    return SETTINGS_SECTIONS.find(section => section.id === recent)?.id ?? 'models';
  });
  const [activeDomain, setActiveDomain] = useState<SettingsDomainId>(() => domainForSection(activeSection).id);
  const [searchQuery, setSearchQuery] = useState('');
  const [discardIntent, setDiscardIntent] = useState<'close' | 'reset' | 'navigate' | null>(null);
  const [closeAfterDiscard, setCloseAfterDiscard] = useState(false);
  const editorGuard = useSettingsEditorGuards();
  const navigationContinuation = useRef<(() => void) | null>(null);
  const current = useRef({ open: props.open, store, activeSection });
  current.current = { open: props.open, store, activeSection };
  const [impactOpen, setImpactOpen] = useState(false);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const activeNavigationRef = useRef<HTMLButtonElement>(null);
  const restoreNavigationFocus = useRef(false);
  const [compactNavigation, setCompactNavigation] = useState(() => window.matchMedia('(max-width: 719px)').matches);
  const panelRef = useRef<HTMLDivElement>(null);
  const handoff = useContentHandoff({active: props.open, scopeKey: props.projectId ?? 'global', regionRef: panelRef});
  const [focusIssue, setFocusIssue] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 719px)');
    const update = (): void => {
      restoreNavigationFocus.current = document.activeElement === activeNavigationRef.current
        || listRef.current?.contains(document.activeElement) === true;
      setCompactNavigation(media.matches);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useLayoutEffect(() => {
    if (restoreNavigationFocus.current) {
      activeNavigationRef.current?.focus();
      restoreNavigationFocus.current = false;
    }
  }, [compactNavigation]);
  useEffect(() => {
    if (focusIssue) {
      panelRef.current?.focus();
      setFocusIssue(false);
    }
  }, [activeSection, focusIssue]);

  const dirtyCount = store.diff.count;
  const dirty = dirtyCount > 0;

  // The shell closes settings through the guarded route. Dispatch only after
  // discarded drafts commit, so this surface no longer defers its own close.
  useLayoutEffect(() => {
    if (!closeAfterDiscard) return;
    setCloseAfterDiscard(false);
    if (props.open) props.onClose();
  }, [closeAfterDiscard, props.open, props.onClose]);
  const impacts = highImpactChanges(store.base, store.draft);
  const transientDirty = editorGuard.dirty();
  const busy = store.save.pending || editorGuard.busy();

  useEffect(() => {
    const navigate = (event: Event): void => {
      const state = current.current;
      if (!state.open) return;
      if (state.store.save.isPending() || editorGuard.busy()) {
        event.preventDefault();
      } else if (state.store.diff.count > 0 || editorGuard.dirty()) {
        navigationContinuation.current = (event as CustomEvent<NavigationRequest>).detail.defer();
        setDiscardIntent('navigate');
      }
    };
    const unload = (event: BeforeUnloadEvent): void => {
      const state = current.current;
      if (state.open && (state.store.save.isPending() || state.store.diff.count > 0 || editorGuard.busy() || editorGuard.dirty())) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener(BEFORE_NAVIGATE, navigate);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener(BEFORE_NAVIGATE, navigate);
      window.removeEventListener('beforeunload', unload);
    };
  }, [editorGuard.busy, editorGuard.dirty]);

  // Unsaved drafts are never discarded silently: the veto opens a confirmation instead of
  // closing, and Escape cancels it.
  const requestClose = (): boolean => {
    if (store.save.isPending() || editorGuard.busy()) {
      return false;
    }
    if (!dirty && !editorGuard.dirty()) {
      return true;
    }
    setDiscardIntent('close');
    return false;
  };

  /**
   * Vertical tablist keyboard support: ↑/↓ step, Home/End jump to the ends (the WAI-ARIA
   * convention for `role="tablist"`, and what every macOS settings window does).
   */
  const selectSection = (id: SettingsSectionId, focusPanel = false): void => {
    const select = (): void => {
      setActiveSection(id);
      setActiveDomain(domainForSection(id).id);
      writeSettingsSection(id);
      if (focusPanel) setFocusIssue(true);
      else {
        const button = listRef.current?.querySelector<HTMLButtonElement>(`[data-section="${id}"]`);
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: 'nearest' });
      }
    };
    if (store.save.isPending()) return;
    if (id === activeSection) { handoff.cancel(); select(); }
    // An accepted transient discard commits before the final live guard check.
    else editorGuard.context.request(() => handoff.run(select, {prepare: async () => {}, canCommit: () =>
      current.current.activeSection === activeSection && !current.current.store.save.isPending() &&
      !editorGuard.busy() && !editorGuard.dirty()}));
  };

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (visibleSections.length === 0) return;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const target = event.key === 'Home' ? visibleSections[0] : visibleSections[visibleSections.length - 1];
      if (target !== undefined) {
        selectSection(target.id);
      }
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }
    event.preventDefault();
    const index = visibleSections.findIndex((section) => section.id === activeSection);
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const next = visibleSections[(index + delta + visibleSections.length) % visibleSections.length];
    if (next !== undefined) {
      selectSection(next.id);
    }
  };

  const persist = (): void => {
    void store.save.run().then((saved) => {
      if (saved) {
        setSaveAttempted(false);
      } else {
        setSaveAttempted(true);
      }
    });
  };

  const requestSave = (): void => {
    if (store.save.isPending() || editorGuard.busy()) return;
    if (store.issues.length > 0) {
      setSaveAttempted(true);
      return;
    }
    if (impacts.length > 0) {
      setImpactOpen(true);
      return;
    }
    persist();
  };

  /**
   * Every issue is shown, including one whose path maps to no section — a blocker that cannot be
   * seen is worse than one with a vague location, and `validateDraft` is the only thing standing
   * between the user and a backend rejection.
   */
  const issueEntries = store.issues.map((issue) => ({ issue, section: sectionForDraftPath(issue.path) }));
  const normalizedSearch = searchQuery.trim().toLocaleLowerCase();
  const matchingSections = SETTINGS_SECTIONS.filter(section => normalizedSearch.length === 0 || settingsSearchText(section.id).includes(normalizedSearch));
  const visibleSections = matchingSections.filter(section => normalizedSearch.length > 0 || domainForSection(section.id).id === activeDomain);
  const navigationSections = compactNavigation ? matchingSections : visibleSections;
  const navigationTabStop = navigationSections.some(section => section.id === activeSection) ? activeSection : navigationSections[0]?.id;
  const selectionId = useId();

  return (
    <SettingsEditorGuardContext.Provider value={editorGuard.context}>
      <ModalShell
        open={props.open}
        title="设置"
        onClose={props.onClose}
        beforeClose={requestClose}
        closeDisabled={busy}
        closeOnBackdrop={false}
        widthClassName="settings-dialog w-[min(1100px,92vw)] h-[min(86vh,760px)]"
        testId="settings-modal"
        initialFocusRef={activeNavigationRef}
        returnFocusSelector='[data-testid="activity-settings"]'
        // The left rail brings its own columns; see `bodyPadding` in `ModalShell`.
        bodyPadding="none"
      >
        <div className="settings-layout flex h-full flex-col min-[720px]:flex-row">
          {compactNavigation ? (
            <div ref={listRef} className="settings-compact-navigation shrink-0 border-b-[0.5px] border-line-default bg-surface-rail px-4 py-2">
              <label className="settings-search mb-2 flex min-h-8 items-center rounded-control border-[0.5px] border-line-default bg-surface-raised px-2">
                <span className="sr-only">搜索设置</span>
                <input type="search" value={searchQuery} onChange={event => setSearchQuery(event.target.value)} placeholder="搜索设置" aria-label="搜索设置" data-testid="settings-search"
                  className="min-w-0 flex-1 bg-transparent py-1.5 text-ink-primary placeholder:text-ink-muted" />
              </label>
              <div className="settings-navigation-pills" role="tablist" aria-label="设置分区" data-testid="settings-section-pills">
                {matchingSections.map((section, index) => <button key={section.id} type="button" role="tab"
                  ref={element => {if (section.id === activeSection) activeNavigationRef.current = element;}}
                  data-section={section.id} id={`settings-tab-${section.id}`} aria-controls={`settings-panel-${section.id}`}
                  aria-selected={activeSection === section.id} disabled={busy}
                  tabIndex={navigationTabStop === section.id ? 0 : -1} className="ui-press relative isolate"
                  data-testid={`settings-section-${section.id}`} onClick={() => selectSection(section.id)}
                  onKeyDown={event => {
                    const next = event.key === 'ArrowRight' ? (index + 1) % matchingSections.length : event.key === 'ArrowLeft' ? (index + matchingSections.length - 1) % matchingSections.length : event.key === 'Home' ? 0 : event.key === 'End' ? matchingSections.length - 1 : null;
                    if (next === null) return;
                    event.preventDefault(); selectSection(matchingSections[next].id);
                    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
                  }}>
                  {activeSection === section.id ? <SelectionIndicator layoutId={`${selectionId}-compact`} testId="settings-selection-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}
                  {section.label}{store.dirtySections.has(section.id) ? <span className="sr-only">（未保存）</span> : null}
                </button>)}
              </div>
              {matchingSections.length === 0 ? <p role="status" className="pt-2 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="settings-search-empty">没有匹配的设置</p> : null}
            </div>
          ) : (
            <div
              ref={listRef}
              aria-label="设置分区"
              className="settings-navigation flex shrink-0 flex-col gap-1 overflow-y-auto border-e-[0.5px] border-line-default bg-surface-rail p-3"
              data-testid="settings-sections"
            >
              <label className="settings-search flex shrink-0 items-center gap-2 rounded-control border-[0.5px] border-line-default bg-surface-raised px-2">
                <span className="sr-only">搜索设置</span>
                <input type="search" value={searchQuery} onChange={event => setSearchQuery(event.target.value)} placeholder="搜索设置" aria-label="搜索设置" data-testid="settings-search"
                  className="min-w-0 flex-1 bg-transparent py-1.5 text-ink-primary placeholder:text-ink-muted" />
              </label>
              <nav aria-label="设置领域" className="settings-domains mt-2 grid gap-1">
                {SETTINGS_DOMAINS.map(domain => <button key={domain.id} type="button" disabled={busy} data-testid={`settings-domain-${domain.id}`} aria-pressed={activeDomain === domain.id}
                  onClick={() => { setSearchQuery(''); const first = domain.sectionIds[0]; if (first !== undefined) selectSection(first); }}
                  className="ui-press settings-domain-item flex min-h-8 items-center justify-between rounded-control px-2 text-start text-ink-muted enabled:hover:bg-[var(--overlay-hover)] aria-[pressed=true]:bg-[var(--overlay-active)] aria-[pressed=true]:text-ink-primary focus-visible:outline-2 focus-visible:outline-focus-ring">
                  <span>{domain.label}</span><span className="text-[length:var(--font-micro-size)] tabular-nums">{domain.sectionIds.length}</span>
                </button>)}
              </nav>
              <div className="settings-subsections mt-2 grid gap-1 border-t-[0.5px] border-line-default pt-2"
                role="tablist" aria-label="设置分区" aria-orientation="vertical" onKeyDown={onListKeyDown}>
              {visibleSections.length === 0 ? <p role="status" className="px-2 py-3 text-ink-muted text-[length:var(--font-meta-size)]" data-testid="settings-search-empty">没有匹配的设置</p> : null}
              {visibleSections.map((section) => {
                const selected = section.id === activeSection;
                const sectionDirty = store.dirtySections.has(section.id);
                const Icon = SECTION_ICONS[section.id];
                return (
                  <Fragment key={section.id}>
                    <button
                      type="button"
                      ref={selected ? (element) => { activeNavigationRef.current = element; } : undefined}
                      role="tab"
                      disabled={busy}
                      id={`settings-tab-${section.id}`}
                      data-section={section.id}
                      data-dirty={sectionDirty ? 'true' : 'false'}
                      aria-selected={selected}
                      aria-controls={`settings-panel-${section.id}`}
                      tabIndex={navigationTabStop === section.id ? 0 : -1}
                      onClick={() => selectSection(section.id)}
                      title={sectionDirty ? `${section.label}：有未保存的修改` : section.label}
                      data-testid={`settings-section-${section.id}`}
                      className={
                        ['ui-press', selected
                          ? 'relative isolate flex shrink-0 items-center gap-2 rounded-control px-3 text-start font-[var(--font-weight-medium)] text-ink-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50'
                          : 'relative isolate flex shrink-0 items-center gap-2 rounded-control px-3 text-start text-ink-muted enabled:hover:bg-[var(--overlay-hover)] enabled:hover:text-ink-primary enabled:active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50'].join(' ')
                      }
                    >
                      {selected ? <SelectionIndicator layoutId={`${selectionId}-wide`} testId="settings-selection-indicator" className="inset-0 -z-10 rounded-control bg-[var(--overlay-active)]"/> : null}
                      <DesktopIcon glyph={Icon}
                        className={selected ? 'shrink-0 text-ink-primary' : 'shrink-0 text-ink-muted'}
                      />
                      <span className="text-[length:var(--font-meta-size)]">{section.label}</span>
                      {sectionDirty ? (
                        <>
                          <span
                            aria-hidden="true"
                            className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--st-warn)] ring-1 ring-[var(--st-warn-line)]"
                            data-testid={`settings-dirty-dot-${section.id}`}
                          />
                          <span className="sr-only">（有未保存的修改）</span>
                        </>
                      ) : null}
                    </button>
                  </Fragment>
                );
              })}
              </div>
            </div>
          )}

          <div className="settings-content flex min-h-0 min-w-0 flex-1 flex-col">
            {store.save.error === null ? null : (
              <p
                role="alert"
                data-testid="settings-save-error"
                className="mt-2 flex items-start gap-1.5 rounded-card border-[0.5px] border-[var(--st-bad-line)] px-2 py-1.5 text-[var(--st-bad)] text-[length:var(--font-meta-size)]"
              >
                <ErrorMotion inline errorId={store.save.error}>
                  <DesktopIcon glyph={AlertTriangle} className="mt-0.5 shrink-0" />
                  <span className="min-w-0">{store.save.error}</span>
                </ErrorMotion>
              </p>
            )}

            {saveAttempted && issueEntries.length > 0 ? (
              <ErrorMotion errorId={issueEntries.map(({issue}) => `${issue.path}:${issue.message}`).join('\n')} contentClassName="min-w-0">
              <ul
                role="alert"
                data-testid="settings-field-issues"
                className="mt-2 flex flex-col gap-0.5 rounded-card border-[0.5px] border-[var(--st-warn-line)] px-2 py-1.5"
              >
                {issueEntries.map(({ issue, section }) => (
                  <li
                    key={`${issue.path}:${issue.message}`}
                    className="flex items-start gap-1.5 text-[var(--st-warn)] text-[length:var(--font-meta-size)]"
                  >
                    <DesktopIcon glyph={AlertTriangle} className="mt-0.5 shrink-0" />
                    <span className="min-w-0">
                      {section === null ? (
                        <span className="mr-1 font-mono text-[length:var(--font-micro-size)]">{issue.path}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            selectSection(section, true);
                          }}
                          className="ui-press mr-1 underline decoration-dotted"
                          data-testid={`settings-issue-jump-${section}`}
                        >
                          {SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? section}
                        </button>
                      )}
                      {issue.message}
                    </span>
                  </li>
                ))}
              </ul>
              </ErrorMotion>
            ) : null}

            <div
              key={activeSection}
              ref={panelRef}
              role="tabpanel"
              id={`settings-panel-${activeSection}`}
              aria-labelledby={`settings-tab-${activeSection}`}
              aria-label={compactNavigation ? SETTINGS_SECTIONS.find((section) => section.id === activeSection)?.label : undefined}
              tabIndex={-1}
              className="settings-form-scroll ui-scroll-region -mx-1 flex-1 px-1 pt-2 pb-5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring"
              data-testid="settings-panel"
            >
              <div className="settings-form-content">{renderPanel(activeSection, store, props)}</div>
            </div>

            <StickySaveBar dirtyCount={dirtyCount} savedAt={store.savedAt} highImpactCount={impacts.length} busy={busy} saving={store.save.pending} transientDirty={transientDirty}
              onDiscard={() => setDiscardIntent('reset')} onSave={requestSave} />
          </div>
        </div>

        <ConfirmDialog
          open={discardIntent !== null}
          title="放弃未保存的设置？"
          message={transientDirty
            ? `${editorGuard.labels.join('、')}尚未保存${dirty ? `，另有 ${dirtyCount} 项设置修改` : ''}。放弃后需要重新填写。`
            : `有 ${dirtyCount} 项设置尚未保存。`}
          confirmLabel="放弃修改"
          cancelLabel="继续编辑"
          tone="destructive"
          testId="settings-discard"
          confirmDisabled={busy}
          onCancel={() => {
            setDiscardIntent(null);
            navigationContinuation.current = null;
          }}
          onConfirm={() => {
            if (store.save.isPending() || editorGuard.busy()) return;
            const resume = navigationContinuation.current;
            navigationContinuation.current = null;
            setDiscardIntent(null);
            store.discard();
            editorGuard.discard();
            setSaveAttempted(false);
            if (discardIntent === 'close') {
              setCloseAfterDiscard(true);
            } else if (discardIntent === 'navigate') {
              resume?.();
            }
          }}
        />

        <ConfirmDialog
          open={editorGuard.transition !== null}
          title="放弃未保存的编辑内容？"
          message={`${editorGuard.labels.join('、')}尚未保存，放弃后需要重新填写。`}
          confirmLabel="放弃修改"
          cancelLabel="继续编辑"
          tone="destructive"
          confirmDisabled={busy}
          testId="settings-editor-discard"
          onCancel={editorGuard.cancel}
          onConfirm={editorGuard.confirm}
        />

        <ConfirmDialog
          open={impactOpen}
          title="保存这些高影响设置？"
          message={impacts.map((impact) => impact.title).join("、")}
          detail={impacts.map((impact) => impact.detail).join('\n')}
          pending={store.save.pending}
          error={store.save.error}
          confirmLabel="保存设置"
          testId="settings-impact-confirm"
          onCancel={() => setImpactOpen(false)}
          onConfirm={() => {
            if (store.save.isPending()) return;
            void store.save.run().then((saved) => {
              setSaveAttempted(!saved);
              if (saved) setImpactOpen(false);
            });
          }}
        />
      </ModalShell>
    </SettingsEditorGuardContext.Provider>
  );
}
