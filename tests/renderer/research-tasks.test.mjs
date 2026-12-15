import {rendererStyleLayers} from './fixtures/renderer-style-layers.mjs';
import {chooseOption, choiceOptions, choiceValue} from './fixtures/choose-option.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import {recordActivations} from './fixtures/ux-baseline.mjs';

let directory, app, page, artifacts;
const rendererErrors = [];

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-renderer-research-tasks-'));
  artifacts = process.env.ROC_UI_CAPTURE_DIR ?? join(directory, 'captures');
  mkdirSync(artifacts, { recursive: true });
  await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { LazyMotion, domMax, MotionConfig } from 'motion/react';
        import { ResearchTaskProgress } from './src/renderer/assistant/ResearchTaskProgress';
        import { ResearchTasksSection } from './src/renderer/management/sections/ResearchTasksSection';
        import { ManagementSectionBody } from './src/renderer/management/management-shell-parts';
        import { ManagementPanel } from './src/renderer/management/ManagementPanel';
        import { ManagementScopeProvider } from './src/renderer/management/management-scope';
        import { TaskControls } from './src/renderer/research/tasks/TaskControls';
        import {exportUxMetrics} from './src/renderer/app/ux-metrics';
        window.metrics = () => JSON.parse(exportUxMetrics()).events;
        const taskCenter = {rows: [], sources: [], counts: {current: 0, pending: 0, completed: 0, failed: 0},
          pendingApprovalCount: 0, partial: false, loading: false, label: '任务', summary: '暂无任务', reload: () => {}};
        import { PilotSection } from './src/renderer/settings/sections/PilotSection';
        import { BEFORE_NAVIGATE, requestNavigation } from './src/renderer/app/navigation-guard';
        const root = createRoot(document.getElementById('root'));
        const render = child => root.render(React.createElement(MotionConfig, {reducedMotion: 'always'},
          React.createElement(LazyMotion, {features: domMax, strict: true}, child)));
        window.listeners = new Set();
        window.chatListeners = new Set();
        window.calls = [];
        window.opened = [];
        window.makeData = (projectId = 'project-a', taskId = 'task-a', chatId = 'chat-a') => {
          const association = (kind, executionId, parentKind, parentExecutionId) => ({
            schemaVersion: 3, taskId, projectId, kind, executionId, parentKind, parentExecutionId,
            nodeBinding: {kind: 'none'}, origin: {kind: 'main', action: 'start', requestId: executionId},
            frozenInputs: {schemaVersion: 1, requestHash: 'a'.repeat(64), manifestHash: 'a'.repeat(64), policyHash: 'a'.repeat(64), versions: []},
            associationState: 'confirmed',
            associationSource: 'direct', manifestHash: 'a'.repeat(64), createdAt: '2026-11-03T00:00:00.000Z'
          });
          const execution = (kind, executionId, parentKind, parentExecutionId, status, artifactIds) => ({
            association: association(kind, executionId, parentKind, parentExecutionId),
            status, stage: kind === 'chat' ? null : kind === 'stage' ? 'discovery' : kind,
            providerId: kind === 'stage' ? 'fixture-provider' : null,
            modelId: kind === 'stage' ? 'fixture-model' : null, error: null, artifacts: artifactIds.map(id => ({id, version: 'a'.repeat(64), versionSource: 'current_inspector', state: 'present'})), telemetry: null,
            startedAt: '2026-11-03T00:00:00.000Z', endedAt: status === 'completed' ? '2026-11-03T00:00:01.000Z' : null
          });
          return {
            task: { schemaVersion: 3, id: taskId, projectId, goal: '验证科研任务 ' + taskId,
              rootAgentRunId: chatId, status: 'active', statusReason: null, deadlineClock: 'continuous',
              createdAt: '2026-11-03T00:00:00.000Z', updatedAt: '2026-11-03T00:00:00.000Z' },
            usage: {
              tokens: {settled: 80, unknown: 100, reserved: 50},
              calls: {models: {total: 3, reserved: 1}, tools: {total: 2, reserved: 0}, children: {total: 1, reserved: 0}},
            },
            executions: [
              execution('chat', chatId, null, null, 'completed', []),
              execution('stage', 'stage-a', 'chat', chatId, 'running', []),
              execution('figure', 'figure-a', 'stage', 'stage-a', 'completed', ['artifact-figure'])
            ],
            graph: {revision: 0, nodes: [], edges: []}, continuationRunId: null, canRestoreApproval: false,
            recoveryIssues: [], eventDelivery: {pending: 0, failed: 0}
          };
        };
        window.deferred = () => {
          let resolve;
          const promise = new Promise(done => { resolve = done; });
          return {promise, resolve};
        };
        window.emit = (taskId = 'task-a', projectId = 'project-a') => {
          for (const listener of [...listeners]) listener({taskId, projectId});
        };
        const record = (method, request, response) => { calls.push({method, request}); return Promise.resolve(response); };
        window.client = {api: {agent: {
          getPilotStatus: () => record('pilot-status', null, window.pilotResponse),
          enablePilot: request => record('pilot-enable', request, window.pilotActionResponse),
          rollbackPilot: () => record('pilot-rollback', null, window.pilotActionResponse)
        }, chat: {onRunEvent: listener => {
          chatListeners.add(listener); return () => chatListeners.delete(listener);
        }}, research: {
          getProject: request => record('project', request, {ok: true, data: {id: request.id, status: 'active', workspacePath: '/workspace'}}),
          listPythonEnvironments: request => record('python-environments', request, {ok: true, data: []}),
          getPythonEnvironmentStatus: request => record('python-status', request, {ok: true, data: {operation: null, environment: null}}),
          getTaskForChat: request => record('chat', request, window.response),
          getTaskDiagnostics: request => record('diagnostics', request, window.response),
          getTaskExecutionDiagnostics: request => {
            calls.push({method: 'observations', request});
            if (window.observationResponse !== null) return Promise.resolve(window.observationResponse);
            const callsPage = window.observationCalls.filter(call => call.sequence > request.afterCallSequence);
            const eventsPage = window.observationEvents.filter(event => event.sequence > request.afterEventSequence);
            const selectedCalls = callsPage.slice(0, request.limit), selectedEvents = eventsPage.slice(0, request.limit);
            return Promise.resolve({ok: true, data: {
              telemetry: window.observationTelemetry, resources: null,
              calls: {calls: selectedCalls, nextSequence: selectedCalls.at(-1)?.sequence ?? request.afterCallSequence, hasMore: callsPage.length > request.limit},
              replay: {events: selectedEvents, nextSequence: selectedEvents.at(-1)?.sequence ?? request.afterEventSequence,
                hasMore: eventsPage.length > request.limit, gap: request.afterEventSequence === 0 ? {throughSequence: 10, historyComplete: false} : null}
            }});
          },
          exportTaskDiagnostics: request => record('diagnostics-export', request, window.exportResponse),
          getTaskFacts: request => record('facts', request, window.factsResponse),
          saveTaskFacts: request => {
            calls.push({method: 'facts-save', request});
            if (window.factSaveDeferred) return window.factSaveDeferred.promise;
            if (window.factSaveError) return Promise.resolve({ok: false, error: {message: window.factSaveError}});
            const snapshot = {contractVersion: 1, taskId: request.taskId, projectId: request.projectId,
              revision: request.expectedRevision + 1, entries: request.entries, createdAt: '2026-11-06T00:00:00.000Z',
              savedBy: {kind: 'user', id: 'window:71'}, snapshotHash: 'a'.repeat(64)};
            window.factHistory.unshift(snapshot);
            window.factsResponse = {ok: true, data: {snapshot, freshness: request.entries.flatMap(entry =>
              entry.sources.map((source, sourceIndex) => ({entryId: entry.id, sourceIndex, state: 'current', reason: null}))),
              authority: 'research_data_only'}};
            return Promise.resolve({ok: true, data: snapshot});
          },
          getTaskFactsHistory: request => record('facts-history', request, {ok: true, data: {
            snapshots: window.factHistory, nextRevision: null, hasMore: false
          }}),
          onTaskUpdated: listener => { listeners.add(listener); return () => listeners.delete(listener); },
          getTaskEvents: request => {
            const events = window.eventRows.filter(event => event.sequence > request.afterSequence);
            const slice = events.slice(0, request.limit);
            return record('events', request, {ok: true, data: {
              events: slice, nextSequence: slice.at(-1)?.sequence ?? request.afterSequence, hasMore: events.length > request.limit, gap: null
            }});
          },
          listTasks: request => record('list', request, window.listResponse),
          pauseTask: request => record('pause', request, window.actionResponse),
          cancelTask: request => record('cancel', request, window.actionResponse),
          continueTask: request => record('continue', request, window.actionResponse),
          restoreTaskApproval: request => record('restore', request, window.actionResponse)
        }}};
        window.mount = (projectId = 'project-a', threadId = 'thread-a', runId = 'chat-a', runStatus = 'running') => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(ResearchTaskProgress, {
            key: projectId + ':' + threadId + ':' + runId, client, projectId, threadId, runId, runStatus,
            onOpenTask: taskId => opened.push(taskId), onOpenArtifact: request => calls.push({method: 'artifact-open', request})
          }))
        ));
        window.mountDrawer = (taskId = 'task-a', projectId = 'project-a', canvasView) => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(ResearchTasksSection, {
            key: projectId, client, projectId, selectedTaskId: taskId, canvasView,
            onOpenArtifact: request => calls.push({method: 'artifact-open', request}),
            onSelectTask: taskId => {
              opened.push(taskId);
              response = {ok: true, data: makeData(projectId, taskId)};
              mountDrawer(taskId, projectId, canvasView);
            }
          }))
        ));
        window.mountManagementTasks = (projectId = 'project-a') => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(ManagementSectionBody, {
            tab: 'tasks', idPrefix: 'mgmt', testIdPrefix: 'mgmt',
            scope: {client, projectId, taskCenter, onOpenLiteratureTask: () => {}, workspacePath: '/workspace', researchTaskId: 'task-a',
              onSelectResearchTask: taskId => opened.push(taskId), onOpenThread: () => {},
              onAskAssistant: () => {}, openSettings: () => {}}
          }))
        ));
        function ManagementHost({projectId}) {
          const [open, setOpen] = React.useState(true);
          const [tab, setTab] = React.useState('tasks');
          const [taskId, setTaskId] = React.useState('task-a');
          const scope = {client, projectId, taskCenter, onOpenLiteratureTask: () => {}, workspacePath: '/workspace', researchTaskId: taskId,
            onSelectResearchTask: next => {
              response = {ok: true, data: makeData(projectId, next)}; setTaskId(next);
            }, onOpenThread: () => {}, onAskAssistant: () => {}, openSettings: () => {}};
          return React.createElement(ManagementScopeProvider, {value: scope},
            React.createElement(ManagementPanel, {open, activeTab: tab, onTabChange: setTab,
              onClose: () => {opened.push('closed'); setOpen(false);}}));
        }
        window.mountManagementHost = (projectId = 'project-a') => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(ManagementHost, {
            key: projectId, projectId
          }))
        ));
        window.mountControls = () => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(TaskControls, {
            client, data: response.data, onChanged: () => calls.push({method: 'changed'})
          }))
        ));
        window.mountPilot = () => flushSync(() => render(
          React.createElement(React.StrictMode, null, React.createElement(PilotSection, {client}))
        ));
        window.navigateProject = () => requestNavigation({
          page: 'chat', projectId: 'project-b', view: 'literature', tool: null,
          openFile: null, assistantOpen: true
        }, () => opened.push('project-b'));
        window.navigationVeto = event => event.preventDefault();
        window.setNavigationVeto = enabled => window[enabled ? 'addEventListener' : 'removeEventListener'](
          BEFORE_NAVIGATE, navigationVeto);
        window.clear = () => flushSync(() => root.render(null));
        window.reset = () => {
          clear();
          setNavigationVeto(false);
          calls = []; opened = [];
          response = {ok: true, data: makeData()};
          actionResponse = {ok: true, data: makeData().task};
          pilotResponse = {ok: true, data: {settings: {enabled: true, profile: 'read-only',
            circuitOpen: false, breakerReason: null, failureStreak: 0, maxFailureStreak: 3}, lastRun: null}};
          pilotActionResponse = {ok: true, data: pilotResponse.data};
          factSaveError = null; factSaveDeferred = null; factHistory = [];
          observationResponse = null; observationTelemetry = null;
          exportResponse = {ok: true, data: {path: '/local/diagnostics/task.json', size: 512, sha256: 'c'.repeat(64),
            createdAt: '2026-11-06T00:00:00.000Z', redacted: true, externalTrace: 'not_exported'}};
          observationCalls = Array.from({length: 51}, (_, i) => ({sequence: i + 1, runId: 'chat-a', callId: 'measured-call-' + (i + 1),
            kind: 'model', state: 'unknown', reservedTokens: 100, actualTokens: null,
            createdAt: '2026-11-06T00:00:00.000Z', settledAt: null,
            invocation: i === 0 ? {startedAt: '2026-11-06T00:00:00.000Z', durationMs: 17, status: 'failed'} : null}));
          observationEvents = Array.from({length: 51}, (_, i) => ({sequence: i + 11, type: 'assistant_block',
            toolCallId: 'tool-call-' + (i + 1), status: 'error', failed: true, createdAt: '2026-11-06T00:00:00.000Z'}));
          factsResponse = {ok: true, data: {snapshot: null, freshness: [], authority: 'research_data_only'}};
          listResponse = {ok: true, data: {tasks: [makeData().task], nextTaskId: 'task-a', hasMore: false}};
          eventRows = Array.from({length: 51}, (_, index) => ({
            schemaVersion: 1, eventId: 'event-' + (index + 1), streamId: 'task:task-a', projectId: 'project-a',
            taskId: 'task-a', runId: 'stage-a', sequence: index + 1, eventType: 'call_settled',
            actor: {kind: 'main', id: 'task-ledger'}, correlationId: 'task-a', causationId: null,
            payloadHash: 'a'.repeat(64), payloadRef: null,
            payload: {taskId: 'task-a', executionKind: 'stage', executionId: 'stage-a',
              callId: 'call-' + (index + 1), state: 'settled', reason: null},
            createdAt: '2026-11-03T00:00:01.000Z'
          }));
        };
        reset();
      `,
      resolveDir: process.cwd(), loader: 'js'
    },
    outfile: join(directory, 'tasks.js'), bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent'
  });
  const cssDirectory = join(process.cwd(), 'dist/renderer/assets');
  const css = readdirSync(cssDirectory).filter(name => name.endsWith('.css'))
    .map(name => readFileSync(join(cssDirectory, name), 'utf8')).join('\n') + '\n' +
    readFileSync(join(process.cwd(), 'src/renderer/management/management-layout.css'), 'utf8');
  writeFileSync(join(directory, 'tasks.css'), css);
  writeFileSync(join(directory, 'index.html'), `<html data-theme="light">${rendererStyleLayers()}<link rel="stylesheet" href="tasks.css">
    <style>body {margin:0;padding:16px;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,sans-serif}
    #root {max-width:680px}</style><div id="root"></div><script src="tasks.js"></script></html>`);
  writeFileSync(join(directory, 'main.cjs'), `
    const {app, BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => {
      const window = new BrowserWindow({show: false, width: 760, height: 680});
      window.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    });
  `);
  app = await _electron.launch({ executablePath: electronPath, args: [join(directory, 'main.cjs')] });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  try {
    if (page && !page.isClosed()) await page.evaluate(() => clear());
    await app?.close();
  }
  finally { if (directory) rmSync(directory, {recursive: true, force: true}); }
  assert.deepEqual(rendererErrors, []);
});

