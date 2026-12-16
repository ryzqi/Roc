/**
 * 多视口 UI 布局审查（Playwright + Electron）。
 *
 * 先用 `pnpm build` 产出 `dist/main/index.js`（或先 `package:mac` 用已打包的 .app），
 * 目标选择逻辑见 `tests/smoke/lib/smoke-target.mjs`：优先已打包应用，其次 dist。
 * 结果写入 `.artifacts/layout-audit/`（JSON + 各视口截图）。
 *
 * P10 重写：旧版驱动的是旧壳的 `research-app-shell` / `settings-gear` 等 testid，
 * 旧壳已在切换提交里删除。这里改成新壳的三个真实状态（门户 / 项目画布 + 助手 / 设置），
 * 覆盖深浅主题、列/抽屉断点、窄窗口、任务抽屉与键盘焦点。
 */
import { _electron as electron, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { auditLayout, writeLayoutAudit } from '../tests/smoke/lib/electron-smoke-layout-audit.mjs';
import { waitForAppReady } from '../tests/smoke/lib/assertions.mjs';
import { createSmokePaths, seedSmokeSkillSource, seedSmokeWorkspace, startSmokeProvider } from '../tests/smoke/lib/fixtures.mjs';

const artifactDir = resolve(process.env.ROC_UI_AUDIT_DIR ?? '.artifacts/layout-audit');
mkdirSync(artifactDir, { recursive: true });
process.env.ROC_UI_AUDIT_DIR = artifactDir;

const { resolveSmokeTarget } = await import('../tests/smoke/lib/smoke-target.mjs');
// 默认量 `dist`：布局审查是源码级检查，`release/` 里可能是**上一次**打包的产物（切壳前就是这种坑）。
// 想看打包形态就显式 `ROC_SMOKE_TARGET=packaged pnpm audit:layout`。
const smokeTarget = resolveSmokeTarget({ env: { ...process.env, ROC_SMOKE_TARGET: process.env.ROC_SMOKE_TARGET ?? 'dist' } });
const { dataRoot, workspaceRoot, skillSourceRoot, remoteRoot } = await createSmokePaths();

let app;
let viewportCdp;
let smokeProvider;
const audits = [];
const geometryProblems = [];
const clipSource = readFileSync('scripts/ui-audit/clip-audit.js', 'utf8');
let failure = null;
let nativeMinimum;
let currentTheme;
let importedSkill = false;
let controlsChecked = 0;
let nativeZoomFactor = null;
const smokeApiKey = 'smoke-test-key';

const VIEWPORTS = [
  { id: 'wide', width: 1440, height: 900 },
  { id: 'desktop', width: 1280, height: 820 },
  { id: 'balanced-edge', width: 1100, height: 820 },
  { id: 'drawers-edge', width: 1099, height: 820 },
  { id: 'native-minimum', width: 880, height: 640 },
  { id: 'narrow', width: 720, height: 760 },
  { id: 'small', width: 380, height: 760 },
  { id: 'short', width: 1200, height: 540 }
];
const requestedViewports = process.env.ROC_UI_AUDIT_VIEWPORTS?.split(',');
if (requestedViewports) {
  assert.ok(requestedViewports.length > 0 && requestedViewports.every(id => VIEWPORTS.some(viewport => viewport.id === id)),
    'ROC_UI_AUDIT_VIEWPORTS must contain known viewport IDs');
}
const selectedViewports = requestedViewports ? VIEWPORTS.filter(viewport => requestedViewports.includes(viewport.id)) : VIEWPORTS;

const SETTINGS_SECTIONS = {
  general: ['app'],
  models: ['models', 'default-model'],
  research: ['literature', 'rag', 'memory', 'tasks'],
  security: ['guardrail', 'sandbox', 'authorization'],
  advanced: ['backup', 'pilot', 'hooks']
};

async function capture(page, id, nativeWindow = null) {
  // Ignore continuous activity indicators, but wait for entry and hover motion.
  await page.waitForFunction(() =>
    document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().iterations))
      .every(animation => animation.playState !== 'running') &&
    [...document.querySelectorAll('[data-overlay-kind] [data-testid$="-panel"]')]
      .every(panel => Number(getComputedStyle(panel).opacity) === 1));
  const audit = await auditLayout(page, `${currentTheme}-${id}`);
  if (nativeWindow !== null) {
    const native = await nativeWindow.evaluate(window => ({factor: window.webContents.getZoomFactor(), size: window.getContentSize()}));
    assert.ok(Math.abs(native.factor - nativeZoomFactor) < 1e-8, 'native zoom remains applied');
    assert.ok(Math.abs(audit.viewport.width - native.size[0] / native.factor) <= 1 &&
      Math.abs(audit.viewport.height - native.size[1] / native.factor) <= 1, 'captured CSS viewport matches native zoom');
    // CDP screenshots can crop an Electron page at native zoom. Capture the
    // complete visible native surface for visual inspection instead.
    const png = await nativeWindow.evaluate(async window => {
      const bitmap = await window.capturePage(undefined, {stayHidden: true, stayAwake: true});
      return bitmap.toPNG({scaleFactor: Math.max(...bitmap.getScaleFactors())}).toString('base64');
    });
    writeFileSync(resolve(artifactDir, `${currentTheme}-${id}.png`), Buffer.from(png, 'base64'));
  }
  audit.clip = await page.evaluate(`(${clipSource})({viewport: true})`);
  audit.theme = currentTheme;
  audit.reducedMotion = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  audit.viewportEmulated = nativeZoomFactor === null;
  if (nativeZoomFactor !== null) audit.nativeZoomFactor = nativeZoomFactor;
  audit.belowNativeMinimum = audit.viewport.width < nativeMinimum[0];
  audits.push(audit);
  const problems = [
    ...audit.viewportOverflow,
    ...audit.fontSizeViolations,
    ...audit.smallTargets,
    ...(audit.clip.cut === 0 ? [] : [audit.clip])
  ];
  if (problems.length > 0) {
    geometryProblems.push(audit.label);
    console.error(`[layout] ${audit.label}: ${JSON.stringify(problems)}`);
  } else {
    console.log(`[layout] ${audit.label}: passed`);
  }
  return audit;
}

