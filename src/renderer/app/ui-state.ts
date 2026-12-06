/**
 * The only module in the renderer allowed to touch `localStorage`.
 *
 * Allowed keys are UI layout preferences and nothing else. Product data —
 * projects, literature, sessions, settings, secrets, indexes, tasks — must come
 * from the backend over IPC. Adding a key here requires an ADR amendment.
 *
 * Every key is prefixed `roc.ui.`. Reads are defensive: a malformed or
 * unavailable store degrades to the default rather than throwing.
 */

export const UI_STATE_PREFIX = 'roc.ui.';

export const uiStateKeys = {
  workspaceLayouts: `${UI_STATE_PREFIX}workspace.layouts`,
  sidebarWidth: `${UI_STATE_PREFIX}sidebar.width`,
  sidebarCollapsed: `${UI_STATE_PREFIX}sidebar.collapsed`,
  assistantWidth: `${UI_STATE_PREFIX}assistant.width`,
  contentPreferences: `${UI_STATE_PREFIX}content.preferences`,
  themeOverride: `${UI_STATE_PREFIX}theme.override`,
  /** Local-only pinning. Not product data; the backend has no star field (B1). */
  projectView: `${UI_STATE_PREFIX}project.view`,
  recentProjectIds: `${UI_STATE_PREFIX}project.recent`,
  starredProjectIds: `${UI_STATE_PREFIX}project.starred`,
  /** Per-project file-tree expansion, bucketed by project id. */
  fileTreeExpanded: `${UI_STATE_PREFIX}files.expanded`,
  /** Last viewed memory category; never stores memory content. */
  memoryCategory: `${UI_STATE_PREFIX}memory.category`,
  /** Last settings navigation section; never stores settings values or drafts. */
  settingsSection: `${UI_STATE_PREFIX}settings.section`,
  /** Versioned visibility preference; never records completion of project work. */
  onboardingDismissed: `${UI_STATE_PREFIX}onboarding.dismissed`
} as const satisfies Readonly<Record<string, `${typeof UI_STATE_PREFIX}${string}`>>;

export type UiStateKey = (typeof uiStateKeys)[keyof typeof uiStateKeys];

export type ThemeOverride = 'system' | 'light' | 'dark';

/*
 * Deliberately NOT stored here:
 *
 *   canvas tab  — the current view is `?view=` in the URL
 *   assistant   — open/closed is `?assistant=1` in the URL
 *
 * A second copy would let the two disagree after a reload, so the URL wins and
 * neither key exists under `roc.ui.*`.
 */

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // Sandboxed or blocked storage: UI preferences simply do not persist.
    return null;
  }
}

function readRaw(key: UiStateKey): string | null {
  const store = storage();
  if (store === null) {
    return null;
  }
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: UiStateKey, value: string | null): void {
  const store = storage();
  if (store === null) {
    return;
  }
  try {
    if (value === null) {
      store.removeItem(key);
      return;
    }
    store.setItem(key, value);
  } catch {
    // Quota or permission failure: preferences are best-effort.
  }
}