const ready = () => page.getByTestId('task-status').waitFor();
const openDiagnostics = async () => {
  const diagnostic = page.getByTestId('mgmt-task-diagnostics');
  if (await diagnostic.getAttribute('open') === null) await diagnostic.locator(':scope > summary').click();
  await expect(diagnostic).toHaveAttribute('open', '');
};

test('runs task rows preserve unsaved facts and keyboard selection keeps the authoritative task identity', async () => {
  await page.evaluate(() => {
    reset(); listResponse.data.tasks.push(makeData('project-a', 'task-b').task);
    mountDrawer('task-a', 'project-a', 'runs');
  });
  await ready();
  await expect(page.getByTestId('mgmt-task-select')).toHaveCount(0);
  await expect(page.getByTestId('canvas-task-row-task-a')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('mgmt-task-fact-content').fill('保留当前任务事实草稿');
  const next = page.getByTestId('canvas-task-row-task-b');
  await next.focus();
  await page.keyboard.press('Enter');
  const discard = page.getByTestId('mgmt-editor-discard');
  await expect(discard).toBeVisible();
  assert.deepEqual(await page.evaluate(() => opened), []);
  await discard.getByRole('button', {name: '继续编辑', exact: true}).click();
  await expect(page.getByTestId('mgmt-task-fact-content')).toHaveValue('保留当前任务事实草稿');
  await expect(page.getByTestId('canvas-task-row-task-a')).toHaveAttribute('aria-pressed', 'true');
  await next.focus();
  await page.keyboard.press('Enter');
  await discard.getByRole('button', {name: '放弃修改并继续', exact: true}).click();
  await expect(next).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('canvas-task-detail')).toContainText('验证科研任务 task-b');
  await expect(page.getByTestId('mgmt-task-fact-content')).toHaveValue('');
  assert.deepEqual(await page.evaluate(() => opened), ['task-b']);
  assert.deepEqual(await page.evaluate(() => calls.filter(row => row.method === 'diagnostics').at(-1).request),
    {projectId: 'project-a', taskId: 'task-b'});
});