async function navigate(page, search) {
  await page.evaluate((next) => {
    let url;
    try {
      url = new URL(window.location.href);
    } catch {
      return;
    }
    url.search = next;
    window.history.pushState({}, '', url);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, search);
}

async function auditWritingBrowser(page, id, nativeWindow = null) {
  const browseFiles = page.getByTestId('writing-browse-files');
  const writingBrowser = page.getByTestId('writing-file-browser');
  await browseFiles.click();
  await writingBrowser.getByTestId('file-tree-row-00-overview.txt').waitFor({state: 'visible'});
  await capture(page, `writing-browser-${id}`, nativeWindow);
  await page.keyboard.press('Escape');
  await expect(writingBrowser).toBeHidden();
  await expect(browseFiles).toBeFocused();
  await page.getByTestId('writing-new-file').click();
  await expect(writingBrowser.getByTestId('file-create-name')).toBeFocused();
  await assertFormLayout(writingBrowser);
  await assertControlVisible(writingBrowser.getByTestId('file-create-submit'));
  await capture(page, `writing-create-${id}`, nativeWindow);
  await page.keyboard.press('Escape');
  await expect(writingBrowser).toBeHidden();
}

async function selectDestination(page, view) {
  const destination = view === 'discover' ? 'overview' : 'library';
  await page.getByTestId(`activity-nav-${destination}`).click();
  if (destination !== view) await page.getByTestId(`canvas-view-${view}`).click();
  await page.getByTestId('sidebar-drawer').waitFor({state: 'detached'});
  await page.waitForFunction(destination =>
    document.querySelector('[data-testid="literature-hub"]')?.getAttribute('data-workspace') === destination, view);
}

// The active list owns import. The hub exposes its fallback only when neither
// the shell context nor the reader's local list is visible.
async function literatureImportControl(page) {
  const control = page.locator('[data-testid="literature-hub-import"]:visible, [data-testid="literature-import-open"]:visible');
  await control.waitFor({ state: 'visible' });
  assert.equal(await control.count(), 1, 'library exposes exactly one visible import action');
  return control;
}

async function assertControlVisible(control) {
  // Native handoff snapshots briefly own painting after the target DOM commits.
  // Audit the live controls after that bounded handoff, including at native zoom.
  await control.page().waitForFunction(() => !document.querySelector('[data-content-handoff]'),
    undefined, {timeout: 1000});
  // Native textarea focus only reveals its caret. Scroll the full control into
  // view first, as a user can, then measure its focus outline against each pane.
  await control.scrollIntoViewIfNeeded();
  await control.focus();
  const clipped = await control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const ring = style.outlineStyle === 'none' ? 0 : Math.max(0,
      parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
    const cuts = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const css = getComputedStyle(parent);
      const box = parent.getBoundingClientRect();
      const left = box.left + parent.clientLeft;
      const top = box.top + parent.clientTop;
      if (/(hidden|auto|scroll|clip)/u.test(css.overflowX) &&
        (rect.left - ring < left - 1 || rect.right + ring > left + parent.clientWidth + 1)) {
        cuts.push({axis: 'x', parent: parent.dataset.testid ?? parent.className,
          control: [rect.left - ring, rect.right + ring], boundary: [left, left + parent.clientWidth]});
      }
      if (/(hidden|auto|scroll|clip)/u.test(css.overflowY) &&
        (rect.top - ring < top - 1 || rect.bottom + ring > top + parent.clientHeight + 1)) {
        cuts.push({axis: 'y', parent: parent.dataset.testid ?? parent.className,
          control: [rect.top - ring, rect.bottom + ring], boundary: [top, top + parent.clientHeight]});
      }
    }
    return cuts;
  });
  assert.deepEqual(clipped, [], `${await control.getAttribute('data-testid')}: control and focus ring stay visible`);
  // Focus scrolling briefly paints macOS overlay scrollbars over the control's
  // bottom edge. Keep all five hit points, allowing that transient UI to fade.
  await expect.poll(() => control.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const insetX = Math.min(4, rect.width / 4);
    const insetY = Math.min(4, rect.height / 4);
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    return [[x, y], [x, rect.top + insetY], [x, rect.bottom - insetY],
      [rect.left + insetX, y], [rect.right - insetX, y]].flatMap(([left, top]) => {
      const hit = document.elementFromPoint(left, top);
      return hit !== null && element.contains(hit) ? [] : [{
        point: [left, top], covering: hit?.getAttribute('data-testid') ?? hit?.className ?? null
      }];
    });
  }), {timeout: 2000, message: `${await control.getAttribute('data-testid')}: control is not covered by another surface`}).toEqual([]);
  controlsChecked += 1;
}