function readNumber(key: UiStateKey): number | null {
  const raw = readRaw(key);
  if (raw === null) {
    return null;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function clampi(value: number, min: number, max: number): number {
  if (max < min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

function readBoolean(key: UiStateKey, fallback: boolean): boolean {
  const raw = readRaw(key);
  if (raw === null) {
    return fallback;
  }
  return raw === '1' || raw === 'true';
}

function readStringList(key: UiStateKey): string[] {
  const raw = readRaw(key);
  if (raw === null) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    return [];
  }
}

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export const SIDEBAR_WIDTH = { min: 200, max: 340, default: 232 } as const;
export const ASSISTANT_WIDTH = { min: 280, max: 520, default: 344 } as const;

function readSidebarWidth(): number {
  const value = readNumber(uiStateKeys.sidebarWidth);
  return value === null ? SIDEBAR_WIDTH.default : clampi(value, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max);
}

function readSidebarCollapsed(): boolean {
  return readBoolean(uiStateKeys.sidebarCollapsed, false);
}

export function readMemoryCategory(): string | null {
  const raw = readRaw(uiStateKeys.memoryCategory);
  return raw !== null && /^(global:(user|agents|memory)|workspace:(agents|memory))$/u.test(raw) ? raw : null;
}

export function writeMemoryCategory(category: string): void {
  if (/^(global:(user|agents|memory)|workspace:(agents|memory))$/u.test(category)) {
    writeRaw(uiStateKeys.memoryCategory, category);
  }
}

export function readSettingsSection(): string | null {
  return readRaw(uiStateKeys.settingsSection);
}

export function writeSettingsSection(section: string): void {
  writeRaw(uiStateKeys.settingsSection, section);
}

export function readOnboardingDismissed(): boolean {
  return readRaw(uiStateKeys.onboardingDismissed) === 'v1';
}

export function dismissOnboarding(): void {
  writeRaw(uiStateKeys.onboardingDismissed, 'v1');
}

function readAssistantWidth(): number {
  const value = readNumber(uiStateKeys.assistantWidth);
  return value === null ? ASSISTANT_WIDTH.default : Math.max(value, ASSISTANT_WIDTH.min);
}

export type WorkspaceLayoutPreference = {sidebarWidth: number; assistantWidth: number; collapsed: boolean};
export type WorkspaceLayoutMode = 'research' | 'writing' | 'review';
export function defaultWorkspaceLayout(mode: WorkspaceLayoutMode): WorkspaceLayoutPreference {
  return {sidebarWidth: SIDEBAR_WIDTH.default, assistantWidth: ASSISTANT_WIDTH.default, collapsed: mode !== 'research'};
}
function normalizeWorkspaceLayout(value: unknown, mode: WorkspaceLayoutMode): WorkspaceLayoutPreference {
  const fallback = defaultWorkspaceLayout(mode);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return fallback;
  const record = value as Record<string, unknown>;
  return {
    sidebarWidth: typeof record.sidebarWidth === 'number' && Number.isFinite(record.sidebarWidth)
      ? clampi(record.sidebarWidth, SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max) : fallback.sidebarWidth,
    assistantWidth: typeof record.assistantWidth === 'number' && Number.isFinite(record.assistantWidth)
      ? clampi(record.assistantWidth, ASSISTANT_WIDTH.min, ASSISTANT_WIDTH.max) : fallback.assistantWidth,
    collapsed: typeof record.collapsed === 'boolean' ? record.collapsed : fallback.collapsed
  };
}
function layoutRecords(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readRaw(uiStateKeys.workspaceLayouts) ?? '{}');
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {return {};}
}
export function readWorkspaceLayout(projectId: string | null, mode: WorkspaceLayoutMode): WorkspaceLayoutPreference {
  const value = layoutRecords()[JSON.stringify([projectId, mode])];
  if (value === undefined) return {
    sidebarWidth: readSidebarWidth(),
    assistantWidth: clampi(readAssistantWidth(), ASSISTANT_WIDTH.min, ASSISTANT_WIDTH.max),
    collapsed: mode === 'research' ? readSidebarCollapsed() : true
  };
  return normalizeWorkspaceLayout(value, mode);
}
/** Bounded presentation preferences, never object content or a second copy of the route. */
export function writeWorkspaceLayout(projectId: string | null, mode: WorkspaceLayoutMode, value: WorkspaceLayoutPreference): void {
  const key = JSON.stringify([projectId, mode]);
  const entries = Object.entries(layoutRecords()).filter(([id]) => id !== key).slice(-59);
  writeRaw(uiStateKeys.workspaceLayouts, JSON.stringify(Object.fromEntries([...entries, [key, normalizeWorkspaceLayout(value, mode)]])));
}

/* ------------------------------------------------------------------ */
/* Project highlight / pinning                                         */
/* ------------------------------------------------------------------ */

export function readStarredProjectIds(): string[] {
  return readStringList(uiStateKeys.starredProjectIds);
}

export function writeStarredProjectIds(ids: readonly string[]): void {
  writeRaw(uiStateKeys.starredProjectIds, JSON.stringify([...new Set(ids)]));
}

/* ------------------------------------------------------------------ */
/* Theme override                                                      */
/* ------------------------------------------------------------------ */

export function readThemeOverride(): ThemeOverride {
  const raw = readRaw(uiStateKeys.themeOverride);
  if (raw === 'light' || raw === 'dark') {
    return raw;
  }
  return 'system';
}

export function writeThemeOverride(override: ThemeOverride): void {
  writeRaw(uiStateKeys.themeOverride, override);
}

/* ------------------------------------------------------------------ */
/* File-tree expansion                                                 */
/* ------------------------------------------------------------------ */

export function readFileTreeExpanded(projectId: string | null): string[] {
  if (projectId === null) {
    return [];
  }
  const raw = readRaw(uiStateKeys.fileTreeExpanded);
  if (raw === null) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return [];
    }
    const bucket = (parsed as Record<string, unknown>)[projectId];
    if (!Array.isArray(bucket)) {
      return [];
    }
    return bucket.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    return [];
  }
}

