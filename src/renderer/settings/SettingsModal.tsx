import {DesktopIcon} from '../shared/DesktopIcon';
import { lazy, Suspense, useId, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import {Search} from 'reicon-react/icons/Search';
import {Shield} from 'reicon-react/icons/Shield';
import {Sliders} from 'reicon-react/icons/Sliders';
import {ProgrammingArrows} from 'reicon-react/icons/ProgrammingArrows';
import type {IconComponent} from 'reicon-react/createIcon';
import {ModalShell} from '../shell/ModalShell';
import {ConfirmDialog} from '../shell/ConfirmDialog';
import {SelectionIndicator} from '../shared/SelectionIndicator';
import {ErrorMotion} from '../shared/ErrorMotion';
import {FlowMotion} from '../shared/FlowMotion';
import {contentHandoffDirection, useContentHandoff} from '../shared/use-content-handoff';
import { EmptyState } from '../shell/EmptyState';
import { readSettingsSection, writeSettingsSection, type ThemeOverride } from '../app/ui-state';
import type { RocClient } from '../shared/roc-client';
import { SETTINGS_SECTIONS, highImpactChanges, sectionForDraftPath, type SettingsSectionId } from './settings-rules';
import { useSettingsStore, type SettingsStore } from './settings-scope';
import { BEFORE_NAVIGATE, cancelNavigation, type NavigationRequest } from '../app/navigation-guard';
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

const SearchSection = lazy(() => import('./sections/SearchSection'));

/**
 * Section glyphs.
 *
 * The settings rail carries an icon on every section row (`Layers` / `Database` /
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
  search: Search,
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
    case 'search':
      return <Suspense fallback={<EmptyState tone="loading" title="正在读取搜索设置…" />}>
        <SearchSection client={props.client} />
      </Suspense>;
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
  const [closeAfterCommit, setCloseAfterCommit] = useState(false);
  const afterSave = useRef<(() => void) | null>(null);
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
  const contentRef = useRef<HTMLDivElement>(null);
  const handoff = useContentHandoff({active: props.open, scopeKey: props.projectId ?? 'global', regionRef: contentRef});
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
  // saved or discarded drafts commit, so this surface no longer defers its own close.
  useLayoutEffect(() => {
    if (!closeAfterCommit) return;
    setCloseAfterCommit(false);
    if (props.open) props.onClose();
  }, [closeAfterCommit, props.open, props.onClose]);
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
        const request = (event as CustomEvent<NavigationRequest>).detail;
        request.confirm(resume => {
          if (!current.current.open || (!current.current.store.diff.count && !editorGuard.dirty())) return resume();
          navigationContinuation.current = resume;
          setDiscardIntent('navigate');
        }, () => {
          navigationContinuation.current = afterSave.current = null;
          setDiscardIntent(null);
          setImpactOpen(false);
        });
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
    else editorGuard.context.request(() => handoff.run(select, {prepare: async () => {},
      direction: contentHandoffDirection(SETTINGS_SECTIONS.findIndex(section => section.id === activeSection),
      SETTINGS_SECTIONS.findIndex(section => section.id === id), compactNavigation ? 'horizontal' : 'vertical'), canCommit: () =>
      current.current.activeSection === activeSection && !current.current.store.save.isPending() &&
      !editorGuard.busy() && !editorGuard.dirty()}));
  };

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const count = navigationSections.length;
    if (count === 0) return;
    const index = navigationSections.findIndex(section => section.id === activeSection);
    const previous = compactNavigation ? 'ArrowLeft' : 'ArrowUp';
    const next = compactNavigation ? 'ArrowRight' : 'ArrowDown';
    let targetIndex: number;
    switch (event.key) {
      case 'Home': targetIndex = 0; break;
      case 'End': targetIndex = count - 1; break;
      case previous: targetIndex = (index + count - 1) % count; break;
      case next: targetIndex = (index + 1) % count; break;
      default: return;
    }
    event.preventDefault();
    const target = navigationSections[targetIndex];
    if (target !== undefined) selectSection(target.id);
  };

  const persist = (): void => {
    if (store.save.isPending() || editorGuard.busy()) return;
    const proceed = afterSave.current;
    void store.save.run().then((saved) => {
      setSaveAttempted(!saved);
      if (!saved) return;
      setImpactOpen(false);
      if (proceed === null || afterSave.current !== proceed) return;
      afterSave.current = navigationContinuation.current = null;
      setDiscardIntent(null);
      proceed();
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
  const activeTabVisible = navigationSections.some(section => section.id === activeSection);
  const navigationTabStop = activeTabVisible ? activeSection : navigationSections[0]?.id;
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
        widthClassName="settings-dialog"
        testId="settings-modal"
        initialFocusRef={activeNavigationRef}
        returnFocusSelector='[data-testid="activity-settings"]'
        // Settings owns its navigation rail and content scroll area.
        bodyPadding="none"
      >
        <div className="settings-layout">
          <div ref={listRef} className={compactNavigation ? 'settings-compact-navigation' : 'settings-navigation'}
            aria-label="设置分区" data-testid={compactNavigation ? undefined : 'settings-sections'}>
            <label className="settings-search">
              <DesktopIcon glyph={Search} />
              <input type="search" value={searchQuery} onChange={event => setSearchQuery(event.target.value)}
                placeholder="搜索设置" aria-label="搜索设置" data-testid="settings-search" />
            </label>
            {compactNavigation ? null : (
              <nav aria-label="设置领域" className="settings-domains">
                {SETTINGS_DOMAINS.map(domain => (
                  <button key={domain.id} type="button" disabled={busy} data-testid={`settings-domain-${domain.id}`}
                    aria-pressed={activeDomain === domain.id} onClick={() => {
                      setSearchQuery('');
                      const first = domain.sectionIds[0];
                      if (first !== undefined) selectSection(first);
                    }}>
                    {domain.label}
                  </button>
                ))}
              </nav>
            )}
            <div className={compactNavigation ? 'settings-navigation-pills' : 'settings-subsections'}
              role="tablist" aria-label="设置分区" aria-orientation={compactNavigation ? 'horizontal' : 'vertical'}
              data-testid={compactNavigation ? 'settings-section-pills' : undefined} onKeyDown={onListKeyDown}>
              {navigationSections.map(section => {
                const selected = section.id === activeSection;
                const changed = store.dirtySections.has(section.id);
                const Icon = SECTION_ICONS[section.id];
                return (
                  <button type="button" role="tab" key={section.id} id={`settings-tab-${section.id}`}
                    ref={selected ? activeNavigationRef : undefined}
                    aria-selected={selected} aria-controls={`settings-panel-${section.id}`}
                    data-section={section.id} data-dirty={changed} data-testid={`settings-section-${section.id}`}
                    title={changed ? '有未保存的修改' : undefined}
                    tabIndex={navigationTabStop === section.id ? 0 : -1} disabled={busy}
                    onClick={() => selectSection(section.id)}>
                    {selected ? <SelectionIndicator layoutId={selectionId} testId="settings-selection-indicator"
                      className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]" /> : null}
                    {compactNavigation ? null : <DesktopIcon glyph={Icon} />}
                    {section.label}
                    {changed ? <>
                      <span aria-hidden="true" className="settings-dirty-dot" data-testid={`settings-dirty-dot-${section.id}`} />
                      <span className="sr-only">（有未保存的修改）</span>
                    </> : null}
                  </button>
                );
              })}
            </div>
            {navigationSections.length === 0 ? <p role="status" className="text-ink-muted"
              data-testid="settings-search-empty">没有匹配的设置</p> : null}
          </div>

          <div className="settings-content">
            <FlowMotion change={JSON.stringify([store.save.error, saveAttempted ? issueEntries.map(({issue}) => `${issue.path}:${issue.message}`) : null])}>
            {store.save.error === null ? null : (
              <p
                role="alert"
                data-testid="settings-save-error"
                className="mt-2 flex items-start gap-2 px-2 py-2 text-[var(--st-bad)] text-[length:var(--font-meta-size)]"
              >
                <ErrorMotion inline errorId={store.save.error}>
                  <DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" />
                  <span className="min-w-0">{store.save.error}</span>
                </ErrorMotion>
              </p>
            )}

            {saveAttempted && issueEntries.length > 0 ? (
              <ErrorMotion errorId={issueEntries.map(({issue}) => `${issue.path}:${issue.message}`).join('\n')} contentClassName="min-w-0">
              <ul
                role="alert"
                data-testid="settings-field-issues"
                className="mt-2 flex flex-col gap-1 px-2 py-2"
              >
                {issueEntries.map(({ issue, section }) => (
                  <li
                    key={`${issue.path}:${issue.message}`}
                    className="flex items-start gap-2 text-[var(--st-warn)] text-[length:var(--font-meta-size)]"
                  >
                    <DesktopIcon glyph={AlertTriangle} className="ui-icon-first-line" />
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
            </FlowMotion>
            <div ref={contentRef} className="settings-form-slot">
              <div
                key={activeSection}
                ref={panelRef}
                role="tabpanel"
                id={`settings-panel-${activeSection}`}
                aria-labelledby={activeTabVisible ? `settings-tab-${activeSection}` : undefined}
                aria-label={compactNavigation || !activeTabVisible ? SETTINGS_SECTIONS.find((section) => section.id === activeSection)?.label : undefined}
                tabIndex={-1}
                className="settings-form-scroll ui-scroll-region"
                data-testid="settings-panel"
              >
                <div className="settings-form-content">{renderPanel(activeSection, store, props)}</div>
              </div>
            </div>

            <StickySaveBar dirtyCount={dirtyCount} savedAt={store.savedAt} highImpactCount={impacts.length} busy={busy} saving={store.save.pending} transientDirty={transientDirty}
              onDiscard={() => setDiscardIntent('reset')} onSave={requestSave} />
          </div>
        </div>

        <ConfirmDialog
          open={discardIntent !== null && !impactOpen}
          title={discardIntent === 'reset' || transientDirty ? '放弃未保存的设置？' : '保存设置修改？'}
          message={transientDirty
            ? `${editorGuard.labels.join('、')}尚未保存${dirty ? `，另有 ${dirtyCount} 项设置修改` : ''}。放弃后需要重新填写。`
            : `有 ${dirtyCount} 项设置尚未保存。`}
          confirmLabel="放弃修改"
          cancelLabel="继续编辑"
          tone="destructive"
          testId="settings-discard"
          saving={store.save.pending}
          error={store.save.error}
          onSave={dirty && !transientDirty && discardIntent !== 'reset' && !store.issues.length ? () => {
            if (store.save.isPending() || editorGuard.busy()) return;
            afterSave.current = discardIntent === 'close' ? () => setCloseAfterCommit(true) : navigationContinuation.current;
            requestSave();
          } : undefined}
          confirmDisabled={busy}
          onCancel={() => {
            if (discardIntent === 'navigate') cancelNavigation();
            setDiscardIntent(null);
            afterSave.current = navigationContinuation.current = null;
          }}
          onConfirm={() => {
            if (store.save.isPending() || editorGuard.busy()) return;
            const resume = navigationContinuation.current;
            afterSave.current = navigationContinuation.current = null;
            setDiscardIntent(null);
            store.discard();
            editorGuard.discard();
            setSaveAttempted(false);
            if (discardIntent === 'close') {
              setCloseAfterCommit(true);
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
          onCancel={() => {afterSave.current = null; setImpactOpen(false);}}
          onConfirm={persist}
        />
      </ModalShell>
    </SettingsEditorGuardContext.Provider>
  );
}
