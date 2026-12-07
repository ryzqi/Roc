import { _electron as electron, expect } from '@playwright/test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSmokePaths, seedSmokeSkillSource, seedSmokeWorkspace } from '../tests/smoke/lib/fixtures.mjs';
import { resolveSmokeTarget } from '../tests/smoke/lib/smoke-target.mjs';
import { navigate, prepareArtifactDir } from './lib/gate-harness.mjs';
import { captureGateWindow } from './lib/capture-gate-window.mjs';

const artifact = join(prepareArtifactDir(resolve('.artifacts/ui-ux')), process.env.ROC_UI_PHASE ?? 'unsaved');
mkdirSync(artifact, { recursive: true });
const paths = await createSmokePaths();
const fixtureDirectories = Object.values(paths);
seedSmokeWorkspace(paths.workspaceRoot, paths.remoteRoot);
seedSmokeSkillSource(paths.skillSourceRoot);
if (process.env.ROC_UI_PHASE === 'preferences') {
  for (let i = 0; i < 240; i++) writeFileSync(join(paths.workspaceRoot, 'docs', `density-${String(i).padStart(3, '0')}.dat`), 'density fixture');
  writeFileSync(join(paths.workspaceRoot, '.zz-end-of-tree.txt'), 'End key target');
}
const main = join(paths.workspaceRoot, 'main.tex');
writeFileSync(main, '\\documentclass{article}\n\\begin{document}\nOriginal\n\\end{document}\n');
writeFileSync(join(paths.workspaceRoot, 'refs.bib'), '@article{example, title={Example}}\n');
const results = [];
const errors = [];
const audits = [];
const target = resolveSmokeTarget({ env: { ...process.env, ROC_SMOKE_TARGET: 'dist' } });
let app;
async function check(name, action) { await action(); results.push(name); console.log(`PASS ${name}`); }
try {
  app = await electron.launch({ executablePath: target.executablePath, args: [`--user-data-dir=${join(paths.dataRoot, 'chromium')}`, ...target.launchArgs], env: {
    ...process.env, ROC_SMOKE: '1', ROC_DATA_ROOT: paths.dataRoot, ROC_SMOKE_API_KEY: 'smoke-test-key'
  } });
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('roc-app').waitFor();
  const project = await page.evaluate(async workspacePath => window.roc.research.createProject({ title: 'UI acceptance', description: 'UI UX acceptance project', workspacePath }), paths.workspaceRoot);
  console.log('fixture', paths.dataRoot);
  if (!project.ok) throw new Error(project.error.message);
  // The fixture creates its project through IPC after the portal has loaded its immutable project list.
  await page.reload();
  await page.getByTestId(`portal-card-open-${project.data.id}`).waitFor();
  await navigate(page, `page=research&project=${project.data.id}&view=writing`);
  async function audit(state) {
    if (!process.env.ROC_CLIP_AUDIT) return;
    const source = readFileSync(process.env.ROC_CLIP_AUDIT, 'utf8');
    const result = await page.evaluate(`(${source})({ root: '[data-testid="production-latex"]', viewport: true })`);
    audits.push({ state, result }); expect(result.cut).toBe(0);
  }
  const editor = page.getByTestId('production-latex-content');
  const editorHost = page.getByTestId('latex-source-editor');
  const modal = page.getByTestId('latex-unsaved');
  async function enterSource(text) {
    // CodeMirror owns document selection; browser DOM-range fill can retain the
    // original final empty line. Enter through its real select-all/input path.
    await editor.focus();
    await editor.press('Meta+a');
    await page.keyboard.insertText(text);
    await expect.poll(() => editor.evaluate(node => node.innerText)).toBe(text);
  }
  async function chooseFile(name) {
    const row = page.getByTestId(`production-latex-file-${name}`);
    await row.waitFor({state: 'attached'});
    if (await row.isVisible()) {
      await row.click();
      return row;
    }
    const picker = page.getByRole('button', {name: '选择文稿文件', exact: true});
    await picker.click();
    await page.getByRole('option', {name, exact: true}).click();
    return picker;
  }
  await chooseFile('main.tex');
  await expect(editor).toHaveText(/Original/);
  await check('Cancel file switch keeps draft and focus', async () => {
    await enterSource('unsaved draft');
    const opener = await chooseFile('refs.bib');
    await expect(modal).toBeVisible(); await modal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(modal).toHaveCount(0); await expect(editor).toHaveText('unsaved draft');
    await expect(opener).toBeFocused();
  });
  await check('Save and continue writes exact content before switching', async () => {
    await chooseFile('refs.bib'); await modal.getByRole('button', { name: '保存并继续' }).click();
    await expect(editor).toHaveText(/@article/);
    expect(readFileSync(main, 'utf8')).toBe('unsaved draft');
  });
  await check('Discard switches without writing', async () => {
    await enterSource('discard me'); await chooseFile('main.tex');
    await modal.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(editor).toHaveText('unsaved draft');
    expect(readFileSync(join(paths.workspaceRoot, 'refs.bib'), 'utf8')).toContain('@article');
  });
  await check('Command-S saves and clears dirty state', async () => {
    await enterSource('keyboard save'); await editor.press('Meta+s');
    await expect(page.getByTestId('latex-dirty-indicator')).toHaveText('已保存');
    expect(readFileSync(main, 'utf8')).toBe('keyboard save');
  });
  if (process.env.ROC_UI_PHASE === 'editor') {
    await check('Editor fills available height with line numbers and syntax', async () => {
      await enterSource('\\section{Introduction}\nSome text');
      await expect(page.locator('.cm-gutterElement').filter({ hasText: '2' }).first()).toBeVisible();
      expect(await page.locator('.cm-content span').count()).toBeGreaterThan(0);
      const bounds = await page.getByTestId('latex-source-editor').boundingBox();
      expect(bounds.height).toBeGreaterThan(300);
      await audit('default'); await page.getByTestId('production-latex-save').hover(); await audit('hover');
    });
    await check('Native editor search and replace opens through keyboard', async () => {
      await editor.click(); await page.keyboard.press('Meta+f');
      await expect(page.locator('.cm-search')).toBeVisible(); await audit('search expanded');
      await page.locator('.cm-search input[name=search]').fill('Some');
      await page.locator('.cm-search input[name=replace]').fill('Replaced');
      await page.locator('.cm-search button[name=replaceAll]').click();
      await expect(editor).toContainText('Replaced text');
      await page.keyboard.press('Escape'); await audit('final');
      await captureGateWindow(app, page, artifact, 'editor', editor);
    });
  }
  if (process.env.ROC_UI_PHASE === 'layout') {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1480, 860));
    await expect(page.getByTestId('workspace-layout')).toHaveAttribute('data-layout-mode', 'wide');
    await check('Writing expands the canvas without losing its draft', async () => {
      await page.getByTestId('titlebar-layout').click();
      await page.getByTestId('layout-preset-research').click();
      await expect(page.getByTestId('assistant-column')).toBeVisible();
      const sidebar = await page.getByTestId('sidebar-column').boundingBox();
      const canvas = await page.getByTestId('canvas-column').boundingBox();
      await enterSource('layout draft');
      await page.getByTestId('titlebar-layout').click();
      await page.getByTestId('layout-preset-writing').click();
      await expect(page.getByTestId('assistant-column')).toBeHidden();
      const writing = await page.getByTestId('canvas-column').boundingBox();
      expect(writing.width).toBeGreaterThan(canvas.width);
      await expect(page.getByTestId('sidebar-column')).toBeHidden();
      expect(writing.x).toBeLessThan(canvas.x);
      await expect(editor).toHaveText('layout draft');
      await page.getByTestId('titlebar-layout').click();
      await page.getByTestId('layout-preset-research').click();
      expect((await page.getByTestId('sidebar-column').boundingBox()).width).toBe(sidebar.width);
      expect((await page.getByTestId('canvas-column').boundingBox()).width).toBe(canvas.width);
    });
    await check('Review collapses context and restores the run assistant', async () => {
      await page.getByTestId('titlebar-layout').click();
      await page.getByTestId('layout-preset-review').click();
      await expect(page.getByTestId('sidebar-column')).toBeHidden();
      await expect(page.getByTestId('assistant-column')).toBeVisible();
      expect((await page.getByTestId('assistant-column').boundingBox()).width).toBe(344);
    });
    await check('Preset shortcuts switch layout without changing the document', async () => {
      await editor.click(); await page.keyboard.press('Meta+2');
      await page.getByTestId('titlebar-layout').click();
      await expect(page.getByTestId('layout-preset-writing')).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await editor.focus();
      await page.keyboard.press('Meta+1');
      await page.getByTestId('titlebar-layout').click();
      await expect(page.getByTestId('layout-preset-research')).toHaveAttribute('aria-checked', 'true');
      await page.keyboard.press('Escape');
      await expect(editor).toHaveText('layout draft');
    });
  }
  if (process.env.ROC_UI_PHASE === 'transitions') {
    await check('Writing tools and destination switches preserve editor state and the live terminal', async () => {
      await editorHost.evaluate(el => { el.dataset.instance = 'original-editor'; });
      await editor.press('End');
      await editor.press('ArrowLeft');
      const caret = await editor.evaluate(() => window.getSelection().focusOffset);
      expect(caret).toBe('keyboard save'.length - 1);
      await page.getByTestId('writing-terminal').click();
      const terminal = page.getByTestId('terminal-xterm');
      await terminal.waitFor();
      await terminal.evaluate(el => { el.dataset.instance = 'original-terminal'; });
      await terminal.click(); await page.keyboard.type('echo ROC_KEEP_SESSION'); await page.keyboard.press('Enter');
      await expect(page.locator('.xterm-rows')).toContainText('ROC_KEEP_SESSION');
      await page.getByTestId('activity-nav-writing').click();
      await expect(editor).toBeVisible(); await expect(editorHost).toHaveAttribute('data-instance', 'original-editor');
      await editor.focus();
      expect(await editor.evaluate(() => window.getSelection().focusOffset)).toBe(caret);
      await expect(editor).toHaveText('keyboard save');
      await page.getByTestId('writing-terminal').click();
      await expect(terminal).toHaveAttribute('data-instance', 'original-terminal');
      await expect(page.locator('.xterm-rows')).toContainText('ROC_KEEP_SESSION');
      await page.getByTestId('activity-nav-writing').click();
      await expect(editor).toBeVisible();
      await page.getByTestId('activity-nav-library').click();
      await expect(page.getByTestId('literature-hub')).toHaveAttribute('data-workspace', 'library');
      await page.getByTestId('activity-nav-writing').click();
      await expect(editorHost).toHaveAttribute('data-instance', 'original-editor');
    });
    await check('Warm switches have no blank exit phase, including reduced motion', async () => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.evaluate(() => {
        window.__canvasGaps = [];
        const inspect = () => {
          const active = [...document.querySelectorAll('[data-shown-view]')].filter(el => el.getBoundingClientRect().width > 0);
          if (active.length !== 1) window.__canvasGaps.push(active.length);
        };
        window.__canvasObserver = new MutationObserver(inspect);
        window.__canvasObserver.observe(document.querySelector('[data-testid="canvas"]'), { subtree: true, attributes: true, childList: true });
      });
      await page.getByTestId('writing-terminal').click();
      await expect(page.getByTestId('terminal-xterm')).toBeVisible();
      await page.getByTestId('activity-nav-writing').click();
      await page.getByTestId('activity-nav-library').click();
      await expect(page.getByTestId('literature-hub')).toBeVisible();
      await page.getByTestId('activity-nav-writing').click();
      await expect(editor).toBeVisible();
      expect(await page.evaluate(() => { window.__canvasObserver.disconnect(); return window.__canvasGaps; })).toEqual([]);
      await expect(editorHost).toHaveAttribute('data-instance', 'original-editor');
    });
  }
  if (process.env.ROC_UI_PHASE === 'transitions') {
    await check('Direct project switch discards cached workspace instances', async () => {
      const otherPath = mkdtempSync(join(tmpdir(), 'roc-ui-other-'));
      fixtureDirectories.push(otherPath);
      writeFileSync(join(otherPath, 'main.tex'), 'other project content');
      const other = await page.evaluate(workspacePath => window.roc.research.createProject({ title: 'Other', description: 'Other project', workspacePath }), otherPath);
      expect(other.ok).toBe(true);
      await navigate(page, `page=research&project=${other.data.id}&view=writing`);
      await expect(editor).toHaveText('other project content');
      await expect(editorHost).not.toHaveAttribute('data-instance', 'original-editor');
      await navigate(page, `page=research&project=${project.data.id}&view=writing`);
      await expect(editor).toHaveText('keyboard save');
      await expect(editorHost).not.toHaveAttribute('data-instance', 'original-editor');
    });
    await check('Native transition endpoints fit the minimum window and both sides of the drawer breakpoint', async () => {
      const nativeWindow = await app.browserWindow(page);
      const previous = await nativeWindow.evaluate(window => window.getBounds());
      const previousAppearance = await app.evaluate(({nativeTheme}) => nativeTheme.themeSource);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      try {
        for (const [width, height, mode] of [[880, 640, 'drawers'], [1099, 700, 'drawers'], [1100, 700, 'balanced']]) {
          await nativeWindow.evaluate((window, size) => window.setContentSize(...size), [width, height]);
          await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([width, height, 2]);
          await expect(page.getByTestId('workspace-layout')).toHaveAttribute('data-layout-mode', mode);
          await expect(editor).toHaveText('keyboard save');
          for (const appearance of ['light', 'dark']) {
            await app.evaluate(({nativeTheme}, value) => {nativeTheme.themeSource = value;}, appearance);
            await captureGateWindow(app, page, artifact, `writing-${width}`, editor, [appearance]);
            await audit(`transitions-${width}-${appearance}`);
          }
        }
      } finally {
        await app.evaluate(({nativeTheme}, value) => {nativeTheme.themeSource = value;}, previousAppearance);
        await nativeWindow.evaluate((window, bounds) => window.setBounds(bounds), previous);
        await nativeWindow.dispose();
      }
    });
  }
  await check('Failed save retains draft and blocks navigation', async () => {
    await enterSource('must survive failed write');
    renameSync(main, `${main}.bak`); mkdirSync(main);
    await chooseFile('refs.bib'); await modal.getByRole('button', { name: '保存并继续' }).click();
    await expect(modal.getByRole('alert')).toBeVisible(); await expect(editor).toHaveText('must survive failed write');
    await page.screenshot({ path: join(artifact, 'save-error.png') });
    await modal.getByRole('button', { name: '取消', exact: true }).click();
  });
  await check('Canvas navigation cancelled keeps route and draft', async () => {
    await navigate(page, `page=research&project=${project.data.id}&view=library`);
    await expect(modal).toBeVisible(); await modal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toHaveText('must survive failed write'); expect(page.url()).toContain('view=writing');
  });
  await check('Window unload is blocked until decision', async () => {
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.reload(); });
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toHaveText('must survive failed write');
  });
  await check('Project leave requires explicit discard', async () => {
    await navigate(page, 'page=research'); await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(page.getByTestId('portal-column')).toBeVisible();
  });
  if (process.env.ROC_UI_PHASE === 'portal') {
    await check('A returning project has one compact entry without view controls', async () => {
      await expect(page.getByRole('heading', { name: '研究项目' })).toBeVisible();
      await page.getByTestId(`portal-card-open-${project.data.id}`).press('Enter');
      await expect(page.getByTestId('canvas')).toBeVisible();
      await navigate(page, 'page=research');
      await expect(page.getByTestId('portal-recent')).toContainText('UI acceptance');
      await expect(page.getByTestId('portal').locator('[data-project-body]')).toHaveCount(1);
      await expect(page.getByTestId('portal').locator(`[data-project-origin="${project.data.id}"]`)).toHaveCount(1);
      await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view', 'list');
      await expect(page.getByRole('group', { name: '项目显示方式' })).toHaveCount(0);
      await captureGateWindow(app, page, artifact, 'single-project', page.getByTestId('portal-grid'));
    });
    await check('Multiple projects expose card/list controls and preserve the selected view', async () => {
      const otherPath = mkdtempSync(join(tmpdir(), 'roc-ui-portal-'));
      fixtureDirectories.push(otherPath);
      const other = await page.evaluate(workspacePath => window.roc.research.createProject({
        title: 'UI acceptance comparison', description: 'Second project for portal view selection', workspacePath
      }), otherPath);
      expect(other.ok).toBe(true);
      // Refresh the immutable project list after creating the second real project through IPC.
      await page.reload();
      await expect(page.getByTestId(`portal-card-open-${other.data.id}`)).toBeVisible();
      await expect(page.getByTestId('portal').locator('[data-project-body]')).toHaveCount(2);
      await expect(page.getByRole('group', { name: '项目显示方式' })).toBeVisible();
      // The compact single-project presentation must not overwrite the saved card preference.
      await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view', 'cards');
      await captureGateWindow(app, page, artifact, 'cards', page.getByTestId('portal-grid'));
      await page.getByTestId('portal-view-list').click();
      await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view', 'list');
      await page.reload(); await page.getByTestId('portal-grid').waitFor();
      await expect(page.getByTestId('portal-grid')).toHaveAttribute('data-project-view', 'list');
    });
    await check('Portal search empty state and pinned keyboard rows stay usable', async () => {
      await page.getByTestId('portal-search').fill('no such project');
      await expect(page.getByTestId('portal-no-match')).toBeVisible();
      await page.getByTestId('portal-no-match').getByRole('button', { name: '清空搜索', exact: true }).click();
      await expect(page.getByTestId('portal-search')).toHaveValue('');
      await expect(page.getByTestId('portal-search')).toBeFocused();
      await expect(page.getByTestId('portal-filter-active')).toHaveAttribute('aria-pressed', 'true');
      await page.getByTestId('portal-view-cards').click();
      await page.getByTestId(`portal-card-pin-${project.data.id}`).click();
      await expect(page.getByTestId(`portal-card-pin-${project.data.id}`)).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId(`portal-card-open-${project.data.id}`)).toHaveAttribute('tabindex', '0');
      await expect(page.getByTestId(`portal-card-${project.data.id}`)).toContainText('更新于');
    });
  }
  if (process.env.ROC_UI_PHASE === 'drawers') {
    await check('Narrow windows expose both drawers without replacing the canvas', async () => {
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setMinimumSize(800, 600); w.setSize(980, 760); });
      await navigate(page, `page=research&project=${project.data.id}&view=writing&assistant=1`);
      await page.getByTestId('assistant-drawer-close').click();
      await expect(page.getByTestId('assistant-drawer')).toHaveCount(0);
      await page.getByTestId('titlebar-toggle-sidebar').click();
      await expect(page.getByTestId('sidebar-drawer')).toBeVisible();
      await page.getByTestId('sidebar-drawer-close').click();
      await expect(page.getByTestId('sidebar-drawer')).toHaveCount(0);
      await expect(page.getByTestId('canvas-column')).toBeVisible();
    });
    await check('Drawer Escape restores opener focus and reduced motion closes', async () => {
      const opener = page.getByTestId('titlebar-toggle-sidebar');
      await opener.click(); await page.getByTestId('sidebar-drawer').waitFor();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('sidebar-drawer')).toHaveCount(0); await expect(opener).toBeFocused();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await opener.click(); await page.getByTestId('sidebar-drawer').waitFor();
      await page.getByTestId('sidebar-drawer-close').click();
      await expect(page.getByTestId('sidebar-drawer')).toHaveCount(0);
      await page.screenshot({ path: join(artifact, 'drawers-closed.png') });
    });
  }
  if (process.env.ROC_UI_PHASE === 'literature') {
    const imported = await page.evaluate(({projectId, sourcePath}) => window.roc.research.importDocument({
      target: 'new-item', sourcePath, projectId, title: 'Keyboard navigation paper', citationKey: 'KeyboardNavigation'
    }), {projectId: project.data.id, sourcePath: join(paths.workspaceRoot, 'docs', 'smoke-preview.pdf')});
    expect(imported.ok).toBe(true);
    const paperId = imported.data.libraryItemId;
    expect(paperId).toBeTruthy();
    await navigate(page, `page=research&project=${project.data.id}&view=library`);
    await check('Each research destination exposes keyboard-operable local tabs', async () => {
      for (const {view, tabs} of [
        {view: 'library', tabs: ['reader', 'notes']},
        {view: 'discover', tabs: ['search', 'radar', 'monitors']},
        {view: 'knowledge', tabs: ['rag', 'wiki']}
      ]) {
        await page.getByTestId(`activity-nav-${view === 'discover' ? 'overview' : 'library'}`).click();
        await page.getByTestId(`canvas-view-${view}`).click();
        await expect(page.getByTestId('literature-hub')).toHaveAttribute('data-workspace', view);
        const first = page.getByTestId(`literature-subview-${tabs[0]}`);
        const next = page.getByTestId(`literature-subview-${tabs[1]}`);
        const last = page.getByTestId(`literature-subview-${tabs.at(-1)}`);
        await first.click(); await first.press('ArrowRight');
        await expect(next).toBeFocused(); await expect(next).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('End'); await expect(last).toBeFocused();
        await page.keyboard.press('ArrowRight'); await expect(first).toBeFocused();
        await page.keyboard.press('ArrowLeft'); await expect(last).toBeFocused();
        await page.keyboard.press('Home'); await expect(first).toBeFocused();
      }
    });
    await check('Knowledge query survives reading and the library list remains controllable', async () => {
      await page.getByTestId('canvas-view-knowledge').click();
      await page.getByTestId('literature-subview-rag').click();
      await page.getByTestId('rag-query').fill('persistent research query');
      await page.getByTestId('canvas-view-library').click();
      await page.getByTestId('literature-subview-reader').click();
      if (await page.getByTestId('context-drawer').isVisible()) await page.getByTestId('titlebar-toggle-sidebar').click();
      await page.getByTestId('literature-hub').getByTestId(`literature-row-${paperId}`).press('Enter');
      await expect(page.getByTestId('reader-title')).toContainText('Keyboard navigation paper');
      const toggle = page.getByTestId('literature-toggle-navigation');
      if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
      await expect(page.locator('#literature-navigation')).toBeHidden();
      await toggle.click(); await expect(page.locator('#literature-navigation')).toBeVisible();
      await page.screenshot({ path: join(artifact, 'navigation.png') });
      await page.getByTestId('canvas-view-knowledge').click();
      await expect(page.getByTestId('rag-query')).toHaveValue('persistent research query');
    });
  }
  if (process.env.ROC_UI_PHASE === 'preferences') {
    await navigate(page, `page=research&project=${project.data.id}&view=writing`);
    await chooseFile('refs.bib');
    await page.getByTestId('activity-settings').click();
    await page.getByTestId('settings-domain-general').click();
    await page.getByTestId('settings-section-app').click();
    await check('Density and content sizes apply separately from UI typography', async () => {
      await page.getByTestId('settings-density-comfortable').click();
      await page.getByTestId('settings-read-size-16').click();
      await page.getByTestId('settings-code-size-14').click();
      const values = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        return ['--font-ui-size', '--font-read-size', '--font-code-size', '--control-height'].map(key => style.getPropertyValue(key).trim());
      });
      expect(values).toEqual(['14px', '16px', '14px', '36px']);
      for (const control of ['settings-density-comfortable', 'settings-read-size-16', 'settings-code-size-14']) {
        await expect(page.getByTestId(control)).toHaveAttribute('aria-pressed', 'true');
      }
      await page.screenshot({ path: join(artifact, 'preferences.png') });
      await page.getByTestId('settings-theme-light').click();
      await page.keyboard.press('Escape');
      await expect(page.locator('.cm-scroller')).toHaveCSS('font-size', '14px');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    });
    await check('Display preferences persist through reload', async () => {
      await page.reload(); await page.getByTestId('roc-app').waitFor();
      await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
      await chooseFile('refs.bib');
      await expect(page.locator('.cm-scroller')).toHaveCSS('font-size', '14px');
      if (!await page.getByTestId('context-drawer').isVisible()) await page.getByTestId('titlebar-toggle-sidebar').click();
      const first = page.getByTestId('file-tree-row-00-overview.txt');
      await expect(first).toHaveCSS('height', '32px');
      const docs = page.getByTestId('file-tree-row-docs');
      if (await docs.getAttribute('aria-expanded') !== 'true') await docs.click();
      await expect(page.getByTestId('file-tree')).toContainText(/2\d{2} 项/);
      expect(await page.getByRole('treeitem').count()).toBeLessThan(100);
      const tree = page.getByRole('tree', {name: '文件树'});
      await tree.press('End');
      await expect(tree).toBeFocused();
      const last = page.getByTestId('file-tree-row-.zz-end-of-tree.txt');
      await expect(last).toHaveAttribute('data-active', 'true');
      await expect(last).toBeInViewport();
      const activeId = await tree.getAttribute('aria-activedescendant');
      await expect(page.locator(`[id="${activeId}"]`)).toHaveText('.zz-end-of-tree.txt');
      await page.screenshot({ path: join(artifact, 'light-editor.png') });
    });
  }
  if (process.env.ROC_UI_PHASE === 'preferences') {
    await check('Reset local preferences updates mounted content immediately', async () => {
      // CDP keyboard events bypass macOS menu accelerators. Exercise the menu
      // callback here; native key delivery is verified in a real-window probe.
      await app.evaluate(({Menu}) => {
        const settings = Menu.getApplicationMenu()?.getMenuItemById('settings');
        if (!settings?.enabled || settings.accelerator !== 'Command+,') throw new Error('Settings menu is unavailable');
        settings.click();
      });
      await page.getByTestId('settings-domain-advanced').click();
      await page.getByTestId('settings-section-backup').click();
      await page.getByTestId('settings-reset-ui').click();
      await page.getByTestId('settings-reset-confirm-confirm').click();
      await expect(page.getByTestId('settings-reset-confirm')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
      await page.keyboard.press('Escape');
      await expect(page.locator('.cm-scroller')).toHaveCSS('font-size', '12px');
    });
  }
  expect(errors).toEqual([]);
  writeFileSync(join(artifact, 'report.json'), JSON.stringify({ passed: true, results, errors, audits, command: `ROC_UI_PHASE=${process.env.ROC_UI_PHASE ?? 'unsaved'}${process.env.ROC_CLIP_AUDIT ? ` ROC_CLIP_AUDIT=${process.env.ROC_CLIP_AUDIT}` : ''} node scripts/verify-ui-ux.mjs`, cwd: process.cwd(), platform: process.platform, dataRoot: paths.dataRoot }, null, 2));
} catch(error) {
  writeFileSync(join(artifact, 'report.json'), JSON.stringify({ passed: false, results, errors, error: String(error) }, null, 2));
  throw error;
} finally {
  try {
    if (app) {
      await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) window.destroy(); });
      await app.close();
    }
  } finally {
    for (const directory of fixtureDirectories) rmSync(directory, {recursive: true, force: true});
  }
}