export function writeFileTreeExpanded(projectId: string, paths: readonly string[]): void {
  if (projectId.trim().length === 0) {
    return;
  }
  const raw = readRaw(uiStateKeys.fileTreeExpanded);
  let record: Record<string, string[]> = {};
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        record = parsed as Record<string, string[]>;
      }
    } catch {
      record = {};
    }
  }
  record[projectId] = [...new Set(paths)];
  writeRaw(uiStateKeys.fileTreeExpanded, JSON.stringify(record));
}

/**
 * Removes every `roc.ui.*` key, returning the ones that existed.
 *
 * Backs 「重置本地界面偏好」 in the settings centre (P8): the only thing this module owns is
 * UI layout state, so it is the only thing the reset may touch. It deliberately does not
 * delete anything else from `localStorage` — that would be the compatibility layer this
 * migration forbids.
 */
export function clearUiState(): string[] {
  const store = storage();
  if (store === null) {
    return [];
  }
  const removed: string[] = [];
  try {
    // Collect first, then remove: deleting while iterating by index shifts the following
    // entries, and collecting forward keeps the returned order the storage order.
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && key.startsWith(UI_STATE_PREFIX)) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      store.removeItem(key);
      removed.push(key);
    }
  } catch {
    return removed;
  }
  return removed;
}

/** Presentation preferences only; recent ids record real successful project visits. */
export type ProjectView = 'cards' | 'list';
export function readProjectView(): ProjectView {
  return readRaw(uiStateKeys.projectView) === 'list' ? 'list' : 'cards';
}
export function writeProjectView(view: ProjectView): void {
  writeRaw(uiStateKeys.projectView, view);
}
export function readRecentProjectIds(): string[] {
  return readStringList(uiStateKeys.recentProjectIds).slice(0, 12);
}
export function recordProjectVisit(id: string): void {
  writeRaw(uiStateKeys.recentProjectIds, JSON.stringify([id, ...readRecentProjectIds().filter(value => value !== id)].slice(0, 12)));
}

export type ContentPreferences = {
  density: 'compact' | 'comfortable';
  readSize: 14 | 16;
  codeSize: 12 | 13 | 14;
};
export const CONTENT_PREFERENCES_CHANGED = 'roc:content-preferences-changed';
export function readContentPreferences(): ContentPreferences {
  const fallback: ContentPreferences = { density: 'comfortable', readSize: 16, codeSize: 12 };
  const raw = readRaw(uiStateKeys.contentPreferences);
  if (raw === null) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== 'object') return fallback;
    const input = parsed as Record<string, unknown>;
    return {
      density: input.density === 'compact' ? 'compact' : 'comfortable',
      readSize: input.readSize === 14 ? 14 : 16,
      codeSize: input.codeSize === 13 || input.codeSize === 14 ? input.codeSize : 12
    };
  } catch {
    return fallback;
  }
}
export function writeContentPreferences(preferences: ContentPreferences): void {
  writeRaw(uiStateKeys.contentPreferences, JSON.stringify(preferences));
  window.dispatchEvent(new Event(CONTENT_PREFERENCES_CHANGED));
}