test('runs task list retains cursor coverage and can retry while a selected task is outside loaded pages', async () => {
  await page.evaluate(() => {
    reset(); listResponse.data.hasMore = true;
    response = {ok: true, data: makeData('project-a', 'task-z')};
    mountDrawer('task-z', 'project-a', 'runs');
  });
  await ready();
  const list = page.getByTestId('canvas-task-list');
  await expect(list).toContainText('已加载 1 项 / 还有更多');
  await expect(list).toContainText('当前任务尚未在已加载列表中');
  await expect(page.getByTestId('canvas-task-detail')).toContainText('验证科研任务 task-z');
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [makeData('project-a', 'task-b').task], nextTaskId: 'task-b', hasMore: false}};
    const more = document.querySelector('[data-testid="mgmt-task-list-more"]');
    more.click(); more.click();
  });
  await expect(list).toContainText('已加载 2 项');
  await expect(list.getByRole('button')).toHaveCount(2);
  await expect(page.getByTestId('mgmt-task-list-more')).toHaveCount(0);
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'list' && row.request.afterTaskId === 'task-a').length), 1);
  await page.evaluate(() => {
    listResponse = {ok: false, error: {message: '任务列表读取失败'}};
    for (const listener of listeners) listener({projectId: 'project-a', taskId: 'task-z'});
  });
  await expect(list.getByRole('alert')).toHaveText('任务列表读取失败');
  await expect(page.getByTestId('canvas-task-detail')).toContainText('验证科研任务 task-z');
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [makeData('project-a', 'task-z').task], nextTaskId: 'task-z', hasMore: false}};
  });
  await list.getByRole('button', {name: '重试任务列表', exact: true}).click();
  await expect(page.getByTestId('canvas-task-row-task-z')).toHaveAttribute('aria-pressed', 'true');
  await expect(list).not.toContainText('当前任务尚未在已加载列表中');
  await expect(list.getByRole('alert')).toHaveCount(0);
});

test('runs task list uses a 260px master column and stacks in a narrow canvas in both themes', async () => {
  try {
    for (const theme of ['light', 'dark']) {
      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1100, 850));
      await page.evaluate(theme => {
        document.documentElement.dataset.theme = theme;
        document.getElementById('root').style.maxWidth = '1000px';
        reset(); listResponse.data.tasks[0].goal = '需要完整换行的任务目标'.repeat(12);
        mountDrawer('task-a', 'project-a', 'runs');
      }, theme);
      await ready();
      const list = page.getByTestId('canvas-task-list');
      const detail = page.getByTestId('canvas-task-detail');
      await expect.poll(async () => (await list.boundingBox()).width).toBe(260);
      let listBox = await list.boundingBox();
      let detailBox = await detail.boundingBox();
      assert.ok(detailBox.x >= listBox.x + listBox.width);
      assert.ok(Math.abs(detailBox.y - listBox.y) <= 1);
      await page.getByTestId('canvas-task-row-task-a').focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByTestId('canvas-task-row-task-a')).toBeFocused();
      assert.notEqual(await page.getByTestId('canvas-task-row-task-a').evaluate(element => getComputedStyle(element).outlineStyle), 'none');
      await page.screenshot({path: join(artifacts, 'runs-wide-' + theme + '.png')});

      await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(620, 850));
      await expect.poll(async () => {
        const master = await list.boundingBox();
        const selected = await detail.boundingBox();
        return selected.y >= master.y + master.height;
      }).toBe(true);
      listBox = await list.boundingBox();
      detailBox = await detail.boundingBox();
      assert.ok(Math.abs(detailBox.x - listBox.x) <= 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.screenshot({path: join(artifacts, 'runs-narrow-' + theme + '.png')});
    }
  } finally {
    await page.evaluate(() => {
      clear(); document.getElementById('root').style.maxWidth = '';
      document.documentElement.dataset.theme = 'light';
    });
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(760, 680));
  }
});

test('task controls serialize same-event opposing actions and ignore completion after unmount', async () => {
  for (const [button, status, restore] of [
    ['task-pause', 'active', false],
    ['task-continue', 'interrupted', false], ['task-restore-approval', 'paused', true]
  ]) {
    await page.evaluate(({status, restore}) => {
      reset(); window.actionGate = deferred(); actionResponse = actionGate.promise;
      response.data.task.status = status; response.data.continuationRunId = 'stage-a';
      response.data.canRestoreApproval = restore; mountControls();
    }, {status, restore});
    await page.getByTestId(button).waitFor();
    await page.evaluate(button => {
      const selected = document.querySelector('[data-testid="' + button + '"]');
      selected.click(); selected.click();
      document.querySelector('[data-testid="task-cancel"]')?.click();
    }, button);
    await page.getByTestId('task-action-pending').waitFor();
    assert.equal(await page.evaluate(() => calls.filter(row =>
      ['pause', 'cancel', 'continue', 'restore'].includes(row.method)).length), 1);
    await page.evaluate(() => {clear(); actionGate.resolve({ok: true, data: makeData().task});});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'changed').length), 0);
  }
});

test('task cancellation requires a deliberate confirmation for the current task', async () => {
  await page.evaluate(() => {
    reset(); window.actionGate = deferred(); actionResponse = actionGate.promise; mountControls();
  });
  const panel = page.getByTestId('task-cancel-dialog-panel');
  const cancelCalls = () => page.evaluate(() => calls.filter(row => row.method === 'cancel'));
  await expect(page.getByTestId('task-cancel')).toHaveAccessibleName('终止任务');
  await page.getByTestId('task-cancel').click();
  await expect(page.getByTestId('task-cancel-dialog-confirm')).toHaveAccessibleName('终止任务');
  await expect(page.getByTestId('task-cancel-dialog-cancel')).toHaveAccessibleName('保留任务');
  await expect(page.getByTestId('task-cancel-dialog-message')).toContainText('验证科研任务 task-a');
  await expect(panel).toContainText('不撤销已完成的操作');
  await expect(page.getByTestId('task-cancel-dialog-cancel')).toBeFocused();
  assert.deepEqual(await cancelCalls(), []);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.getByTestId('task-cancel')).toBeFocused();
  assert.deepEqual(await cancelCalls(), []);
  await page.getByTestId('task-cancel').click();
  await page.getByTestId('task-cancel-dialog-cancel').click();
  await expect(panel).toBeHidden();
  assert.deepEqual(await cancelCalls(), []);

  await page.getByTestId('task-cancel').click();
  await page.evaluate(() => {response.data.task.status = 'cancelled'; mountControls();});
  await expect(panel).toBeHidden();
  await page.evaluate(() => {response.data.task.status = 'active'; mountControls();});
  await expect(panel).toBeHidden();
  await page.getByTestId('task-cancel').click();
  await page.evaluate(() => {response = {ok: true, data: makeData('project-b', 'task-b')}; mountControls();});
  await expect(panel).toBeHidden();
  assert.deepEqual(await cancelCalls(), []);

  await page.getByTestId('task-cancel').click();
  await expect(page.getByTestId('task-cancel-dialog-message')).toContainText('验证科研任务 task-b');
  await page.evaluate(() => {
    const confirm = document.querySelector('[data-testid="task-cancel-dialog-confirm"]');
    confirm.click(); confirm.click();
  });
  await page.getByTestId('task-action-pending').waitFor();
  assert.deepEqual(await cancelCalls(), [{method: 'cancel', request: {projectId: 'project-b', taskId: 'task-b'}}]);
  await page.evaluate(() => {clear(); actionGate.resolve({ok: true, data: makeData('project-b', 'task-b').task});});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'changed').length), 0);

  await page.evaluate(() => {
    reset();
    const opener = document.createElement('button');
    opener.dataset.testid = 'task-owner-opener';
    document.body.append(opener);
    opener.focus();
    mountControls();
    document.querySelector('[data-testid="task-cancel"]').click();
  });
  try {
    await expect(page.getByTestId('task-cancel-dialog-cancel')).toBeFocused();
    await page.evaluate(() => clear());
    await expect(page.getByTestId('task-owner-opener')).toBeFocused();
  } finally {
    await page.evaluate(() => {clear(); document.querySelector('[data-testid="task-owner-opener"]').remove();});
  }
});

