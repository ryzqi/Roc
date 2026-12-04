import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import electronPath from 'electron';
import {_electron} from './fixtures/electron.mjs';

let directory, app, page;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-stylesheet-cascade-'));
  // Preserve the real build's stylesheet order and layer prelude. Compiling a
  // standalone CSS fixture hides shared chunks that arrive before the entry.
  const html = await readFile('dist/renderer/index.html', 'utf8');
  for (const [, href] of html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"/gu)) {
    const destination = join(directory, href);
    await mkdir(dirname(destination), {recursive: true});
    await copyFile(join('dist/renderer', href), destination);
  }
  await writeFile(join(directory, 'index.html'), html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, '')
    .replace(/<link\b[^>]*rel="modulepreload"[^>]*>/gu, '')
    .replace('<div id="root"></div>', `<div id="root">
      <button class="chrome-control" id="control">切换项目</button>
      <button class="chrome-control px-3" id="override">覆盖间距</button>
      <div class="overview"><div class="overview-content" id="content">研究项目</div></div>
    </div>`));
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1440,height:900})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
});

after(async () => {
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive: true, force: true});}
});

test('built styles preserve component geometry above reset and utilities above components', async () => {
  const geometry = await page.evaluate(() => {
    const control = getComputedStyle(document.querySelector('#control'));
    const content = getComputedStyle(document.querySelector('#content'));
    return {
      radius: control.borderRadius,
      controlPadding: control.paddingInlineStart,
      utilityPadding: getComputedStyle(document.querySelector('#override')).paddingInlineStart,
      contentPadding: parseFloat(content.paddingInlineStart),
      marginStart: parseFloat(content.marginInlineStart),
      marginEnd: parseFloat(content.marginInlineEnd)
    };
  });
  assert.equal(geometry.radius, '8px', 'base reset must not flatten chrome controls');
  assert.equal(geometry.controlPadding, '8px', 'component padding must survive reset');
  assert.equal(geometry.utilityPadding, '12px', 'utility overrides must remain strongest');
  assert.ok(geometry.contentPadding >= 24, `overview needs page gutters: ${JSON.stringify(geometry)}`);
  assert.ok(geometry.marginStart > 0 && Math.abs(geometry.marginStart - geometry.marginEnd) <= 1,
    `overview must stay centered: ${JSON.stringify(geometry)}`);
});
