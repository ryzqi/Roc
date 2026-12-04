import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import electronPath from 'electron';
import { _electron } from './fixtures/electron.mjs';

let tempDir;
let app;
let page;
const rendererErrors = [];

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'roc-file-tree-virtualization-'));
  await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { FileTreeView } from './src/renderer/canvas/files/FileTreeView';

        const workspacePath = '/test/workspace';
        const ok = data => ({ok: true, data});
        const rootEntries = [
          {name: 'broken', relativePath: 'broken', type: 'directory', size: 0, updatedAt: '2026-01-01T00:00:00.000Z'},
          ...Array.from({length: 300}, (_, index) => {
            const name = 'file-' + String(index).padStart(3, '0') + '.txt';
            return {name, relativePath: name, type: 'file', size: 1, updatedAt: '2026-01-01T00:00:00.000Z'};
          })
        ];
        window.fileMenus = [];
        const client = {api: {
          window: {showContextMenu: async request => { window.fileMenus.push(request); return ok('delete'); }},
          files: {
            listTree: async ({relativePath}) => {
              if (relativePath === 'broken') {
                return {ok: false, error: {message: 'Simulated directory failure'}};
              }
              return ok({
                workspacePath,
                relativePath,
                entries: relativePath === '' ? rootEntries : [],
                truncated: false
              });
            }
          },
          workspace: {onChanged: () => () => {}}
        }};
        const root = createRoot(document.getElementById('root'));
        window.openedFiles = [];
        window.deleteRequests = [];
        window.mountFileTree = () => flushSync(() => root.render(
          React.createElement(React.StrictMode, null, React.createElement(FileTreeView, {
            client,
            workspacePathKey: workspacePath,
            projectId: 'virtualized-tree-test',
            selectedPath: null,
            onOpenFile: relativePath => window.openedFiles.push(relativePath),
            onRequestDelete: relativePath => window.deleteRequests.push(relativePath)
          }))
        ));
      `,
      resolveDir: process.cwd(),
      loader: 'jsx'
    },
    outfile: join(tempDir, 'renderer.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    logLevel: 'silent'
  });
  writeFileSync(join(tempDir, 'index.html'), `
    <style>
      html, body, #root { margin: 0; height: 100%; }
      #root { width: 480px; height: 360px; }
      .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      [data-testid="file-tree"] { display: flex; flex-direction: column; height: 100%; min-height: 0; }
      [data-testid="file-tree-scroll"] { position: relative; display: block; height: 320px; min-height: 0; overflow-y: auto; }
      [data-testid="file-tree-scroll"] > [role="group"] { position: relative; }
      [data-testid^="file-tree-row-"] { display: flex; box-sizing: border-box; height: 32px; min-height: 32px; }
      [role="alert"] { min-height: 20px; margin: 0; }
    </style>
    <div id="root"></div>
    <script src="renderer.js"></script>
  `);
  writeFileSync(join(tempDir, 'main.cjs'), `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(join(tempDir, 'data'))});
    app.whenReady().then(() => {
      const window = new BrowserWindow({show: false, width: 900, height: 700});
      window.loadFile(${JSON.stringify(join(tempDir, 'index.html'))});
    });
  `);
  app = await _electron.launch({ executablePath: electronPath, args: [join(tempDir, 'main.cjs')] });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  await page.waitForFunction(() => typeof window.mountFileTree === 'function');
  await page.evaluate(() => {
    // Request the final row while the heavy virtualizer is still mounting.
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-testid="file-tree-virtualizer-loading"]')) return;
      observer.disconnect();
      const tree = document.querySelector('[data-testid="file-tree-scroll"]');
      tree.focus();
      tree.dispatchEvent(new KeyboardEvent('keydown', {key: 'End', bubbles: true}));
      window.endDuringMount = true;
    });
    observer.observe(document.getElementById('root'), {childList: true, subtree: true});
    window.mountFileTree();
  });
});

test('End requested during lazy virtualizer mount reveals the active final row', async () => {
  await page.waitForFunction(() => window.endDuringMount === true);
  await page.waitForFunction(() => {
    const tree = document.querySelector('[data-testid="file-tree-scroll"]');
    const row = document.querySelector('[data-testid="file-tree-row-file-299.txt"]');
    if (!tree || !row) return false;
    const bounds = tree.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    return row.dataset.active === 'true' && item.top >= bounds.top && item.bottom <= bounds.bottom;
  });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'file-tree-scroll');
});

test('virtualized rows request deletion for the clicked or keyboard-active file without opening it', async () => {
  await page.getByTestId('file-tree-scroll').focus();
  await page.keyboard.press('End');
  await page.getByTestId('file-tree-row-file-299.txt').click({button: 'right'});
  await page.keyboard.press('Meta+Backspace');
  assert.deepEqual(await page.evaluate(() => window.fileMenus.map(menu => menu.items)), [[{id: 'delete', label: '删除文件…'}]]);
  assert.deepEqual(await page.evaluate(() => window.deleteRequests), ['file-299.txt', 'file-299.txt']);
  assert.deepEqual(await page.evaluate(() => window.openedFiles), []);
});

test('native virtual scrolling pauses hover decoration and restores it without moving keyboard focus', async () => {
  await page.getByTestId('file-tree-scroll').focus();
  const result = await page.evaluate(async () => {
    const scroll = document.querySelector('[data-testid="file-tree-scroll"]');
    const root = document.querySelector('[data-testid="file-tree"]');
    const active = document.activeElement;
    const scrolled = new Promise(resolve => scroll.addEventListener('scroll', resolve, {once: true}));
    scroll.scrollTop = scroll.scrollTop > 1000 ? 640 : 2000;
    await scrolled;
    return {paused: root.dataset.scrolling, focusRetained: active === document.activeElement};
  });
  assert.deepEqual(result, {paused: 'true', focusRetained: true});
  await page.waitForFunction(() => !document.querySelector('[data-testid="file-tree"]').hasAttribute('data-scrolling'));
});

after(async () => {
  try {
    await app?.close();
  } finally {
    if (tempDir !== undefined) rmSync(tempDir, {recursive: true, force: true});
  }
  assert.deepEqual(rendererErrors, [], 'the virtualized file tree must not throw in the renderer');
});

test('virtualized file tree keeps active focus through scrolling and measures directory errors', async () => {
  const tree = page.getByTestId('file-tree-scroll');
  await tree.focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    const activeItem = activeId ? document.getElementById(activeId) : null;
    return activeItem?.textContent?.trim() === 'file-299.txt' &&
      document.querySelector('[data-testid="file-tree-row-file-299.txt"]') !== null;
  });
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'file-tree-scroll');
  assert.deepEqual(await page.evaluate(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    const activeItem = activeId ? document.getElementById(activeId) : null;
    return {
      activeName: activeItem?.textContent?.trim(),
      position: activeItem?.getAttribute('aria-posinset'),
      setSize: activeItem?.getAttribute('aria-setsize')
    };
  }), {activeName: 'file-299.txt', position: '301', setSize: '301'});

  await tree.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => !document.querySelector('[data-testid="file-tree-row-file-299.txt"]'));
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'file-tree-scroll');
  assert.equal(await page.evaluate(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    return activeId === null ? null : document.getElementById(activeId)?.textContent?.trim();
  }), 'file-299.txt');

  await page.keyboard.press('ArrowUp');
  await page.waitForFunction(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    const activeItem = activeId ? document.getElementById(activeId) : null;
    return activeItem?.textContent?.trim() === 'file-298.txt' &&
      document.querySelector('[data-testid="file-tree-row-file-298.txt"]') !== null;
  });
  assert.deepEqual(await page.getByTestId('file-tree-row-file-298.txt').evaluate((row) => ({
    position: row.getAttribute('aria-posinset'),
    setSize: row.getAttribute('aria-setsize')
  })), {position: '300', setSize: '301'});

  await page.keyboard.press('Home');
  await page.waitForFunction(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    return activeId !== null && document.getElementById(activeId)?.textContent?.trim() === 'broken';
  });
  await page.keyboard.press('Enter');
  const error = page.getByRole('alert').filter({hasText: 'Simulated directory failure'});
  await error.waitFor();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => {
    const treeElement = document.querySelector('[data-testid="file-tree-scroll"]');
    const activeId = treeElement?.getAttribute('aria-activedescendant');
    const activeItem = activeId ? document.getElementById(activeId) : null;
    return activeItem?.textContent?.trim() === 'file-000.txt' &&
      document.querySelector('[data-testid="file-tree-row-file-000.txt"]') !== null;
  });
  assert.equal(await error.count(), 1);
  assert.equal(await page.evaluate(() => {
    const alert = document.querySelector('[role="alert"]');
    const row = document.querySelector('[data-testid="file-tree-row-file-000.txt"]');
    return alert !== null && row !== null && row.getBoundingClientRect().top >= alert.getBoundingClientRect().bottom - 1;
  }), true, 'the next row follows the measured directory error without overlap');
});