test('facts submit and state changes lock synchronously and failed saves retain the authored fields', async () => {
  await page.evaluate(() => {
    reset(); factSaveDeferred = deferred();
    listResponse.data.tasks.push(makeData('project-a', 'task-b').task); mountDrawer();
  });
  await chooseOption(page.getByTestId('mgmt-task-fact-kind'), 'correction');
  await page.getByTestId('mgmt-task-fact-content').fill('保持这份纠正的原文');
  await page.getByTestId('mgmt-task-select').click();
  await page.locator('[role="option"][data-value="task-b"]').waitFor();
  await page.evaluate(() => {
    const taskOption = document.querySelector('[role="option"][data-value="task-b"]');
    const form = document.querySelector('[data-testid="mgmt-task-fact-save"]').form;
    form.requestSubmit(); form.requestSubmit();
    taskOption.click();
  });
  await expect(page.getByTestId('mgmt-task-select')).toBeDisabled();
  await page.waitForFunction(() => calls.some(row => row.method === 'facts-save'));
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'facts-save').length), 1);
  assert.deepEqual(await page.evaluate(() => opened), []);
  await page.evaluate(() => factSaveDeferred.resolve({ok: false, error: {message: 'revision changed'}}));
  await page.getByRole('alert').filter({hasText: 'revision changed'}).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '保持这份纠正的原文');
  assert.equal(await choiceValue(page.getByTestId('mgmt-task-fact-kind')), 'correction');
  await page.evaluate(() => {
    reset(); factSaveDeferred = deferred();
    factsResponse.data.snapshot = {revision: 1, entries: [{
      id: 'fact-a', kind: 'constraint', content: '已保存约束', state: 'active',
      sources: [{kind: 'user', locator: '实际录入'}]
    }]}; mountDrawer();
  });
  await page.getByRole('button', {name: '标记完成', exact: true}).waitFor();
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')].filter(button =>
      ['标记完成', '标记已替代'].includes(button.textContent));
    buttons[0].click(); buttons[1].click();
  });
  await page.waitForFunction(() => calls.some(row => row.method === 'facts-save'));
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'facts-save').length), 1);
  await page.evaluate(() => factSaveDeferred.resolve({ok: false, error: {message: 'state write failed'}}));
  await page.getByRole('alert').filter({hasText: 'state write failed'}).waitFor();
});

test('facts draft protects task selection, native unload and composed project navigation', async () => {
  await page.evaluate(() => {
    reset(); listResponse.data.tasks.push(makeData('project-a', 'task-b').task); mountDrawer();
  });
  await page.getByTestId('mgmt-task-fact-content').fill('切换前保留的任务事实');
  assert.equal(await page.evaluate(() => {
    const event = new Event('beforeunload', {cancelable: true});
    return !window.dispatchEvent(event);
  }), true);
  await chooseOption(page.getByTestId('mgmt-task-select'), 'task-b');
  const discard = page.getByTestId('mgmt-editor-discard');
  await discard.waitFor();
  assert.deepEqual(await page.evaluate(() => opened), []);
  await discard.getByRole('button', {name: '继续编辑', exact: true}).click();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '切换前保留的任务事实');
  assert.equal(await choiceValue(page.getByTestId('mgmt-task-select')), 'task-a');
  await page.evaluate(() => {setNavigationVeto(true); navigateProject();});
  await expect(discard).toHaveCount(0);
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '切换前保留的任务事实');
  assert.deepEqual(await page.evaluate(() => opened), []);
  await page.evaluate(() => {setNavigationVeto(false); navigateProject();});
  await discard.getByRole('button', {name: '放弃修改并继续', exact: true}).click();
  assert.deepEqual(await page.evaluate(() => opened), ['project-b']);
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '');
});

test('actual management drawer tabs preserve facts until an explicit discard', async () => {
  await page.evaluate(() => {reset(); mountManagementHost();});
  await page.getByTestId('mgmt-task-fact-content').fill('管理分区内的任务事实');
  const tab = page.getByTestId('mgmt-tab-memory');
  await tab.focus();
  await page.keyboard.press('Home');
  const discard = page.getByTestId('mgmt-editor-discard');
  await discard.waitFor();
  await discard.getByRole('button', {name: '继续编辑', exact: true}).click();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '管理分区内的任务事实');
  await page.keyboard.press('Escape');
  await discard.waitFor();
  assert.deepEqual(await page.evaluate(() => opened), []);
  await discard.getByRole('button', {name: '继续编辑', exact: true}).click();
  await tab.click();
  await discard.waitFor();
  await discard.getByRole('button', {name: '放弃修改并继续', exact: true}).click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="mgmt-task-fact-content"]'));
  await page.getByTestId('mgmt-tab-tasks').click();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '');
});

test('task and event cursor pages reject repeated same-event loads and manual refresh starts from the first page', async () => {
  await page.evaluate(() => {reset(); listResponse.data.hasMore = true; mountDrawer();});
  await openDiagnostics();
  await page.getByTestId('mgmt-task-events-more').waitFor();
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [makeData('project-a', 'task-b').task], nextTaskId: 'task-b', hasMore: false}};
    const moreTasks = document.querySelector('[data-testid="mgmt-task-list-more"]');
    const moreEvents = document.querySelector('[data-testid="mgmt-task-events-more"]');
    moreTasks.click(); moreTasks.click(); moreEvents.click(); moreEvents.click();
  });
  await page.waitForFunction(() => !document.querySelector('[data-testid="mgmt-task-events-more"]') &&
    !document.querySelector('[data-testid="mgmt-task-list-more"]'));
  assert.equal(await page.getByTestId('mgmt-task-event').count(), 51);
  const taskChoices = await choiceOptions(page.getByTestId('mgmt-task-select'));
  assert.equal(taskChoices.filter(option => option.value === 'task-a').length, 1);
  assert.equal(taskChoices.filter(option => option.value === 'task-b').length, 1);
  await page.evaluate(() => {window.detailRead = deferred(); response = detailRead.promise;});
  const refresh = page.getByTestId('mgmt-task-refresh');
  await refresh.click();
  await expect(refresh).toHaveAttribute('aria-busy', 'true');
  await expect(refresh).toBeDisabled();
  await expect(page.getByTestId('mgmt-task-feedback')).toHaveAttribute('data-action-state', 'pending');
  await expect(page.getByTestId('task-status')).toHaveText('进行中');
  await page.evaluate(() => detailRead.resolve({ok: false, error: {message: '任务详情读取失败'}}));
  await expect(page.getByTestId('mgmt-task-feedback')).toHaveAttribute('data-action-state', 'error');
  await expect(page.getByTestId('mgmt-task-feedback')).toHaveText('任务详情读取失败');
  await expect(page.getByTestId('task-status')).toHaveText('进行中');
  await expect(refresh).toBeEnabled();
  await expect(refresh).not.toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => {response = {ok: true, data: makeData()};});
  await refresh.click();
  await page.waitForFunction(() => calls.filter(row => row.method === 'events').at(-1).request.afterSequence === 0);
  await page.getByTestId('mgmt-task-events-more').waitFor();
  assert.equal(await page.getByTestId('mgmt-task-event').count(), 50);
  await expect(page.getByTestId('mgmt-task-feedback')).toHaveCount(0);
});

test('pilot enable and rollback share a synchronous lock and settled replies cannot refresh an unmounted section', async () => {
  await page.evaluate(() => {reset(); window.pilotGate = deferred(); pilotActionResponse = pilotGate.promise; mountPilot();});
  await page.getByTestId('settings-pilot-enable').waitFor();
  await page.evaluate(() => {
    const enable = document.querySelector('[data-testid="settings-pilot-enable"]');
    enable.click(); enable.click(); document.querySelector('[data-testid="settings-pilot-rollback"]').click();
  });
  await page.waitForFunction(() => calls.some(row => row.method === 'pilot-enable'));
  assert.equal(await page.evaluate(() => calls.filter(row => ['pilot-enable', 'pilot-rollback'].includes(row.method)).length), 1);
  await page.evaluate(() => pilotGate.resolve({ok: false, error: {message: 'pilot operation failed'}}));
  await page.getByTestId('settings-pilot-action-error').waitFor();
  assert.equal(await page.getByTestId('settings-pilot-profile').isDisabled(), false);
  await page.evaluate(() => {
    window.pilotGate = deferred(); pilotActionResponse = pilotGate.promise;
    document.querySelector('[data-testid="settings-pilot-rollback"]').click();
    document.querySelector('[data-testid="settings-pilot-enable"]').click();
  });
  await page.waitForFunction(() => calls.some(row => row.method === 'pilot-rollback'));
  assert.equal(await page.evaluate(() => calls.filter(row => ['pilot-enable', 'pilot-rollback'].includes(row.method)).length), 2);
  const reads = await page.evaluate(() => calls.filter(row => row.method === 'pilot-status').length);
  await page.evaluate(() => {clear(); pilotGate.resolve({ok: true, data: pilotResponse.data});});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'pilot-status').length), reads);
});

