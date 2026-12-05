import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import {rendererStyleLayers} from './fixtures/renderer-style-layers.mjs';

let directory, app, page;
const rendererErrors = [];

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-renderer-diagnostics-'));
  await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { RunDiagnostics } from './src/renderer/assistant/RunDiagnostics';
        import { createEmptyContextContractAudit, createEmptyTrace } from './src/shared/schemas/run-diagnostics';
        const appearance = matchMedia('(prefers-color-scheme: dark)');
        const updateAppearance = () => { document.documentElement.dataset.theme = appearance.matches ? 'dark' : 'light'; };
        appearance.addEventListener('change', updateAppearance);
        updateAppearance();
        const root = createRoot(document.getElementById('root'));
        window.calls = [];
        window.makeData = (runId = 'run-a', threadId = 'thread-a') => ({
          runId, threadId, providerId: 'fixture-provider', modelId: 'fixture-model',
          totalDurationMs: 80,
          model: {callCount: 2, unknownUsageCallCount: 1, inputTokens: null, outputTokens: 0, totalTokens: null, cacheReadTokens: null, cacheCreationTokens: null},
          tool: {callCount: 3, errorCount: 0},
          subagent: {count: 0, failedCount: 0, maxDepth: 0},
          context: {compactionCount: 0, summaryCount: 0, artifactCount: 0, failureCount: 0, estimatedCount: 0,
            inputTokens: null, capacityTokens: null, lastInputEstimated: null, removedChars: 0, persistedChars: 0,
            contractAudit: createEmptyContextContractAudit()},
          toolAdmission: {acquisitionCount: 0, cancellationCount: 0, contendedCount: 0, fallbackCount: 0,
            wait: {count: 0, totalMs: 0, maxMs: 0}, hold: {count: 0, totalMs: 0, maxMs: 0},
            conflicts: {app_run: 0, background_tasks: 0, global_config: 0, global_fallback: 0, memory: 0, network: 0, research: 0, workspace: 0}},
          trace: createEmptyTrace(), terminalStatus: null
        });
        window.response = {ok: true, data: window.makeData()};
        window.client = {api: {agent: {getRunDiagnostics: request => {
          window.calls.push(request);
          return Promise.resolve(window.response);
        }}}};
        window.mount = (runId = 'run-a', threadId = 'thread-a', runStatus = 'running') => flushSync(() => root.render(
          React.createElement(React.StrictMode, null, React.createElement(RunDiagnostics, {
            key: threadId + ':' + runId, client: window.client, runId, threadId, runStatus
          }))
        ));
        window.clear = () => flushSync(() => root.render(null));
        window.deferred = () => {
          let resolve;
          const promise = new Promise(done => { resolve = done; });
          return {promise, resolve};
        };
      `,
      resolveDir: process.cwd(),
      loader: 'js'
    },
    outfile: join(directory, 'diagnostics.js'),
    bundle: true,
    platform: 'browser',
    format: 'iife',
    logLevel: 'silent'
  });
  cpSync(resolve('dist/renderer/assets'), join(directory, 'assets'), {recursive: true});
  const styles = readdirSync(join(directory, 'assets')).filter(file => file.endsWith('.css'))
    .map(file => `<link rel="stylesheet" href="assets/${file}">`).join('');
  writeFileSync(join(directory, 'index.html'), `<!doctype html><html>${rendererStyleLayers()}${styles}
    <style>body {padding: 48px 24px; background: var(--surface-base);} #root {width: 340px;}</style>
    <div id="root"></div><script src="diagnostics.js"></script></html>`);
  writeFileSync(join(directory, 'main.cjs'), `
    const {app, BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => {
      const window = new BrowserWindow({show: true, width: 880, height: 640, minWidth: 880, minHeight: 640, titleBarStyle: 'hiddenInset'});
      window.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    });
  `);
  app = await _electron.launch({ executablePath: electronPath, colorScheme: null, args: [join(directory, 'main.cjs'), '--force-device-scale-factor=2'] });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  try {
    await app?.close();
  } finally {
    if (directory) rmSync(directory, {recursive: true, force: true});
  }
  assert.deepEqual(rendererErrors, []);
});

async function reset() {
  await page.evaluate(() => {
    clear();
    calls = [];
    response = {ok: true, data: makeData()};
    mount();
  });
}

test('diagnostics stays local on demand and disclosure works by keyboard', async () => {
  await reset();
  assert.equal(await page.evaluate(() => calls.length), 0);
  const toggle = page.getByTestId('assistant-diagnostics-toggle');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('assistant-diagnostics-data').waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => calls.length), 1);
  const text = await page.getByTestId('assistant-diagnostics-data').innerText();
  assert.ok(text.includes('未知 / 0'), 'unknown input usage is not rendered as zero');
  assert.equal(await page.getByTestId('assistant-diagnostics-data').locator('dl > div')
    .filter({hasText: 'usage 未知调用'}).locator('dd').innerText(), '1');
  assert.ok(text.includes('尚未压缩'), 'absence of audit is not reported as success');
  const refresh = page.getByTestId('assistant-diagnostics-refresh');
  await refresh.focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => calls.length === 2);
  await toggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.getByTestId('assistant-diagnostics-region').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), 'assistant-diagnostics-toggle');
});

test('open disclosure refreshes on lifecycle transition but not unrelated rerenders', async () => {
  await reset();
  await page.getByTestId('assistant-diagnostics-toggle').click();
  await page.getByTestId('assistant-diagnostics-data').waitFor();
  await page.evaluate(() => {
    for (let index = 0; index < 10; index++) mount();
  });
  assert.equal(await page.evaluate(() => calls.length), 1);
  await page.evaluate(() => {
    response = {ok: true, data: {...makeData(), totalDurationMs: 123, terminalStatus: 'completed'}};
    mount('run-a', 'thread-a', 'completed');
  });
  await page.waitForFunction(() => calls.length === 2);
  await page.getByText('123 ms', {exact: true}).waitFor();
});

test('switching thread drops data immediately and late response never appears', async () => {
  await reset();
  await page.evaluate(() => { window.oldRead = deferred(); response = oldRead.promise; });
  await page.getByTestId('assistant-diagnostics-toggle').click();
  await page.waitForFunction(() => calls.length === 1);
  await page.evaluate(() => {
    response = {ok: true, data: makeData('run-b', 'thread-b')};
    mount('run-b', 'thread-b', 'completed');
  });
  assert.equal(await page.getByTestId('assistant-diagnostics-region').count(), 0);
  await page.getByTestId('assistant-diagnostics-toggle').click();
  await page.getByTestId('assistant-diagnostics-data').waitFor();
  await page.evaluate(() => oldRead.resolve({ok: true, data: {...makeData(), providerId: 'stale-provider'}}));
  assert.ok(!(await page.getByTestId('assistant-diagnostics-data').innerText()).includes('stale-provider'));
});

test('null record, backend error, and identity mismatch remain distinct', async () => {
  await reset();
  await page.evaluate(() => { response = {ok: true, data: null}; });
  await page.getByTestId('assistant-diagnostics-toggle').click();
  await page.getByText('该运行没有诊断记录。', {exact: true}).waitFor();
  await page.evaluate(() => { response = {ok: false, error: {message: 'diagnostics unavailable'}}; });
  await page.getByTestId('assistant-diagnostics-refresh').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.getByRole('alert').innerText(), 'diagnostics unavailable');
  await page.evaluate(() => { response = {ok: true, data: makeData('wrong-run', 'thread-a')}; });
  await page.getByTestId('assistant-diagnostics-refresh').click();
  await page.getByText('运行诊断身份不匹配', {exact: true}).waitFor();
  assert.equal(await page.getByTestId('assistant-diagnostics-data').count(), 0);
});

test('interrupted file recovery verifies before enabling resume and keeps unresolved effects blocked', async () => {
  await reset();
  await page.evaluate(() => {
    window.recoveryCalls = [];
    window.recoveryResponse = {ok: true, data: {runId: 'run-a', threadId: 'thread-a', resolved: [],
      unresolved: [{toolCallId: 'call', toolName: 'write_file', reason: '文件已变化，无法核实。'}], canResume: false}};
    client.api.chat = {
      reconcileEffects: async request => { recoveryCalls.push({method: 'reconcile', request}); return recoveryResponse; },
      resumeRun: async request => { recoveryCalls.push({method: 'resume', request}); return {ok: true, data: {...request, resumedAt: '2026-11-20T00:00:00Z'}}; }
    };
    response = {ok: true, data: {...makeData(), terminalStatus: 'interrupted'}};
    mount('run-a', 'thread-a', 'history');
  });
  await page.getByTestId('assistant-diagnostics-toggle').click();
  const reconcile = page.getByTestId('assistant-effects-reconcile');
  await reconcile.focus();
  await page.keyboard.press('Enter');
  await page.getByText('write_file：文件已变化，无法核实。', {exact: true}).waitFor();
  assert.equal(await page.getByTestId('assistant-effects-resume').count(), 0);
  await page.evaluate(() => {
    recoveryResponse = {ok: true, data: {runId: 'run-a', threadId: 'thread-a',
      resolved: [{toolCallId: 'call', toolName: 'write_file', outcome: 'applied', reason: '文件内容已核实。'}], unresolved: [], canResume: true}};
  });
  await reconcile.click();
  const resume = page.getByTestId('assistant-effects-resume');
  await resume.waitFor();
  await resume.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', {name: '已继续', exact: true}).waitFor();
  assert.deepEqual(await page.evaluate(() => recoveryCalls), [
    {method: 'reconcile', request: {runId: 'run-a', threadId: 'thread-a'}},
    {method: 'reconcile', request: {runId: 'run-a', threadId: 'thread-a'}},
    {method: 'resume', request: {kind: 'checkpoint', runId: 'run-a', threadId: 'thread-a'}}
  ]);
  assert.equal(await resume.isDisabled(), true);
});

test('terminal history can reconcile without offering execution, and active runs hide stale recovery', async () => {
  for (const status of ['completed', 'failed', 'cancelled']) {
    await reset();
    await page.evaluate(status => {
      client.api.chat = {
        reconcileEffects: async () => ({ok: true, data: {runId: 'run-a', threadId: 'thread-a',
          resolved: [], unresolved: [], canResume: false}})
      };
      response = {ok: true, data: {...makeData(), terminalStatus: status}};
      mount('run-a', 'thread-a', 'history');
    }, status);
    await page.getByTestId('assistant-diagnostics-toggle').click();
    await page.getByTestId('assistant-effects-reconcile').click();
    await page.getByText('没有待核验的工具结果。', {exact: true}).waitFor();
    assert.equal(await page.getByTestId('assistant-effects-resume').count(), 0);
    await page.getByText('核验遗留的工具结果，不会重新执行任务。', {exact: true}).waitFor();
    await page.evaluate(() => mount('run-a', 'thread-a', 'running'));
    assert.equal(await page.getByTestId('assistant-effect-recovery').count(), 0);
  }
});

test('recovery controls fit native minimum and drawer breakpoint in both appearances', async () => {
  assert.equal(await page.evaluate(() => devicePixelRatio), 2);
  for (const theme of ['light', 'dark']) {
    await app.evaluate(({nativeTheme}, theme) => { nativeTheme.themeSource = theme; }, theme);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    for (const width of [880, 1099, 1100]) {
      await app.evaluate(({BrowserWindow}, width) => BrowserWindow.getAllWindows()[0].setSize(width, 640), width);
      await reset();
      await page.evaluate(() => mount('run-a', 'thread-a', 'interrupted'));
      await page.getByTestId('assistant-diagnostics-toggle').click();
      const button = page.getByTestId('assistant-effects-reconcile');
      await button.focus();
      await expect(button).toBeFocused();
      const bounds = await page.getByTestId('assistant-effect-recovery').evaluate(element => {
        const rect = element.getBoundingClientRect();
        return {width: rect.width, scrollWidth: element.scrollWidth, visible: rect.right <= innerWidth && rect.bottom <= innerHeight};
      });
      assert.equal(bounds.visible, true);
      assert.ok(bounds.scrollWidth <= Math.ceil(bounds.width));
    }
  }
});

test('bounded trace shows correlation, failure, unknown usage, and signed estimate error', async () => {
  await reset();
  await page.evaluate(() => {
    const data = makeData();
    data.context.compactionCount = 1;
    data.context.contractAudit = {...data.context.contractAudit, constraintCount: 2, missingEvidenceLocatorCount: 1};
    data.trace = {
      droppedSpanCount: 4,
      spans: [{
        spanId: 'span-1', operationId: 'operation-1', parentSpanId: null, checkpointId: null,
        operation: 'run', status: 'running', startOffsetMs: 0, durationMs: null,
        estimatedInputTokens: null, actualInputTokens: null, actualOutputTokens: null, estimateApproximate: null
      }, {
        spanId: 'span-2', operationId: 'operation-2', parentSpanId: 'span-1', checkpointId: 'checkpoint-1',
        operation: 'summary_model', status: 'failed', startOffsetMs: 4, durationMs: 12,
        estimatedInputTokens: 20, actualInputTokens: 30, actualOutputTokens: 4, estimateApproximate: true
      }]
    };
    response = {ok: true, data};
  });
  await page.getByTestId('assistant-diagnostics-toggle').click();
  await page.getByTestId('assistant-diagnostics-data').waitFor();
  assert.ok((await page.getByTestId('assistant-diagnostics-data').innerText()).includes('缺失 1 项'));
  const spans = page.getByTestId('assistant-diagnostics-spans');
  await spans.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(spans).toHaveAttribute('open', '');
  const text = await spans.innerText();
  assert.ok(text.includes('超限未保留 4'));
  assert.ok(text.includes('父级 span-1'));
  assert.ok(text.includes('checkpoint-1'));
  assert.ok(text.includes('失败 / 12 ms'));
  assert.ok(text.includes('误差 -10'));
});