async function assertFormLayout(panel) {
  const width = await panel.evaluate(element => ({client: element.clientWidth, scroll: element.scrollWidth}));
  assert.ok(width.scroll <= width.client + 1, `${await panel.getAttribute('data-testid')}: no horizontal form overflow (${JSON.stringify(width)})`);
  // ChoiceField keeps an aria-hidden input for native form validity. Its real
  // interaction targets are the menu trigger or individual segmented radios.
  const controls = panel.locator(':is(input:not([aria-hidden="true"]), select, textarea, button.ui-select-trigger, button[role="radio"]):visible:not(:disabled)');
  for (const control of await controls.all()) await assertControlVisible(control);
}

async function selectSettingsSection(page, section) {
  const domain = Object.keys(SETTINGS_SECTIONS).find(id => SETTINGS_SECTIONS[id].includes(section));
  assert.ok(domain, `settings section ${section} has a domain`);
  const compact = page.getByTestId('settings-section-pills');
  if (await compact.isVisible()) {
    const sectionButton = page.getByTestId(`settings-section-${section}`);
    await assertControlVisible(sectionButton);
    if (nativeZoomFactor === null) await sectionButton.click();
    else await sectionButton.press('Enter');
  } else {
    const domainButton = page.getByTestId(`settings-domain-${domain}`);
    if (await domainButton.getAttribute('aria-pressed') !== 'true') {
      if (nativeZoomFactor === null) await domainButton.click();
      else {await assertControlVisible(domainButton); await domainButton.press('Enter');}
    }
    const sectionButton = page.getByTestId(`settings-section-${section}`);
    await assertControlVisible(sectionButton);
    // Native zoom and CDP pointer coordinates differ. Keep the five-point CSS
    // hit test above and exercise actual keyboard activation at this scale.
    if (nativeZoomFactor === null) await sectionButton.click();
    else await sectionButton.press('Enter');
  }
  await page.waitForFunction(section =>
    document.querySelector('[data-testid="settings-panel"]')?.id === `settings-panel-${section}`, section);
}