test('assistant reads authoritative usage and progress, handles keyboard detail entry and scoped notifications', async () => {
  await page.evaluate(() => { reset(); mount(); });
  await ready();
  assert.equal(await page.getByTestId('task-progress').innerText(), '执行已完成 2 / 3 次');
  await expect(page.getByTestId('task-current-stage')).toContainText('发现');
  await expect(page.getByTestId('task-latest-progress')).toContainText('绘图');
  await expect(page.getByTestId('task-usage')).toBeHidden();
  await page.getByTestId('task-outcome-artifact-figure').click();
  assert.deepEqual(await page.evaluate(() => calls.find(row => row.method === 'artifact-open').request),
    {projectId: 'project-a', artifactId: 'artifact-figure', expectedVersion: 'a'.repeat(64)});
  await page.getByText('用量与调用', {exact: true}).click();
  await expect(page.getByTestId('task-usage')).toBeVisible();
  await expect.poll(() => page.getByTestId('task-usage').innerText()).toContain('已知 80');
  const text = await page.getByTestId('task-usage').innerText();
  for (const expected of ['已知 80', '未知 100', '预留 50', '模型 3']) assert.ok(text.includes(expected), JSON.stringify({text,expected}));
  const details = page.getByTestId('assistant-task-details');
  await details.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => opened), ['task-a']);
  const previous = await page.evaluate(() => calls.length);
  await page.evaluate(() => { for (let index = 0; index < 5; index++) mount(); emit('other-task'); emit('task-a', 'other-project'); });
  assert.equal(await page.evaluate(() => calls.length), previous);
  await page.evaluate(() => {window.progressRead = deferred(); response = progressRead.promise; emit();});
  const feedback = page.getByTestId('assistant-task-feedback');
  await expect(feedback).toHaveAttribute('data-action-state', 'pending');
  await expect(feedback).toHaveText('正在更新任务进度…');
  await expect(page.getByTestId('task-status')).toHaveText('进行中');
  await page.evaluate(() => progressRead.resolve({ok: false, error: {message: '当前任务进度读取失败'}}));
  await expect(feedback).toHaveAttribute('data-action-state', 'error');
  await expect(feedback).toHaveText('当前任务进度读取失败');
  await expect(page.getByTestId('task-status')).toHaveText('进行中');
  await expect(page.getByTestId('task-controls')).toHaveCount(0);
  await page.evaluate(() => {
    response = {ok: true, data: {...makeData(), usage: {...makeData().usage,
      tokens: {...makeData().usage.tokens, settled: 95}}}};
  });
  await page.getByRole('button', {name: '重试读取任务', exact: true}).click();
  await page.getByText('已知 95 tokens', {exact: true}).waitFor();
  await expect(feedback).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => calls.filter(row => row.method === 'chat').at(-1).request),
    {projectId: 'project-a', threadId: 'thread-a', runId: 'chat-a'});
  await page.evaluate(() => clear());
  assert.equal(await page.evaluate(() => listeners.size), 0);
});


test('task telemetry records anonymous transitions and actual recovery without private identities', async () => {
  await page.evaluate(() => {reset(); mount();});
  await ready();
  const initial = await page.evaluate(() => metrics().length);
  await page.evaluate(() => {response.data.task.status='failed'; response.data.task.statusReason='synthetic failure'; emit();});
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-status','failed');
  await page.evaluate(() => {response.data.task.status='active'; response.data.task.statusReason=null; emit();});
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-status','active');
  await page.evaluate(() => {
    response.data.task.status='cancelled'; response.data.task.statusReason='research_task_cleanup_pending'; emit();
  });
  await expect(page.getByTestId('task-status')).toHaveText('正在取消');
  await page.evaluate(() => {response.data.task.statusReason='research_task_cleanup_failed'; emit();});
  await expect(page.getByTestId('task-status')).toHaveText('资源清理未确认');
  await page.evaluate(() => {response.data.task.statusReason='research_task_cancelled'; emit();});
  await expect(page.getByTestId('task-status')).toHaveText('已取消');
  const events = await page.evaluate(start => metrics().slice(start), initial);
  assert.deepEqual(events.map(event => event.event),[
    'task_state_changed','task_state_changed','error_recovered',
    'task_state_changed','task_state_changed','task_state_changed','error_recovered'
  ]);
  assert.ok(events.every(event => event.surface==='assistant' && Object.keys(event).sort().join(',')==='elapsedMs,event,surface'));
  assert.doesNotMatch(JSON.stringify(events),/task-a|project-a|synthetic failure/);
});

test('first trusted task linkage refreshes an unlinked chat and stale project responses never appear', async () => {
  await page.evaluate(() => { reset(); response = {ok: true, data: null}; mount(); });
  await page.waitForFunction(() => calls.length > 0 && !document.querySelector('[data-testid="assistant-task"]'));
  await page.evaluate(() => { response = {ok: true, data: makeData()}; emit(); });
  await ready();
  await page.evaluate(() => { reset(); window.oldRead = deferred(); response = oldRead.promise; mount(); });
  await page.waitForFunction(() => calls.length > 0);
  await page.evaluate(() => {
    response = {ok: true, data: makeData('project-b', 'task-b', 'chat-b')};
    mount('project-b', 'thread-b', 'chat-b');
  });
  await page.getByText('验证科研任务 task-b', {exact: true}).waitFor();
  await page.evaluate(() => oldRead.resolve({ok: true, data: makeData()}));
  assert.ok(!(await page.getByTestId('assistant-task').innerText()).includes('task-a'));
  await expect(page.getByTestId('assistant-task-feedback')).toHaveCount(0);
});

test('cancellation keeps cleanup pending after terminal invalidation and displays persistent cleanup failure', async () => {
  await page.evaluate(() => { reset(); window.cleanup = deferred(); actionResponse = cleanup.promise; mount(); });
  await ready();
  await page.getByTestId('task-cancel').click();
  await page.getByTestId('task-cancel-dialog-confirm').click();
  await page.getByTestId('task-action-pending').waitFor();
  await page.evaluate(() => {
    const data = makeData();
    data.task.status = 'cancelled';
    data.task.statusReason = 'research_task_cleanup_pending';
    data.continuationRunId = 'stage-a';
    response = {ok: true, data}; emit();
  });
  await expect(page.getByTestId('task-status')).toHaveText('正在取消');
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-status', 'cancelled');
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-action-state', 'pending');
  assert.equal(await page.getByTestId('task-continue').count(), 0);
  assert.ok((await page.getByTestId('task-action-pending').innerText()).includes('等待资源清理'));
  await page.evaluate(() => {
    response.data.task.statusReason = 'research_task_cleanup_failed';
    cleanup.resolve({ok: false, error: {message: 'research_task_cleanup_failed'}});
  });
  await page.getByRole('alert').filter({hasText: 'research_task_cleanup_failed'}).waitFor();
  await page.getByTestId('task-reason').waitFor();
  await expect(page.getByTestId('task-status')).toHaveText('资源清理未确认');
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-status', 'cancelled');
  await expect(page.getByTestId('task-status')).toHaveAttribute('data-action-state', 'error');
  assert.equal(await page.getByTestId('task-action-pending').count(), 0);
  assert.equal(await page.getByTestId('task-continue').count(), 0);
  await page.evaluate(() => {
    listResponse.data.tasks = [
      {...response.data.task, id: 'cleanup-pending', goal: '等待清理', statusReason: 'research_task_cleanup_pending'},
      {...response.data.task, id: 'cleanup-failed', goal: '清理待确认', statusReason: 'research_task_cleanup_failed'},
      {...response.data.task, id: 'confirmed-cancelled', goal: '取消已确认', statusReason: 'research_task_cancelled'}
    ];
    mountDrawer('task-a', 'project-a', 'runs');
  });
  for (const [id, label] of [
    ['cleanup-pending', '正在取消'], ['cleanup-failed', '资源清理未确认'], ['confirmed-cancelled', '已取消']
  ]) {
    await expect(page.getByTestId(`canvas-task-row-${id}`)).toContainText(label);
  }
  await page.evaluate(() => mountDrawer());
  const options = await choiceOptions(page.getByTestId('mgmt-task-select'));
  for (const label of ['等待清理 / 正在取消', '清理待确认 / 资源清理未确认', '取消已确认 / 已取消']) {
    assert.equal(options.filter(option => option.label === label).length, 1);
  }
  assert.deepEqual(await page.evaluate(() => listResponse.data.tasks.map(task => task.status)), ['cancelled', 'cancelled', 'cancelled']);
});

test('persisted cleanup blocks recovery after remount until cancellation is confirmed', async () => {
  for (const reason of ['research_task_cleanup_pending', 'research_task_cleanup_failed']) {
    await page.evaluate(reason => {
      reset(); response.data.task.status = 'cancelled'; response.data.task.statusReason = reason;
      response.data.continuationRunId = 'stage-a'; mountControls(); clear(); mountControls();
    }, reason);
    assert.equal(await page.getByTestId('task-continue').count(), 0);
    if (reason === 'research_task_cleanup_pending') {
      await expect(page.getByTestId('task-controls')).toHaveAttribute('aria-busy', 'true');
      await expect(page.getByTestId('task-action-pending')).toContainText('等待资源清理');
    } else {
      await expect(page.getByRole('alert')).toContainText(reason);
      assert.equal(await page.getByTestId('task-action-pending').count(), 0);
    }
    await page.evaluate(() => {response.data.canRestoreApproval = true; clear(); mountControls();});
    assert.equal(await page.getByTestId('task-restore-approval').count(), 0);
    assert.equal(await page.evaluate(() => calls.filter(row => ['continue', 'restore'].includes(row.method)).length), 0);
  }
  await page.evaluate(() => {
    reset(); response.data.task.status = 'cancelled'; response.data.task.statusReason = 'research_task_cancelled';
    response.data.continuationRunId = 'stage-a'; mountControls();
  });
  await page.getByTestId('task-continue').click();
  await page.waitForFunction(() => calls.some(row => row.method === 'continue'));
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'continue').length), 1);
});

test('T3 continuation and approval restoration only dispatch explicit actions with the original task identity', async t => {
  await page.evaluate(() => {
    reset();
    const data = makeData(); data.task.status = 'interrupted'; data.continuationRunId = 'stage-a';
    response = {ok: true, data}; mount();
  });
  await ready();
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === 'continue').length), 0);
  await page.getByTestId('task-continue').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => calls.some(call => call.method === 'continue'));
  const request = await page.evaluate(() => calls.find(call => call.method === 'continue').request);
  assert.equal(request.taskId, 'task-a');
  assert.equal(request.projectId, 'project-a');
  assert.equal(request.runId, 'stage-a');
  assert.match(request.requestId, /^[0-9a-f-]{36}$/u);
  await page.evaluate(() => {
    reset();
    const data = makeData(); data.task.status = 'paused'; data.canRestoreApproval = true; data.continuationRunId = 'stage-a';
    response = {ok: true, data}; mount();
  });
  await ready();
  assert.equal(await page.getByTestId('task-continue').count(), 0);
  const report = await recordActivations(page);
  await page.getByTestId('task-restore-approval').click();
  await page.waitForFunction(() => calls.some(call => call.method === 'restore'));
  assert.deepEqual(await page.evaluate(() => calls.filter(call => call.method === 'restore').map(call => call.request)),
    [{taskId: 'task-a', projectId: 'project-a'}]);
  await report(t);
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === 'continue').length), 0);
});

test('management renders parent execution tree, artifact IDs and cursor event replay without duplicate calls', async () => {
  await page.evaluate(() => { reset(); mountDrawer(); });
  await ready();
  await expect(page.getByTestId('mgmt-task-tree')).toBeHidden();
  await expect(page.getByTestId('task-outcome-artifact-figure')).toBeVisible();
  await openDiagnostics();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-event"]').length === 50);
  assert.equal(await page.getByTestId('mgmt-task-execution').count(), 3);
  await expect(page.getByTestId('mgmt-task-tree')).toContainText('fixture-provider / fixture-model', {useInnerText: true});
  const tree = await page.getByTestId('mgmt-task-tree').innerText();
  assert.ok(tree.includes('fixture-provider / fixture-model'));
  assert.ok(tree.includes('artifact-figure'));
  assert.ok(tree.includes('耗时 1,000 ms'));
  assert.equal(await page.getByTestId('mgmt-task-tree').locator('ol ol ol').count(), 1);
  await page.getByTestId('mgmt-task-events-more').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-event"]').length === 51);
  const cursors = await page.evaluate(() => calls.filter(call => call.method === 'events').map(call => call.request.afterSequence));
  assert.ok(cursors.includes(50));
  const previous = await page.evaluate(() => calls.length);
  await page.evaluate(() => mountDrawer());
  assert.equal(await page.evaluate(() => calls.length), previous);
  await page.evaluate(() => {
    eventRows.push({...eventRows[0], eventId: 'event-52', sequence: 52, eventType: 'call_unknown',
      payload: {...eventRows[0].payload, callId: 'call-52', state: 'unknown'}}); emit();
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-event"]').length === 52);
  assert.equal(await page.getByText('#52 调用消费未知', {exact: true}).count(), 1);
});

test('null tasks, failed reads and mismatched task identity remain explicit; drawer state clears across projects', async () => {
  await page.evaluate(() => { reset(); response = {ok: false, error: {message: 'task read failed'}}; mount(); });
  await page.getByRole('alert').filter({hasText: 'task read failed'}).waitFor();
  await page.evaluate(() => { response = {ok: true, data: makeData('foreign')}; });
  await page.getByRole('button', {name: '重试读取任务'}).click();
  await page.getByText('research_task_diagnostics_identity_mismatch', {exact: true}).waitFor();
  assert.equal(await page.getByTestId('task-usage').count(), 0);
  await page.evaluate(() => { reset(); mountDrawer(); });
  await ready();
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [], nextTaskId: null, hasMore: false}};
    mountDrawer(null, 'project-b');
  });
  await page.getByText('当前项目还没有科研任务。', {exact: true}).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-detail').count(), 0);
  assert.ok(!(await page.getByTestId('mgmt-research-tasks').innerText()).includes('artifact-figure'));
});

test('project task cursor loads another page and new-task invalidation refreshes the first page', async () => {
  await page.evaluate(() => {
    reset();
    listResponse.data.hasMore = true;
    mountDrawer(null);
  });
  await page.getByTestId('mgmt-task-list-more').waitFor();
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [makeData('project-a', 'task-b', 'chat-b').task], nextTaskId: 'task-b', hasMore: false}};
  });
  await page.getByTestId('mgmt-task-list-more').click();
  await expect.poll(async () => (await choiceOptions(page.getByTestId('mgmt-task-select'))).map(option => option.value))
    .toEqual(['', 'task-a', 'task-b']);
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === 'list').at(-1).request.afterTaskId), 'task-a');
  await page.evaluate(() => {
    listResponse = {ok: true, data: {tasks: [makeData('project-a', 'task-c', 'chat-c').task], nextTaskId: 'task-c', hasMore: false}};
    emit('task-c');
  });
  await expect.poll(async () => (await choiceOptions(page.getByTestId('mgmt-task-select'))).map(option => option.value))
    .toEqual(['', 'task-c']);
  assert.equal(await page.evaluate(() => calls.filter(call => call.method === 'list').at(-1).request.afterTaskId), null);
  assert.equal((await choiceOptions(page.getByTestId('mgmt-task-select'))).some(option => option.value === 'task-b'), false);
  await page.evaluate(() => { mountDrawer('task-c'); });
  await page.getByText('research_task_diagnostics_identity_mismatch', {exact: true}).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-tree').count(), 0);
});

test('management tasks load without project model budget controls and retain task usage', async () => {
  await page.evaluate(() => { reset(); mountManagementTasks(); });
  await ready();
  await openDiagnostics();
  await page.getByTestId('mgmt-task-tree').waitFor();
  await page.getByTestId('mgmt-task-category-python').click();
  await page.getByText('暂无环境记录', {exact: true}).waitFor();
  await page.getByTestId('mgmt-task-category-research').click();
  await openDiagnostics();
  assert.equal(await page.getByTestId('mgmt-project-budget').count(), 0);
  assert.equal(await page.getByText('项目模型预算', {exact: true}).count(), 0);
  const usage = await page.getByTestId('task-usage').innerText();
  for (const expected of ['已知 80', '未知 100', '预留 50', '模型 3']) assert.ok(usage.includes(expected));
  assert.deepEqual(await page.evaluate(() => [...new Set(calls.map(call => call.method))].sort()),
    ['diagnostics', 'events', 'facts', 'list', 'project', 'python-environments', 'python-status']);
  await page.evaluate(() => clear());
  assert.equal(await page.evaluate(() => listeners.size + chatListeners.size), 0);
});