try {
  seedSmokeWorkspace(workspaceRoot, remoteRoot);
  seedSmokeSkillSource(skillSourceRoot);
  smokeProvider = await startSmokeProvider({});
  app = await electron.launch({
    executablePath: smokeTarget.executablePath,
    args: [`--user-data-dir=${dataRoot}/chromium`, ...smokeTarget.launchArgs],
    env: {
      ...process.env,
      ROC_SMOKE: '1',
      ROC_DATA_ROOT: dataRoot,
      ROC_SMOKE_API_KEY: smokeApiKey
    }
  });
  const page = await app.firstWindow();
  viewportCdp = await page.context().newCDPSession(page);
  const emulateViewport = async ({width, height}) => {
    // Own every metrics override in this session so native zoom can clear it.
    // Match Playwright's desktop viewport defaults without its separate session.
    await viewportCdp.send('Emulation.setDeviceMetricsOverride', {
      width, height, screenWidth: width, screenHeight: height,
      deviceScaleFactor: 1, mobile: false,
      screenOrientation: {angle: 0, type: 'landscapePrimary'},
      dontSetVisibleSize: false
    });
  };
  const browserWindow = await app.browserWindow(page);
  nativeMinimum = await browserWindow.evaluate(window => window.getMinimumSize());
  // Preserve the product minimum. Emulate renderer viewports below it so native
  // display corrections cannot race a test-only window minimum override.
  await page.emulateMedia({reducedMotion: 'reduce'});
  page.on('console', (message) => {
    if (message.type() === 'error') {
      console.error('[renderer]', message.text());
    }
  });
  page.on('pageerror', (error) => console.error('[renderer:pageerror]', error.message));
  await waitForAppReady(page, 'layout-audit', artifactDir);
  // 冷启动落门户（没有项目时不渲染左栏），所以先等门户容器。
  await page.getByTestId('portal-empty').waitFor();
  currentTheme = 'light';
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await capture(page, 'portal-empty');

  // 种一个项目：门户卡网格要有卡才能审查「门户」这一态。
  const project = await page.evaluate(async ({ workspacePath, endpoint, apiKey }) => {
    const unwrap = (result) => {
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.data;
    };
    // Exercise the populated model editor and its nested picker with isolated
    // local data. A fresh profile has no provider, so it only renders empty state.
    const providerId = 'layout-audit-provider';
    const modelId = 'layout-audit-model';
    const current = unwrap(await window.roc.settings.get());
    unwrap(await window.roc.settings.save({
      settings: current.settings,
      providers: [...current.providers, {
        id: providerId,
        name: 'Layout Audit Provider',
        type: 'openai_compatible',
        endpoint,
        credentialRef: `secret:${providerId}`,
        enabled: true,
        models: [{
          id: modelId,
          displayName: 'Layout Audit Model',
          enabled: true,
          supportsStreaming: true,
          supportsToolCalls: true,
          supportsImages: false
        }]
      }],
      defaultModelId: `${providerId}:${modelId}`,
      permissions: current.permissions
    }));
    unwrap(await window.roc.settings.setProviderSecret({
      providerId, plaintext: apiKey
    }));
    // Fresh profiles have no MCP services. Seed a disabled local fixture before
    // management mounts so the action menu and its focus behavior are exercised.
    unwrap(await window.roc.mcp.upsertServer({
      id: 'layout-audit-mcp',
      name: '布局审查服务',
      enabled: false,
      transport: 'stdio',
      riskLevel: 'low',
      command: 'node',
      allowedTools: []
    }));
    unwrap(await window.roc.workspace.select({ path: workspacePath }));
    // capability 是 `research.projects.create`，preload 方法名是 `research.createProject`。
    return unwrap(
      await window.roc.research.createProject({
        title: '布局审查项目',
        description: 'layout audit',
        workspacePath
      })
    );
  }, { workspacePath: workspaceRoot, endpoint: smokeProvider.endpoint, apiKey: smokeApiKey });

  // 门户列表在挂载时读一次，所以经 IPC 建完项目要重载页面才会出现新卡片。
  await page.reload();
  await waitForAppReady(page, 'layout-audit-after-seed', artifactDir);
  await page.waitForSelector(`[data-testid="portal-card-${project.id}"]`, { timeout: 20_000 });
  await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view', 'list');
  await expect(page.getByRole('group', {name: '项目显示方式'})).toHaveCount(0);
  await capture(page, 'portal-single');

  // View switching belongs to a collection. Keep the single-project capture,
  // then add a second isolated workspace so card/list assertions stay meaningful.
  const secondWorkspace = resolve(dataRoot, 'second-workspace');
  mkdirSync(secondWorkspace, {recursive: true});
  await page.evaluate(async workspacePath => {
    const result = await window.roc.research.createProject({
      title: '文献综述', description: '整理研究问题与文献证据', workspacePath
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  }, secondWorkspace);
  await page.reload();
  await waitForAppReady(page, 'layout-audit-after-collection-seed', artifactDir);
  await expect(page.getByTestId('portal-view-cards')).toBeVisible();

  const projectQuery = `page=research&project=${project.id}`;

  // Native zoom must run before any CDP metrics emulation. Clearing the later
  // override does not reliably restore Chromium's native viewport in this window.
  try {
    await viewportCdp.send('Emulation.clearDeviceMetricsOverride');
    await browserWindow.evaluate(window => window.setContentSize(1440, 900));
    const applyNativeZoom = async factor => {
      await browserWindow.evaluate((window, zoom) => window.webContents.setZoomFactor(zoom), factor);
      let metrics;
      try {
        await expect.poll(async () => {
          const [native, renderer] = await Promise.all([
            browserWindow.evaluate(window => ({factor: window.webContents.getZoomFactor(), size: window.getContentSize()})),
            page.evaluate(() => ({width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
              visual: {width: visualViewport.width, height: visualViewport.height, scale: visualViewport.scale}}))
          ]);
          metrics = {native, renderer};
          return Math.abs(native.factor - factor) < 1e-8 &&
            Math.abs(renderer.width - native.size[0] / factor) <= 1 &&
            Math.abs(renderer.height - native.size[1] / factor) <= 1;
        }, {timeout: 10_000, message: 'native factor and viewport settle together'}).toBe(true);
      } catch (error) {
        throw new Error(`Native zoom ${factor} did not settle: ${JSON.stringify(metrics)}`, {cause: error});
      }
    };
    await applyNativeZoom(1);
    for (const theme of ['light', 'dark']) {
      currentTheme = theme;
      await page.evaluate(value => {document.documentElement.dataset.theme = value;}, theme);
      for (const factor of [1.25, 2, 4]) {
        nativeZoomFactor = factor;
        await navigate(page, `${projectQuery}&view=writing&assistant=0`);
        await page.getByTestId('canvas').waitFor();
        await page.getByTestId('latex-source-editor').locator('.cm-content').waitFor({state: 'visible'});
        await applyNativeZoom(factor);
        await capture(page, `native-zoom-${factor}-canvas`, browserWindow);
        await auditWritingBrowser(page, `native-zoom-${factor}`, browserWindow);
        await navigate(page, `page=settings&project=${project.id}&view=writing&assistant=0`);
        await page.getByTestId('settings-modal-panel').waitFor();
        // A file URL route change can restore Chromium's per-URL zoom. Verify
        // the native factor and CSS dimensions after each actual surface opens.
        await applyNativeZoom(factor);
        await selectSettingsSection(page, 'app');
        await assertFormLayout(page.getByTestId('settings-panel'));
        await capture(page, `native-zoom-${factor}-settings`, browserWindow);
        await page.keyboard.press('Escape');
        await page.getByTestId('settings-modal-panel').waitFor({state: 'detached'});
      }
    }
  } finally {
    await browserWindow.evaluate(window => window.webContents.setZoomFactor(1));
    nativeZoomFactor = null;
  }

  for (const theme of ['light', 'dark']) {
  currentTheme = theme;
  await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
  for (const viewport of selectedViewports) {
    await browserWindow.evaluate((window, size) => {
      const [minWidth, minHeight] = window.getMinimumSize();
      window.setBounds({ ...window.getBounds(), width: Math.max(size.width, minWidth), height: Math.max(size.height, minHeight) });
    }, viewport);
    await emulateViewport(viewport);
    // Exercise the real correction handler: it must preserve native constraints
    // without changing the renderer viewport used for responsive layout checks.
    await app.evaluate(({screen}) => screen.emit('display-metrics-changed', screen.getPrimaryDisplay(), ['workArea']));
    await page.waitForTimeout(150);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('resize'));
    });
    await page.waitForTimeout(120);
    assert.equal(await page.evaluate(() => innerWidth), viewport.width, 'actual renderer width');
    assert.deepEqual(await browserWindow.evaluate(window => window.getMinimumSize()), nativeMinimum);
    assert.ok(await browserWindow.evaluate(window => window.getBounds().width >= window.getMinimumSize()[0]),
      'native minimum remains enforced');

    await navigate(page, 'page=research');
    await page.waitForSelector(`[data-testid="portal-card-${project.id}"]`, { timeout: 15_000 });
    await capture(page, `portal-${viewport.id}`);
    if (['wide', 'small'].includes(viewport.id)) {
      await page.getByTestId('portal-view-list').click();
      const projectSearch = page.getByTestId('portal-search');
      await projectSearch.fill('没有匹配的项目');
      await page.getByTestId('portal-no-match').waitFor();
      await capture(page, `portal-filtered-${viewport.id}`);
      await projectSearch.fill('');
      await page.getByTestId(`portal-card-${project.id}`).waitFor();
      await expect(page.getByTestId('portal-content')).not.toHaveAttribute('data-list-motion', 'active');
      await capture(page, `portal-list-${viewport.id}`);
      await page.getByTestId('portal-view-cards').click();
    }
    await page.getByTestId('portal-new-project').click();
    await page.getByTestId('portal-create-dialog-panel').waitFor();
    await assertFormLayout(page.getByTestId('portal-create-dialog-panel'));
    await assertControlVisible(page.getByTestId('project-form-submit'));
    await capture(page, `project-form-${viewport.id}`);
    await page.getByTestId('project-form-cancel').click();
    await page.getByTestId('portal-create-dialog-panel').waitFor({state: 'detached'});

    await navigate(page, `${projectQuery}&view=overview`);
    await page.getByTestId('overview').waitFor();
    if (!await page.getByTestId('context-help').isVisible()) await page.getByTestId('titlebar-toggle-sidebar').click();
    await page.getByTestId('context-help').click();
    await page.getByTestId('overview-first-steps').waitFor();
    await capture(page, `overview-first-steps-${viewport.id}`);
    await page.getByTestId('overview-first-steps-skip').click();
    await page.getByTestId('overview-first-steps').waitFor({state: 'detached'});
    await capture(page, `overview-${viewport.id}`);

    await navigate(page, `${projectQuery}&view=writing`);
    await page.waitForSelector('[data-testid="canvas"]', { timeout: 15_000 });
    await page.getByTestId('latex-source-editor').locator('.cm-content').waitFor({state: 'visible'});
    await capture(page, `canvas-${viewport.id}`);
    await auditWritingBrowser(page, viewport.id);

    await page.getByTestId('activity-nav-runs').click();
    await page.getByTestId('canvas-task-center').waitFor({state: 'visible'});
    await capture(page, `task-center-${viewport.id}`);
    await page.getByTestId('canvas-task-category-research').click();
    await page.getByTestId('mgmt-research-tasks').getByText('当前项目还没有科研任务。', {exact: true}).waitFor();
    await page.getByTestId('canvas-task-list').waitFor({state: 'visible'});
    assert.equal(await page.getByTestId('canvas-task-detail').innerText(), '', 'clearing a selection releases its task detail');
    await assertControlVisible(page.getByTestId('canvas-task-category-research'));
    await capture(page, `research-tasks-${viewport.id}`);

    const managementOpener = page.getByTestId('titlebar-management');
    await managementOpener.focus();
    await page.keyboard.press('Enter');
    const management = page.getByTestId('management-panel-panel');
    await management.waitFor({state: 'visible'});
    for (const tab of ['memory', 'skills', 'mcp', 'tasks']) {
      await page.getByTestId(`mgmt-tab-${tab}`).click();
      const panel = page.getByTestId(`mgmt-panel-${tab}`);
      await panel.waitFor({state: 'visible'});
      await assertFormLayout(panel);
      await capture(page, `management-${tab}-${viewport.id}`);
      if (tab === 'mcp') {
        const service = panel.getByTestId('mgmt-mcp-server-layout-audit-mcp');
        await service.waitFor({state: 'visible'});
        const more = service.locator('summary[aria-label$="的更多操作"]');
        await more.click();
        const actions = service.locator('details[open] button');
        await expect(actions).toHaveCount(3);
        for (const action of await actions.all()) await assertControlVisible(action);
        await capture(page, `management-mcp-actions-${viewport.id}`);
        await page.keyboard.press('Escape');
        assert.equal(await management.isVisible(), true, 'MCP action Escape keeps management open');
        await expect(service.locator('details[open]')).toHaveCount(0);
        await expect(more).toBeFocused();
        await panel.getByTestId('mgmt-mcp-create').click();
        await panel.getByTestId('mgmt-mcp-custom').click();
        await assertFormLayout(panel.getByTestId('mgmt-mcp-editor'));
        await capture(page, `management-mcp-editor-${viewport.id}`);
        await panel.getByTestId('mgmt-mcp-cancel').click();
      }
      if (tab === 'tasks') {
        await panel.getByTestId('mgmt-task-category-background').click();
        await panel.getByTestId('mgmt-tasks-create').click();
        await assertFormLayout(panel.getByTestId('mgmt-task-editor'));
        await capture(page, `management-task-editor-${viewport.id}`);
        await panel.getByTestId('mgmt-task-editor-cancel').click();
      }
      if (tab === 'skills') {
        if (!importedSkill) {
          await panel.getByTestId('mgmt-skills-import-path').fill(skillSourceRoot);
          await panel.getByTestId('mgmt-skills-import-run').click();
          await panel.getByTestId('mgmt-skills-import-result').waitFor();
          importedSkill = true;
        }
        await panel.locator('[data-testid^="mgmt-skill-select-"]').filter({hasText: 'smoke-skill'}).click();
        const files = page.getByTestId('mgmt-skill-files-panel');
        await files.waitFor();
        await page.getByTestId('mgmt-skill-entry-SKILL.md').click();
        await page.getByTestId('mgmt-skill-preview-markdown').waitFor();
        await assertControlVisible(page.getByTestId('mgmt-skill-preview-close'));
        await capture(page, `skill-files-${viewport.id}`);
        await page.keyboard.press('Escape');
        await files.waitFor({state: 'detached'});
      }
    }
    for (let index = 0; index < 24; index += 1) {
      await page.keyboard.press(index < 12 ? 'Tab' : 'Shift+Tab');
      assert.equal(await management.evaluate(panel => panel.contains(document.activeElement)), true,
        'management drawer traps keyboard focus');
    }
    await capture(page, `tasks-${viewport.id}`);
    await page.keyboard.press('Escape');
    await management.waitFor({state: 'detached'});
    assert.equal(await managementOpener.evaluate(button => button === document.activeElement), true,
      'management drawer returns keyboard focus');

    // Close the ambient sidebar before interacting with the canvas beneath it.
    // Restore it below to audit both drawers together with the assistant.
    const sidebarDrawer = page.getByTestId('sidebar-drawer');
    const sidebarWasOpen = await sidebarDrawer.count() > 0;
    if (sidebarWasOpen) {
      await page.getByTestId('sidebar-drawer-close').click();
      await sidebarDrawer.waitFor({state: 'detached'});
    }
    await navigate(page, `${projectQuery}&view=writing&tool=terminal`);
    await page.getByTestId('terminal-view').waitFor({state: 'visible'});
    await capture(page, `terminal-${viewport.id}`);
    for (const {view, tabs} of [
      {view: 'discover', tabs: ['search', 'radar', 'monitors']},
      {view: 'library', tabs: ['reader', 'notes']},
      {view: 'knowledge', tabs: ['rag', 'wiki', 'graph']}
    ]) {
      await selectDestination(page, view);
      for (const tab of tabs) {
        await page.getByTestId(tab === 'graph' ? 'literature-open-graph' : `literature-subview-${tab}`).click();
        // The active library list can live in the shell sidebar or the canvas.
        // Browsing intentionally keeps the document reader hidden until a paper opens.
        const activePanel = tab === 'reader' ? page.locator('[data-testid="literature-list"]:visible')
          : page.getByTestId(`literature-panel-${tab}`);
        await activePanel.waitFor({state: 'visible'});
        if (view === 'library') await assertControlVisible(await literatureImportControl(page));
        await capture(page, `${view}-${tab}-${viewport.id}`);
      }
    }
    await selectDestination(page, 'library');
    await (await literatureImportControl(page)).click();
    await page.getByTestId('literature-import-dialog-panel').waitFor();
    await page.getByTestId('literature-import-other').click();
    await page.getByTestId('literature-import-tab-manual').click();
    await assertFormLayout(page.getByTestId('literature-import-dialog-panel'));
    await capture(page, `literature-import-${viewport.id}`);
    await page.keyboard.press('Escape');
    await page.getByTestId('literature-import-dialog-panel').waitFor({state: 'detached'});
    // The canvas precedes the assistant; only the narrow mode overlays it.
    await navigate(page, `${projectQuery}&view=writing&assistant=1`);
    await page.waitForSelector('[data-testid="assistant-panel"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="assistant-composer-input"]', { timeout: 15_000 });
    const layout = await page.evaluate(() => ({
      mode: document.querySelector('[data-testid="workspace-layout"]')?.getAttribute('data-layout-mode') ?? null,
      sidebarColumn: document.querySelector('[data-testid="sidebar-column"]') !== null,
      assistantColumn: document.querySelector('[data-testid="assistant-column"]') !== null,
      sidebarDrawer: document.querySelector('[data-testid="sidebar-drawer"]') !== null,
      assistantDrawer: document.querySelector('[data-testid="assistant-drawer"]') !== null
    }));
    const expectedMode = viewport.width < 1100 ? 'drawers' : viewport.width < 1440 ? 'balanced' : 'wide';
    if (layout.mode !== expectedMode) {
      throw new Error(`assistant layout mode ${layout.mode} at ${viewport.width}px; expected ${expectedMode}`);
    }
    assert.equal(layout.sidebarColumn, expectedMode !== 'drawers');
    assert.equal(layout.sidebarDrawer, false);
    assert.equal(layout.assistantColumn, expectedMode === 'wide');
    assert.equal(layout.assistantDrawer, expectedMode !== 'wide');
    if (layout.assistantColumn) {
      const assistant = await page.getByTestId('assistant-column').boundingBox();
      const canvas = await page.getByTestId('canvas-column').boundingBox();
      assert.ok(canvas.x + canvas.width <= assistant.x + 1, 'canvas precedes the right assistant dock');
      if (layout.sidebarColumn) {
        const sidebar = await page.getByTestId('sidebar-column').boundingBox();
        assert.ok(sidebar.x + sidebar.width <= canvas.x + 1, 'sidebar precedes canvas');
      }
    }
    await capture(page, `assistant-${viewport.id}`);
    await page.getByTestId('assistant-model-settings').hover();
    await capture(page, `assistant-hover-${viewport.id}`);
    await page.getByTestId('assistant-model-settings').click();
    await page.getByTestId('assistant-model-picker').waitFor();
    await capture(page, `assistant-models-${viewport.id}`);
    // An empty model list still needs Escape to close only this popover.
    await page.keyboard.press('Escape');
    await page.getByTestId('assistant-model-picker').waitFor({state: 'detached'});
    assert.equal(await page.getByTestId('assistant-panel').isVisible(), true, 'popover Escape keeps the assistant open');
    if (viewport.id === 'wide') {
      const divider = page.getByTestId('divider-assistant');
      await divider.focus();
      const initialWidth = await divider.getAttribute('aria-valuenow');
      const handle = await divider.boundingBox();
      const x = handle.x + handle.width / 2;
      const y = handle.y + handle.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 32, y);
      await page.waitForFunction(width => Number(document.querySelector('[data-testid="divider-assistant"]').getAttribute('aria-valuenow')) > Number(width), initialWidth);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      assert.equal(await divider.getAttribute('aria-valuenow'), initialWidth, 'Escape restores drag baseline');
      for (let index = 0; index < 12; index += 1) await page.keyboard.press('Shift+ArrowRight');
      await page.waitForFunction(() => {
        const handle = document.querySelector('[data-testid="divider-assistant"]');
        return handle.getAttribute('aria-valuenow') === handle.getAttribute('aria-valuemin');
      });
      await page.getByTestId('assistant-model-settings').click();
      const menu = await page.getByTestId('assistant-model-picker').boundingBox();
      const column = await page.getByTestId('assistant-column').boundingBox();
      assert.ok(menu.x >= column.x && menu.x + menu.width <= column.x + column.width,
        'model menu stays inside the minimum assistant column');
      assert.ok(menu.width >= column.width - 48, 'model names have room independent of the trigger width');
      await capture(page, `assistant-minimum-${viewport.id}`);
      await page.keyboard.press('Escape');
      await divider.focus();
      await page.keyboard.press('Home');
    }
    const composerInput = page.getByTestId('assistant-composer-input');
    await composerInput.fill(Array.from({length: 30}, (_, index) => `研究笔记 ${index + 1}：保留长内容与换行。`).join('\n'));
    const composerDimensions = await composerInput.evaluate(element => ({height: element.clientHeight, scroll: element.scrollHeight}));
    assert.ok(composerDimensions.height <= 200 && composerDimensions.scroll > composerDimensions.height,
      'long drafts scroll inside a bounded input');
    await capture(page, `assistant-long-${viewport.id}`);
    await composerInput.fill('');

    // Native menu navigation remains reachable while ambient drawers cover the titlebar.
    await navigate(page, `page=settings&project=${project.id}&view=writing&assistant=1`);
    await page.waitForSelector('[data-testid="settings-modal-panel"]', { timeout: 15_000 });
    await page.keyboard.press('Tab');
    assert.equal(await page.getByTestId('settings-modal-panel').evaluate(panel => panel.contains(document.activeElement)), true);
    const settingsBody = await page.getByTestId('settings-panel').evaluate(panel => ({
      width: panel.clientWidth, scrollWidth: panel.scrollWidth
    }));
    assert.ok(settingsBody.width >= 240, 'settings form retains a usable column');
    assert.ok(settingsBody.scrollWidth <= settingsBody.width + 1, 'settings form has no horizontal clipping');
    await capture(page, `settings-${viewport.id}`);
    for (const section of Object.values(SETTINGS_SECTIONS).flat()) {
      await selectSettingsSection(page, section);
      const panel = page.getByTestId('settings-panel');
      await assertFormLayout(panel);
      await capture(page, `settings-${section}-${viewport.id}`);
    }
    await page.getByTestId('settings-modal-scrim').click({position: {x: 4, y: 4}});
    assert.equal(await page.getByTestId('settings-modal-panel').count(), 1, 'form backdrop does not dismiss settings');
    await selectSettingsSection(page, 'models');
    const remoteModelOpener = page.getByTestId('settings-model-pull');
    await remoteModelOpener.click();
    await page.getByTestId('settings-provider-models-pull-panel').waitFor();
    await assertFormLayout(page.getByTestId('settings-provider-models-pull-panel'));
    await capture(page, `settings-remote-models-${viewport.id}`);
    const remoteEndpoint = page.getByTestId('settings-provider-models-pull-endpoint');
    await remoteEndpoint.fill(`${await remoteEndpoint.inputValue()}/unsaved`);
    await page.keyboard.press('Escape');
    const remoteModelDiscard = page.getByTestId('settings-provider-models-pull-discard-panel');
    await remoteModelDiscard.waitFor();
    await capture(page, `settings-remote-models-unsaved-${viewport.id}`);
    await page.getByTestId('settings-provider-models-pull-discard-confirm').click();
    await page.getByTestId('settings-provider-models-pull-panel').waitFor({state: 'detached'});
    assert.equal(await remoteModelOpener.evaluate(button => button === document.activeElement), true,
      'nested model dialog returns focus to settings');
    await selectSettingsSection(page, 'app');
    await page.getByTestId('settings-open-at-login').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('settings-discard-panel').waitFor();
    await capture(page, `settings-unsaved-${viewport.id}`);
    await page.getByTestId('settings-discard-cancel').click();
    await page.getByTestId('settings-discard-panel').waitFor({state: 'detached'});
    await page.getByTestId('settings-open-at-login').click();
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="settings-modal-panel"]', { state: 'detached', timeout: 15_000 });
  }
  // Verify final positions under the ordinary system motion preference as well.
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await browserWindow.evaluate(window => window.setBounds({...window.getBounds(), width: 1440, height: 900}));
  await emulateViewport({width: 1440, height: 900});
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await navigate(page, `${projectQuery}&view=writing&assistant=1`);
  await page.getByTestId('assistant-panel').waitFor();
  await capture(page, 'normal-motion-default');
  await page.getByTestId('assistant-model-settings').hover();
  await capture(page, 'normal-motion-hover');
  await page.getByTestId('assistant-model-settings').click();
  await page.getByTestId('assistant-model-picker').waitFor();
  await capture(page, 'normal-motion-expanded');
  await page.keyboard.press('Escape');
  await page.getByTestId('assistant-model-picker').waitFor({state: 'detached'});
  await navigate(page, `page=settings&project=${project.id}&view=writing&assistant=1`);
  await page.getByTestId('settings-modal-panel').waitFor();
  await capture(page, 'normal-motion-final-position');
  await page.keyboard.press('Escape');
  await page.getByTestId('settings-modal-panel').waitFor({state: 'detached'});
  await page.emulateMedia({reducedMotion: 'reduce'});
  }
  assert.deepEqual(geometryProblems, [], 'viewport, minimum type and targets, and shadow clearance');
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  // Persist the measured result before teardown: a failed check can leave a
  // protected draft open in this disposable app.
  writeLayoutAudit(artifactDir, {passed: failure === null, error: failure, nativeMinimum,
    controlsChecked,
    target: smokeTarget, reducedMotion: ['reduce', 'no-preference'],
    narrowScope: 'emulated renderer viewport in disposable Electron window; native minimum and display correction remain enforced',
    audits, viewports: selectedViewports, nativeZoomFactors: [1.25, 2, 4]});
  try {
    await viewportCdp?.detach().catch(error => console.error('[layout:teardown]', error.message));
    if (app !== undefined) {
      if (failure !== null) {
        await app.evaluate(({BrowserWindow}) => {
          for (const window of BrowserWindow.getAllWindows()) window.destroy();
        }).catch(error => console.error('[layout:teardown]', error.message));
      }
      await app.close();
    }
  } finally {
    try { await smokeProvider?.close(); }
    finally {
      await Promise.all([dataRoot, workspaceRoot, skillSourceRoot, remoteRoot].map(path => rm(path, {recursive: true, force: true})));
      spawnSync('pnpm', ['rebuild', 'better-sqlite3', '--pending=false'], {
        cwd: resolve('.'),
        stdio: 'inherit',
        shell: false
      });
    }
  }
}