test('light and dark task layouts remain readable in narrow assistant and scrolling drawer', async () => {
  const auditSource = readFileSync(join(process.cwd(), 'scripts/ui-audit/clip-audit.js'), 'utf8');
  const receipts = [];
  for (const theme of ['light', 'dark']) {
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(380, 680));
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; reset(); mount(); }, theme);
    await ready();
    await page.getByTestId('task-pause').hover();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.equal(await page.getByTestId('task-pause').evaluate(element => parseFloat(getComputedStyle(element).fontSize) >= 12), true);
    await page.screenshot({path: join(artifacts, 'assistant-' + theme + '.png')});
    receipts.push({theme, surface: 'assistant', ...await page.evaluate(`(${auditSource})({viewport: true, root: '#root'})`)});
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(720, 560));
    await page.evaluate(() => mountDrawer());
    await ready();
    await openDiagnostics();
    await page.getByTestId('mgmt-task-events-more').scrollIntoViewIfNeeded();
    await page.screenshot({path: join(artifacts, 'drawer-' + theme + '.png')});
    receipts.push({theme, surface: 'drawer', ...await page.evaluate(`(${auditSource})({viewport: true, root: '#root'})`)});
  }
  writeFileSync(join(artifacts, 'clip-audit.json'), JSON.stringify(receipts, null, 2));
  for (const receipt of receipts) assert.equal(receipt.cut, 0);
});

test('review queries show truthful task execution status and only complete coverage counts as finished', async () => {
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(720, 680));
  for (const [status, label, completed] of [
    ['complete', '检索完成', 2], ['partial', '检索覆盖不完整', 1], ['cancelling', '正在取消', 1]
  ]) {
    await page.evaluate(status => {
      reset();
      const data = makeData();
      data.executions[2] = {
        ...data.executions[2], association: {
          ...data.executions[2].association, kind: 'review_search', executionId: 'actual-query-id',
          parentKind: 'chat', parentExecutionId: 'chat-a', associationSource: 'chat_dispatch'
        }, status, stage: null, artifacts: [],
        endedAt: status === 'cancelling' ? null : '2026-11-03T00:00:01.000Z'
      };
      response = {ok: true, data};
      mountDrawer();
    }, status);
    await openDiagnostics();
    const execution = page.getByText('actual-query-id', {exact: true}).locator('..');
    await execution.getByText('综述查询', {exact: true}).waitFor();
    assert.ok((await execution.innerText()).includes(label));
    assert.ok((await page.getByTestId('task-progress').innerText()).includes(`${completed} / 3 次`));
    assert.equal(await execution.getByRole('list', {name: '工件'}).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await page.getByText('actual-query-id', {exact: true}).scrollIntoViewIfNeeded();
  await page.screenshot({path: join(artifacts, 'review-query-cancelling.png')});
});

test('facts panel saves user corrections with fixed revision, retains history and exposes source expiry', async () => {
  await page.evaluate(() => {reset(); mountDrawer();});
  await page.getByTestId('mgmt-task-fact-content').waitFor();
  await chooseOption(page.getByTestId('mgmt-task-fact-kind'), 'correction');
  await page.getByTestId('mgmt-task-fact-content').fill('评估阈值纠正为 5，保留负面结果。');
  await page.getByTestId('mgmt-task-fact-save').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('mgmt-task-fact').waitFor();
  const saved = await page.evaluate(() => calls.find(row => row.method === 'facts-save').request);
  assert.equal(saved.expectedRevision, 0);
  assert.deepEqual(Object.keys(saved).sort(), ['entries', 'expectedRevision', 'projectId', 'taskId']);
  assert.equal(saved.entries[0].kind, 'correction');
  assert.equal(saved.entries[0].sources[0].kind, 'user');
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '');
  await page.getByRole('button', {name: '标记已替代', exact: true}).click();
  await page.getByText('已替代', {exact: true}).waitFor();
  await page.getByRole('button', {name: '修订历史', exact: true}).click();
  await page.getByTestId('mgmt-task-facts-history').getByText(/版本 2/).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-facts-history').locator('details').count(), 2);
  await page.evaluate(() => {
    const entry = factsResponse.data.snapshot.entries[0];
    entry.sources = [{kind: 'artifact', artifactId: 'source-artifact', version: 'b'.repeat(64)}];
    factsResponse.data.freshness = [{entryId: entry.id, sourceIndex: 0, state: 'expired', reason: 'artifact_version_changed'}];
    emit();
  });
  await page.getByText('出处已失效：工件版本已改变', {exact: true}).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
    await page.getByTestId('mgmt-task-facts').scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({path: join(artifacts, `facts-${theme}.png`)});
  }
});

test('facts conflict keeps draft; pending save and late reads cannot cross task/project scopes', async () => {
  await page.evaluate(() => {reset(); factSaveError = 'research_task_facts_revision_conflict'; mountDrawer();});
  await page.getByTestId('mgmt-task-fact-content').fill('保留这个纠正草稿');
  await page.getByTestId('mgmt-task-fact-save').click();
  await page.getByRole('alert').filter({hasText: 'research_task_facts_revision_conflict'}).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '保留这个纠正草稿');
  await page.evaluate(() => {factSaveError = null; factSaveDeferred = deferred();});
  await page.getByTestId('mgmt-task-fact-save').click();
  await page.getByRole('button', {name: '保存中…', exact: true}).waitFor();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').isDisabled(), true);
  await page.evaluate(() => {response = {ok: true, data: makeData('project-b', 'task-b')}; mountDrawer('task-b', 'project-b');});
  await page.getByTestId('mgmt-task-fact-content').waitFor();
  assert.equal(await page.getByTestId('mgmt-task-fact-content').inputValue(), '');
  await page.evaluate(() => factSaveDeferred.resolve({ok: true, data: {revision: 1}}));
  const late = await page.evaluate(() => calls.filter(row => row.method === 'facts').map(row => row.request));
  assert.equal(late.at(-1).projectId, 'project-b');
  await page.evaluate(() => {
    reset(); window.oldFactsRead = deferred(); factsResponse = oldFactsRead.promise; mountDrawer();
    factsResponse = {ok: true, data: {snapshot: null, freshness: [], authority: 'research_data_only'}};
    response = {ok: true, data: makeData('project-b', 'task-b')}; mountDrawer('task-b', 'project-b');
    oldFactsRead.resolve({ok: true, data: {snapshot: {revision: 99, entries: [{id: 'old', kind: 'constraint', state: 'active', content: 'OLD PRIVATE FACT', sources: []}]}, freshness: []}});
  });
  await page.getByText('尚无任务事实。', {exact: true}).waitFor();
  assert.equal(await page.getByText('OLD PRIVATE FACT', {exact: true}).count(), 0);
});

test('execution drill is lazy and keyboard accessible, pages calls/events independently and refreshes true telemetry', async () => {
  await page.evaluate(() => {reset(); mountDrawer();});
  await ready();
  await openDiagnostics();
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'observations').length), 0);
  const summary = page.getByText('调用与观测', {exact: true}).first();
  await summary.scrollIntoViewIfNeeded();
  await summary.focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-call"]').length === 50);
  const panel = page.getByTestId('mgmt-task-observations');
  // Mounted rows can precede the native details content becoming visible.
  await expect(panel).toContainText('17 ms / failed', {useInnerText: true});
  assert.ok((await panel.innerText()).includes('Tokens 未知'));
  assert.doesNotMatch(await panel.innerText(), /费用|已结算|预留费用/);
  await page.getByTestId('mgmt-task-replay-gap').waitFor();
  await panel.getByRole('button', {name: '下一页调用', exact: true}).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-call"]').length === 1);
  assert.equal(await panel.getByText('调用 measured-call-51', {exact: true}).count(), 1);
  assert.equal(await panel.getByRole('list', {name: '事件重放'}).locator('li').count(), 50);
  await panel.getByRole('button', {name: '下一页事件', exact: true}).click();
  await page.waitForFunction(() => document.querySelector('[aria-label="事件重放"]').children.length === 1);
  assert.equal(await page.getByTestId('mgmt-task-call').count(), 1);
  assert.equal(await page.getByTestId('mgmt-task-replay-gap').count(), 0);
  await page.evaluate(() => {
    observationTelemetry = {firstOutputMs: 40, toolCalls: 2, toolErrors: 1,
      admission: {acquisitions: 1, cancellations: 0, waitMs: 3, holdMs: 5}, trace: {spans: [{
        spanId: 'span-1', operationId: 'operation-1', parentSpanId: null, checkpointId: null,
        operation: 'approval_wait', status: 'completed', startOffsetMs: 0, durationMs: 15,
        estimatedInputTokens: null, actualInputTokens: null, actualOutputTokens: null, estimateApproximate: null
      }], droppedSpanCount: 0}};
  });
  await panel.getByRole('button', {name: '刷新观测', exact: true}).click();
  await panel.getByText(/首次输出 40 ms/).waitFor();
  assert.ok((await panel.innerText()).includes('等待审批 / completed / 15 ms'));
  const last = await page.evaluate(() => calls.filter(row => row.method === 'observations').at(-1).request);
  assert.equal(last.afterCallSequence, 50); assert.equal(last.afterEventSequence, 60);
  await summary.click();
  await page.waitForFunction(() => !document.querySelector('[data-testid="mgmt-task-observations"]'));
});

test('diagnostic errors, pending exports and late replies stay within the selected task', async () => {
  await page.evaluate(() => {reset(); observationResponse = {ok: false, error: {message: 'resource_report_changed'}}; mountDrawer();});
  await openDiagnostics();
  await page.getByText('调用与观测', {exact: true}).first().click();
  await page.getByRole('alert').filter({hasText: 'resource_report_changed'}).waitFor();
  await page.evaluate(() => {observationResponse = null;});
  await page.getByRole('button', {name: '刷新观测', exact: true}).click();
  await page.getByTestId('mgmt-task-call').first().waitFor();
  await page.evaluate(() => {window.oldObservation = deferred(); observationResponse = oldObservation.promise;});
  await page.getByRole('button', {name: '刷新观测', exact: true}).click();
  await page.getByText('读取观测中…', {exact: true}).waitFor();
  await page.evaluate(() => {window.oldExport = deferred(); exportResponse = oldExport.promise;});
  const exportPanel = page.getByTestId('mgmt-task-diagnostics-export');
  await exportPanel.getByRole('button', {name: '导出离线诊断', exact: true}).focus();
  await page.keyboard.press('Enter');
  await exportPanel.getByRole('button', {name: '导出中…', exact: true}).waitFor();
  assert.equal(await exportPanel.getByRole('button').isDisabled(), true);
  assert.equal(await page.evaluate(() => calls.filter(row => row.method === 'diagnostics-export').length), 1);
  await page.evaluate(() => {
    response = {ok: true, data: makeData('project-b', 'task-b', 'chat-b')}; observationResponse = null;
    mountDrawer('task-b', 'project-b');
    oldObservation.resolve({ok: true, data: {telemetry: null, resources: null, replay: null,
      calls: {calls: [{sequence: 999, callId: 'OLD PRIVATE CALL'}], hasMore: false, nextSequence: 999}}});
    oldExport.resolve({ok: true, data: {path: 'OLD PRIVATE EXPORT', size: 1, sha256: 'a'.repeat(64)}});
    exportResponse = {ok: false, error: {message: 'diagnostics_source_changed'}};
  });
  await page.getByText('验证科研任务 task-b', {exact: true}).waitFor();
  await openDiagnostics();
  assert.equal(await page.getByText('OLD PRIVATE CALL').count(), 0);
  assert.equal(await page.getByText('OLD PRIVATE EXPORT').count(), 0);
  await page.getByTestId('mgmt-task-diagnostics-export').getByRole('button').click();
  await page.getByRole('alert').filter({hasText: 'diagnostics_source_changed'}).waitFor();
  await page.evaluate(() => {
    exportResponse = {ok: true, data: {path: '/local/diagnostics/task-b.json', size: 512,
      sha256: 'c'.repeat(64), createdAt: '2026-11-06T00:00:00.000Z', redacted: true, externalTrace: 'not_exported'}};
  });
  await page.getByTestId('mgmt-task-diagnostics-export').getByRole('button').click();
  await page.getByText('/local/diagnostics/task-b.json', {exact: true}).waitFor();
  assert.deepEqual(await page.evaluate(() => calls.filter(row => row.method === 'diagnostics-export').at(-1).request),
    {projectId: 'project-b', taskId: 'task-b'});
});

test('expanded diagnostics and export receipts fit light/dark narrow desktop layouts without clipped shadows', async () => {
  const auditSource = readFileSync(join(process.cwd(), 'scripts/ui-audit/clip-audit.js'), 'utf8');
  const receipts = [];
  for (const theme of ['light', 'dark']) {
    for (const width of [720, 380]) {
      await app.evaluate(({BrowserWindow}, width) => BrowserWindow.getAllWindows()[0].setSize(width, 680), width);
      await page.evaluate(theme => {document.documentElement.dataset.theme = theme; reset(); mountDrawer();}, theme);
      await ready();
      await openDiagnostics();
      const summary = page.getByText('调用与观测', {exact: true}).first();
      receipts.push({theme, width, state: 'closed', ...await page.evaluate(`(${auditSource})({viewport: true, root: '#root'})`)});
      await summary.click();
      const panel = page.getByTestId('mgmt-task-observations');
      await page.getByTestId('mgmt-task-call').first().waitFor();
      await panel.getByRole('button', {name: '刷新观测', exact: true}).hover();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      receipts.push({theme, width, state: 'expanded-hover', ...await page.evaluate(`(${auditSource})({viewport: true, root: '#root'})`)});
      await panel.getByRole('button', {name: '下一页调用', exact: true}).click();
      await page.waitForFunction(() => document.querySelectorAll('[data-testid="mgmt-task-call"]').length === 1);
      await panel.getByRole('button', {name: '下一页事件', exact: true}).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="事件重放"]').children.length === 1);
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({path: join(artifacts, `observations-${theme}-${width}.png`)});
      await page.getByTestId('mgmt-task-diagnostics-export').getByRole('button').click();
      await page.getByText('/local/diagnostics/task.json', {exact: true}).waitFor();
      receipts.push({theme, width, state: 'exported', ...await page.evaluate(`(${auditSource})({viewport: true, root: '#root'})`)});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  writeFileSync(join(artifacts, 'observations-clip-audit.json'), JSON.stringify(receipts, null, 2));
  for (const receipt of receipts) assert.equal(receipt.cut, 0);
});

test('task drawer shows dependency waits and keyboard-accessible lease and result details in both themes', async () => {
  for (const theme of ['light', 'dark']) {
    await page.setViewportSize({width: 560, height: 840});
    await page.evaluate(theme => {
      reset(); document.documentElement.dataset.theme = theme;
      const data = makeData();
      const base = {schemaVersion: 1, taskId: 'task-a', projectId: 'project-a', graphRevision: 3,
        revision: 1, inputHash: 'a'.repeat(64), operationKey: 'b'.repeat(64), readonly: true,
        attempt: 1, generation: 1, outputRevision: 0, lease: null, output: null,
        createdAt: '2026-11-03T00:00:00.000Z', updatedAt: '2026-11-03T00:00:00.000Z'};
      data.graph = {revision: 3, nodes: [
        {...base, id: 'reviewer', executionId: 'stage-reviewer', stage: 'review', role: '证据审稿',
          status: 'done', reason: null, outputRevision: 1,
          output: {revision: 1, hash: 'c'.repeat(64), artifactIds: ['report-a'], schemaVersion: 1}},
        {...base, id: 'reducer', executionId: 'stage-reducer', stage: 'review', role: '审稿汇总',
          status: 'pending', reason: 'research_node_dependency_pending', readonly: false, attempt: 0, generation: 0}
      ], edges: [{prerequisite: 'reviewer', dependent: 'reducer'}]};
      response = {ok: true, data}; mountDrawer();
    }, theme);
    await openDiagnostics();
    const graph = page.getByTestId('mgmt-task-graph');
    await graph.getByText('等待前置结果被接受').waitFor();
    assert.equal(await graph.getByTestId('mgmt-task-node').count(), 2);
    await graph.getByText('前置：证据审稿').waitFor();
    const details = graph.locator('summary').first();
    await details.focus(); await page.keyboard.press('Enter');
    await graph.getByText('工件 report-a').waitFor();
    await graph.getByText('当前无执行租约').first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await graph.screenshot({path: join(artifacts, `dag-${theme}.png`)});
  }
  await page.setViewportSize({width: 760, height: 680});
});
