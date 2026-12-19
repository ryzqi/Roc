import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as esbuild from 'esbuild';
import electronPath from 'electron';
import { _electron, expect } from './fixtures/electron.mjs';
import {rendererStyleLayers} from './fixtures/renderer-style-layers.mjs';

// Actual React hooks in an isolated Electron renderer; only the typed preload seam is replaced.
let dir, app, page;
const rendererErrors = [];
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'roc-renderer-lifecycles-'));
  await esbuild.build({
    stdin: { contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { useAsyncAction } from './src/renderer/app/use-async-resource';
      import { SWRConfig } from 'swr';
      import { APP_SWR_CONFIG } from './src/renderer/app/swr-config';
      import { IpcResourceError } from './src/renderer/app/ipc-resource';
      import { useInvalidateProjectList, useProjectList } from './src/renderer/project/use-project-list';
      import { useSettingsStore } from './src/renderer/settings/settings-scope';
      import { useMcp } from './src/renderer/management/use-mcp';
      import { useChatSession } from './src/renderer/assistant/use-chat-session';
      import { useChatRun } from './src/renderer/assistant/use-chat-run';
      import { rendererReplayByteBudget } from './src/renderer/assistant/replay-tail-store';
      window.rendererReplayByteBudget = rendererReplayByteBudget;
      import { buildTranscriptVirtuosoWindow, ChatTranscriptPanel, useTranscriptFirstItemIndex } from './src/renderer/assistant/transcript-panel';
      import { projectChatTranscript } from './src/renderer/assistant/transcript';
      import { createEmptyChatRunState } from './src/renderer/assistant/run-state';
      window.projectChatTranscript = projectChatTranscript;
      window.createEmptyChatRunState = createEmptyChatRunState;
      import { useGitWorkspace } from './src/renderer/workspace/use-git-workspace';
      import { useBoundWorkspace } from './src/renderer/workspace/use-bound-workspace';
      import { useFileNameSearch } from './src/renderer/workspace/use-file-search';
      import { useFileTree } from './src/renderer/workspace/use-file-tree';
      import { useRtkStatus } from './src/renderer/workspace/use-rtk-status';
      import { useLiteratureImportActions } from './src/renderer/literature/use-literature-import-actions';
      import { useLiteratureStore } from './src/renderer/literature/use-literature-store';
      import { BEFORE_READING_CHANGE } from './src/renderer/literature/reading-interactions';
      window.BEFORE_READING_CHANGE = BEFORE_READING_CHANGE;
      import { researchIndexSettingsSaveSchema } from './src/shared/schemas/research-index';
      window.validateIndexWrite = request => researchIndexSettingsSaveSchema.parse(request);
      const actionContainer = document.createElement('div');
      document.body.appendChild(actionContainer);
      const actionRoot = createRoot(actionContainer);
      function AsyncActionHarness({operation}) {
        const action = useAsyncAction(operation, {label: 'Lifecycle action'});
        window.latestAction = action;
        window.actionRenderCount = (window.actionRenderCount ?? 0) + 1;
        return null;
      }
      window.mountAsyncAction = operation => flushSync(() => actionRoot.render(
        React.createElement(React.StrictMode, null, React.createElement(AsyncActionHarness, {operation}))
      ));
      window.clearAsyncAction = () => flushSync(() => actionRoot.render(null));
      const projectListContainer = document.createElement('div');
      document.body.appendChild(projectListContainer);
      const projectListRoot = createRoot(projectListContainer);
      function ProjectListPairHarness({client}) {
        const portal = useProjectList(client);
        const palette = useProjectList(client);
        const invalidate = useInvalidateProjectList();
        window.projectListResources = {portal, palette, invalidate};
        return null;
      }
      window.mountProjectLists = client => flushSync(() => projectListRoot.render(
        React.createElement(SWRConfig, {value: APP_SWR_CONFIG},
          React.createElement(React.StrictMode, null, React.createElement(ProjectListPairHarness, {client}))
        )
      ));
      window.clearProjectLists = () => flushSync(() => {
        projectListRoot.render(null);
        window.projectListResources = null;
      });
      window.createProjectListError = error => new IpcResourceError(error);
      window.shouldRetryProjectListError = error => APP_SWR_CONFIG.shouldRetryOnError?.(error) ?? false;
      const root = createRoot(document.getElementById('root'));
      const hooks = {
        settings: p => useSettingsStore(p.client, p.projectId ?? null),
        mcp: p => useMcp(p.client, p.skills ?? []),
        mcpPair: p => { window.authorization = useMcp(p.client, null); return useMcp(p.client, p.skills ?? []); },
        chat: p => useChatSession(p),
        chatRunPair: p => {
          window.runPair = [useChatRun(p.clients[0], p.scope), useChatRun(p.clients[1], p.scope)];
          return window.runPair[0];
        },
        transcriptIndex: p => useTranscriptFirstItemIndex(p),
        git: p => useGitWorkspace(p.client, p.workspacePath),
        workspaceBinding: p => useBoundWorkspace(p.client, p.project),
        fileNames: p => useFileNameSearch(p.client, p.workspacePath, p.query),
        fileTree: p => useFileTree(p.client, {workspacePathKey: p.workspacePath, projectId: null}),
        rtk: p => useRtkStatus(p.client, p.enabled),
        literatureImport: p => useLiteratureImportActions(p),
        literature: p => useLiteratureStore(p.client, p.projectId)
      };
      window.buildTranscriptVirtuosoWindow = buildTranscriptVirtuosoWindow;
      function TranscriptHarness(props) {
        return React.createElement('div', {
          id: 'transcript-fixture',
          style: {height: '320px', width: '480px', display: 'flex', flexDirection: 'column'}
        }, React.createElement(ChatTranscriptPanel, props));
      }
      window.mountTranscript = props => flushSync(() => root.render(React.createElement(TranscriptHarness, props)));
      function SessionTranscriptHarness(props) {
        const session = useChatSession(props);
        window.latest = session;
        const history = session.history;
        // AssistantPanel mounts the transcript only after it has messages.
        if (session.messages.length === 0) return null;
        return React.createElement(TranscriptHarness, {
          threadId: props.threadId, messages: session.messages,
          prependRevision: history.prependRevision, trimRevision: history.trimRevision,
          windowEpoch: history.windowEpoch, tailTrimmed: history.tailTrimmed,
          hasMoreBefore: history.hasMoreBefore, loadingOlder: history.loadingOlder,
          loadOlder: history.loadOlder, onJumpToLatest: history.reloadLatest,
          onOpenArtifact: () => {}, onReadGateContext: async () => null
        });
      }
      window.mountSessionTranscript = props => flushSync(() => root.render(React.createElement(SessionTranscriptHarness, props)));
      window.clearHook = () => flushSync(() => root.render(null));
      let serial = 0;
      window.mount = (kind, props, fresh = false) => {
        if (fresh) serial++;
        const Hook = hooks[kind];
        // Keep the same React identity on updates, so switches exercise lifecycle cleanup.
        window.capture ??= {};
        const cacheKey = kind + serial;
        window.capture[cacheKey] ??= p => {
          window.latest = Hook(p);
          window.chatMessageSnapshots?.push(window.latest.messages?.map(message => message.content) ?? []);
          return null;
        };
        const child = React.createElement(window.capture[cacheKey], props);
        flushSync(() => root.render(props.strictMode ? React.createElement(React.StrictMode, null, child) : child));
      };
      window.ok = data => ({ok: true, data});
      window.fail = message => ({ok: false, error: {message}});
      window.deferred = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j; }); return {promise, resolve, reject}; };
    `, resolveDir: process.cwd(), loader: 'js' },
    outfile: join(dir, 'hooks.js'), bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent'
  });
  const assets = join(process.cwd(), 'dist/renderer/assets');
  // Virtuoso measures row boxes. Without production CSS, default paragraph margins
  // collapse outside those boxes and make the fixture's scroll estimates invalid.
  writeFileSync(join(dir, 'app.css'), readdirSync(assets).filter(file => file.endsWith('.css'))
    .map(file => readFileSync(join(assets, file), 'utf8')).join('\n'));
  writeFileSync(join(dir, 'index.html'), `
    <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    ${rendererStyleLayers()}
    <link rel="stylesheet" href="app.css">
    <style>
      #transcript-fixture > [data-testid="assistant-transcript-host"] { height: 100%; flex: 1 1 0; min-height: 0; }
    </style>
    </head><body><div id="root"></div><script src="hooks.js"></script></body></html>
  `);
  writeFileSync(join(dir, 'main.cjs'), `
    const { app, BrowserWindow } = require('electron');
    app.commandLine.appendSwitch('force-device-scale-factor', '2');
    app.setPath('userData', ${JSON.stringify(join(dir, 'data'))});
    app.whenReady().then(() => {
      const w = new BrowserWindow({show: false});
      w.loadFile(${JSON.stringify(join(dir, 'index.html'))});
    });
  `);
  app = await _electron.launch({ executablePath: electronPath, args: [join(dir, 'main.cjs')] });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => rendererErrors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});
after(async () => {
  try {
    await app?.close();
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(rendererErrors, [], 'renderer must not throw during lifecycle tests');
});

async function mountLiteratureSelection() {
  await page.evaluate(() => {
    clearHook();
    window.literatureProps = {projectId: 'project-a', client: {api: {research: {
      listLibraryPage: () => Promise.resolve(ok({items:[],total:0,hasMore:false,nextCursor:null})),
      getLibraryItem: ({id}) => Promise.resolve(ok({id})),
      listDocuments: () => Promise.resolve(ok([])),
      wikiSnapshot: () => Promise.resolve(ok({sources: [], claims: []})),
      onLibraryChanged: () => () => {}
    }}}};
    mount('literature', literatureProps, true);
    latest.select('paper-a');
  });
  await page.waitForFunction(() => latest.selectedId === 'paper-a');
}

test('literature selection honors the last request within one event before React commits', async () => {
  await mountLiteratureSelection();
  await page.evaluate(() => {
    latest.select('paper-b');
    latest.select('paper-a');
  });
  await page.waitForFunction(() => latest.selectedId === 'paper-a', null, {timeout: 1200});
});

test('literature selection cannot resume a discarded project continuation', async () => {
  await mountLiteratureSelection();
  await page.evaluate(() => {
    window.selectionGuard = event => {window.resumeLiterature = event.detail.defer();};
    window.addEventListener(BEFORE_READING_CHANGE, selectionGuard);
    latest.select('paper-b');
    mount('literature', {...literatureProps, projectId: 'project-b'});
    window.removeEventListener(BEFORE_READING_CHANGE, selectionGuard);
  });
  await page.waitForFunction(() => latest.selectedId === null);
  await page.evaluate(() => {
    resumeLiterature();
    window.afterSelectionTurn = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.evaluate(() => afterSelectionTurn);
  assert.equal(await page.evaluate(() => latest.selectedId), null);
});

test('literature choosing the current paper cancels its earlier deferred selection', async () => {
  await mountLiteratureSelection();
  await page.evaluate(() => {
    window.selectionGuard = event => {window.resumeLiterature = event.detail.defer();};
    window.addEventListener(BEFORE_READING_CHANGE, selectionGuard);
    latest.select('paper-b');
    latest.select('paper-a');
    window.removeEventListener(BEFORE_READING_CHANGE, selectionGuard);
    resumeLiterature();
    window.afterSelectionTurn = new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.evaluate(() => afterSelectionTurn);
  assert.equal(await page.evaluate(() => latest.selectedId), 'paper-a');
});

for (const reader of ['current workspace', 'workspace selection', 'file search', 'file tree', 'RTK status']) {
  for (const transport of ['throw', 'reject']) {
    test(`workspace reader ${reader} reports a transport ${transport} and can recover`, async () => {
      await page.evaluate(({reader, transport}) => {
        clearHook();
        window.readerFailed = true;
        const failure = () => {
          if (!readerFailed) return null;
          if (transport === 'throw') throw new Error('reader transport failed');
          return Promise.reject(new Error('reader transport failed'));
        };
        const workspace = {path: '/workspace-a'};
        const names = {query: 'draft', matches: [], truncated: false};
        const tree = {workspacePath: workspace.path, relativePath: '', entries: [], truncated: false};
        const status = {enabledForAgentCommands: true, binaryPath: '/rtk', configPath: '/rtk.toml',
          teeDir: '', resourceState: 'ready'};
        window.readerProps = {workspacePath: workspace.path, project: {workspacePath: workspace.path},
          query: 'draft', enabled: true, client: {api: {
            workspace: {
              getCurrent: () => reader === 'current workspace' ? failure() ?? Promise.resolve(ok(workspace)) : Promise.resolve(ok(null)),
              select: () => reader === 'workspace selection' ? failure() ?? Promise.resolve(ok(workspace)) : Promise.resolve(ok(workspace)),
              onChanged: () => () => {}
            },
            files: {
              searchByName: () => failure() ?? Promise.resolve(ok(names)),
              listTree: () => failure() ?? Promise.resolve(ok(tree))
            },
            rtk: {status: () => failure() ?? Promise.resolve(ok(status))}
          }}};
        window.readerKind = reader === 'current workspace' || reader === 'workspace selection' ? 'workspaceBinding' :
          reader === 'file search' ? 'fileNames' : reader === 'file tree' ? 'fileTree' : 'rtk';
        mount(readerKind, readerProps, true);
      }, {reader, transport});
      await page.waitForFunction(() => readerKind === 'fileTree' ? latest.rootError !== null : latest.status === 'error', null, {timeout: 1200});
      assert.equal(await page.evaluate(() => readerKind === 'fileTree' ? latest.rootError : latest.error), 'reader transport failed');
      assert.equal(await page.evaluate(() => readerKind === 'fileTree' ? latest.loadingRoot : false), false);
      await page.evaluate(() => {
        readerFailed = false;
        if (readerKind === 'workspaceBinding') latest.rebind();
        else if (readerKind === 'rtk') {
          mount(readerKind, {...readerProps, enabled: false});
          mount(readerKind, readerProps);
        } else latest.reload();
      });
      await page.waitForFunction(() => readerKind === 'fileTree' ?
        !latest.loadingRoot && latest.rootError === null : latest.status === (readerKind === 'workspaceBinding' ? 'bound' : 'ready'));
    });
  }
}

test('workspace file search clears the old workspace results while the new request is pending', async () => {
  await page.evaluate(() => {
    clearHook();
    window.searchNewWorkspace = deferred();
    window.searchProps = {workspacePath: '/workspace-a', query: 'draft', client: {api: {files: {
      searchByName: () => Promise.resolve(ok({query: 'draft', matches: [{relativePath: 'old-draft.txt'}], truncated: false}))
    }}}};
    mount('fileNames', searchProps, true);
  });
  await page.waitForFunction(() => latest.status === 'ready');
  await page.evaluate(() => mount('fileNames', {...searchProps, workspacePath: '/workspace-b',
    client: {api: {files: {searchByName: () => searchNewWorkspace.promise}}}}));
  assert.deepEqual(await page.evaluate(() => ({status: latest.status, data: latest.data})), {status: 'loading', data: null});
  await page.evaluate(() => searchNewWorkspace.resolve(ok({query: 'draft', matches: [], truncated: false})));
  await page.waitForFunction(() => latest.status === 'ready');
});

for (const olderFirst of [true, false]) {
  test(`workspace file tree keeps the newest directory read when the ${olderFirst ? 'older' : 'newer'} response arrives first`, async () => {
    await page.evaluate(() => {
      clearHook();
      window.treeReads = [];
      window.treeChanged = null;
      const client = {api: {
        files: {listTree: () => {const read = deferred(); treeReads.push(read); return read.promise;}},
        workspace: {onChanged: listener => {treeChanged = listener; return () => {treeChanged = null;};}}
      }};
      window.treeResult = name => ok({workspacePath: '/workspace-a', relativePath: '',
        entries: [{name, relativePath: name, type: 'file', size: 1, updatedAt: '2026-11-12T00:00:00Z'}], truncated: false});
      mount('fileTree', {client, workspacePath: '/workspace-a'}, true);
      treeChanged({workspacePath: '/workspace-a', relativePath: 'draft.txt', eventType: 'change'});
    });
    assert.equal(await page.evaluate(() => treeReads.length), 2);
    if (olderFirst) {
      await page.evaluate(async () => {treeReads[0].resolve(treeResult('old.txt')); await treeReads[0].promise;});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      assert.equal(await page.evaluate(() => latest.loadingRoot), true);
      await page.evaluate(() => treeReads[1].resolve(treeResult('new.txt')));
    } else {
      await page.evaluate(() => treeReads[1].resolve(treeResult('new.txt')));
      await page.waitForFunction(() => latest.rows[0]?.entry.name === 'new.txt');
      await page.evaluate(async () => {treeReads[0].resolve(treeResult('old.txt')); await treeReads[0].promise;});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
    await page.waitForFunction(() => !latest.loadingRoot);
    assert.deepEqual(await page.evaluate(() => latest.rows.map(row => row.entry.name)), ['new.txt']);
  });
}

test('literature search action keeps page failures visible and sends a bounded project-scoped request', async () => {
  const outcome = await page.evaluate(async () => {
    window.literatureCalls = [];
    const partial = {schemaVersion: 14, strategy: null, status: 'partial', searchId: 'partial-search',
      sources: [{source: 'crossref', status: 'partial', errorCode: 'literature_provider_response_invalid',
        stopReason: 'failed', pages: [{position: {kind: 'offset', value: 0}, cache: {state: 'hit'}},
          {position: {kind: 'offset', value: 1}, coverage: {state: 'failed'}}]}]};
    const store = {projectId: 'project-a', reload: () => {}, client: {api: {research: {
      searchLiterature: async request => { literatureCalls.push(request); return ok(partial); }
    }}}};
    mount('literatureImport', {store}, true);
    const result = await latest.searchLiterature('page query', ['crossref'], 2);
    mount('literatureImport', {store: {...store, projectId: 'project-b',
      client: {api: {research: {searchLiterature: async request => {
        literatureCalls.push(request); return fail('search audit refused');
      }}}}}});
    const failed = await latest.searchLiterature('second query', ['openalex'], 1);
    return {result, failed, calls: literatureCalls};
  });
  assert.equal(outcome.result.result.schemaVersion, 14);
  assert.equal(outcome.result.result.status, 'partial');
  assert.equal(outcome.result.result.sources[0].pages[1].coverage.state, 'failed');
  assert.deepEqual(outcome.failed, {ok: false, message: 'search audit refused'});
  assert.deepEqual(outcome.calls, [
    {query: 'page query', sources: ['crossref'], limit: 2, maxPages: 1, projectId: 'project-a'},
    {query: 'second query', sources: ['openalex'], limit: 1, maxPages: 1, projectId: 'project-b'}
  ]);
});

test('async action survives StrictMode effect replay and preserves a null success value', async () => {
  await page.evaluate(() => {
    clearAsyncAction();
    window.actionDeferred = deferred();
    mountAsyncAction(() => actionDeferred.promise);
    window.actionRun = latestAction.run();
  });
  await page.waitForFunction(() => latestAction.pending);
  await page.evaluate(() => actionDeferred.resolve(ok(null)));
  assert.deepEqual(await page.evaluate(() => actionRun), {ok: true, data: null});
  assert.deepEqual(await page.evaluate(() => ({pending: latestAction.pending, error: latestAction.error})), {
    pending: false,
    error: null
  });
});

test('async action clears pending and records backend failures under StrictMode', async () => {
  await page.evaluate(() => {
    clearAsyncAction();
    window.actionDeferred = deferred();
    mountAsyncAction(() => actionDeferred.promise);
    window.actionRun = latestAction.run();
  });
  await page.waitForFunction(() => latestAction.pending);
  await page.evaluate(() => actionDeferred.resolve(fail('backend refused')));
  assert.deepEqual(await page.evaluate(() => actionRun), {ok: false, error: 'backend refused'});
  assert.deepEqual(await page.evaluate(() => ({pending: latestAction.pending, error: latestAction.error})), {
    pending: false,
    error: 'backend refused'
  });
});

test('async action does not render after unmount while its operation settles', async () => {
  await page.evaluate(() => {
    clearAsyncAction();
    window.actionDeferred = deferred();
    mountAsyncAction(() => actionDeferred.promise);
    window.actionRun = latestAction.run();
  });
  await page.waitForFunction(() => latestAction.pending);
  await page.evaluate(() => {
    clearAsyncAction();
    window.actionRendersAtUnmount = actionRenderCount;
    actionDeferred.resolve(ok('done'));
  });
  assert.deepEqual(await page.evaluate(() => actionRun), {ok: true, data: 'done'});
  assert.equal(await page.evaluate(() => actionRenderCount), await page.evaluate(() => actionRendersAtUnmount));
});

test('async action counts concurrent requests and keeps the latest error', async () => {
  await page.evaluate(() => {
    clearAsyncAction();
    window.actionDeferreds = [deferred(), deferred()];
    window.actionRunIndex = 0;
    mountAsyncAction(() => actionDeferreds[actionRunIndex++].promise);
    window.olderActionRun = latestAction.run();
    window.newerActionRun = latestAction.run();
  });
  await page.waitForFunction(() => latestAction.pending);
  await page.evaluate(() => actionDeferreds[1].resolve(fail('latest failure')));
  assert.deepEqual(await page.evaluate(() => newerActionRun), {ok: false, error: 'latest failure'});
  assert.deepEqual(await page.evaluate(() => ({pending: latestAction.pending, error: latestAction.error})), {
    pending: true,
    error: 'latest failure'
  });
  await page.evaluate(() => actionDeferreds[0].resolve(fail('stale failure')));
  assert.deepEqual(await page.evaluate(() => olderActionRun), {ok: false, error: 'stale failure'});
  await page.waitForFunction(() => !latestAction.pending);
  assert.equal(await page.evaluate(() => latestAction.error), 'latest failure');
});

test('portal and palette share a project-list request and keep cached results during refresh', async () => {
  await page.evaluate(() => {
    clearProjectLists();
    window.projectListCalls = 0;
    window.projectListResponse = deferred();
    const client = {api: {research: {listProjects: async () => {
      window.projectListCalls++;
      return projectListResponse.promise;
    }}}};
    window.mountProjectLists(client);
  });
  await page.waitForFunction(() => window.projectListCalls === 1);
  await page.evaluate(() => projectListResponse.resolve(ok([
    {id: 'p1', title: 'Shared project', status: 'active', workspacePath: null}
  ])));
  await page.waitForFunction(() => projectListResources?.portal.status === 'ready' && projectListResources?.palette.status === 'ready');
  assert.equal(await page.evaluate(() => projectListCalls), 1);
  assert.equal(await page.evaluate(() => projectListResources.portal.data[0].title), 'Shared project');
  assert.equal(await page.evaluate(() => projectListResources.palette.data[0].title), 'Shared project');

  await page.evaluate(() => {
    projectListResponse = deferred();
    projectListResources.invalidate();
  });
  await page.waitForFunction(() => window.projectListCalls === 2);
  await page.evaluate(() => projectListResponse.resolve(ok([
    {id: 'p1', title: 'Mutated project', status: 'active', workspacePath: null}
  ])));
  await page.waitForFunction(() => projectListResources?.palette.data?.[0]?.title === 'Mutated project');

  await page.evaluate(() => {
    projectListResponse = deferred();
    projectListResources.portal.reload();
  });
  await page.waitForFunction(() => window.projectListCalls === 3);
  assert.deepEqual(await page.evaluate(() => ({
    status: projectListResources.portal.status,
    title: projectListResources.portal.data?.[0]?.title,
    error: projectListResources.portal.error
  })), {status: 'ready', title: 'Mutated project', error: null});
  await page.evaluate(() => projectListResponse.resolve(ok([
    {id: 'p1', title: 'Updated project', status: 'active', workspacePath: null}
  ])));
  await page.waitForFunction(() => projectListResources?.palette.data?.[0]?.title === 'Updated project');
  assert.equal(await page.evaluate(() => projectListCalls), 3);

  await page.evaluate(() => {
    projectListResponse = deferred();
    projectListResources.palette.reload();
  });
  await page.waitForFunction(() => window.projectListCalls === 4);
  await page.evaluate(() => projectListResponse.resolve({ok: false, error: {
    code: 'temporarily_unavailable', message: 'Project list offline', category: 'system', retryable: false
  }}));
  await page.waitForFunction(() => projectListResources?.portal.error === 'Project list offline');
  assert.deepEqual(await page.evaluate(() => ({
    status: projectListResources.portal.status,
    title: projectListResources.portal.data?.[0]?.title,
    paletteStatus: projectListResources.palette.status
  })), {status: 'ready', title: 'Updated project', paletteStatus: 'ready'});
});

test('non-retryable project-list failures preserve their RocError details', async () => {
  await page.evaluate(() => {
    clearProjectLists();
    window.projectListCalls = 0;
    const failure = {
      code: 'permission_denied', message: 'Access denied', category: 'permission', retryable: false,
      userAction: 'Check project access', auditEventId: 'audit-1'
    };
    const client = {api: {research: {listProjects: async () => {
      window.projectListCalls++;
      return {ok: false, error: failure};
    }}}};
    window.mountProjectLists(client);
  });
  await page.waitForFunction(() => projectListResources?.portal.status === 'error');
  assert.equal(await page.evaluate(() => projectListCalls), 1);
  assert.equal(await page.evaluate(() => projectListResources.portal.error), 'Access denied');
  assert.deepEqual(await page.evaluate(() => projectListResources.portal.failure), {
    code: 'permission_denied', message: 'Access denied', category: 'permission', retryable: false,
    userAction: 'Check project access', auditEventId: 'audit-1'
  });
  assert.equal(await page.evaluate(() => window.shouldRetryProjectListError(
    window.createProjectListError(projectListResources.portal.failure)
  )), false);
  assert.equal(await page.evaluate(() => window.shouldRetryProjectListError(window.createProjectListError({
    code: 'temporarily_unavailable', message: 'Try again', category: 'system', retryable: true
  }))), true);
});

async function settingsFixture(projectId = null) {
  await page.evaluate((projectId) => {
    window.snapshot = {
      settings: { startup: {openAtLogin: false}, globalHotkey: null }, providers: [], defaultModelId: null,
      permissions: {schemaVersion: 3, mode: 'default', grants: []}, hooks: {config: {schemaVersion: 1, hooks: {}}}
    };
    window.index = {projectId: 'p1', revision: 1, kinds: ['markdown'], include: ['**/*'], exclude: [], watch: true, paused: false, embeddingConfigId: null};
    window.writes = [];
    window.hooksFail = true; window.indexFail = false;
    window.client = {api: {
      settings: {
        get: async () => ok(structuredClone(snapshot)),
        save: async (request) => { writes.push('core'); Object.assign(snapshot, structuredClone(request)); return ok(structuredClone(snapshot)); },
        saveHooks: async ({config}) => { writes.push('hooks'); if (hooksFail) return fail('hooks refused'); snapshot.hooks.config = structuredClone(config); return ok(snapshot.hooks); }
      },
      research: {
        getIndexStatus: async () => ok({settings: structuredClone(index)}),
        saveIndexSettings: async (request) => { validateIndexWrite(request); writes.push('index'); if (window.indexFail) return fail('revision conflict'); index = {...request, revision: index.revision + 1}; return ok({settings: structuredClone(index)}); }
      }
    }};
    mount('settings', {client, projectId}, true);
  }, projectId);
  await page.waitForFunction(() => window.latest.draft !== null);
}

test('partial save advances committed baseline, retry writes only remaining changes', async () => {
  await settingsFixture();
  await page.evaluate(() => latest.update(d => { d.settings.startup.openAtLogin = true; d.hooks.hooks = {PreToolUse: []}; }));
  await page.waitForFunction(() => latest.diff.count > 0);
  assert.equal(await page.evaluate(() => latest.save.run()), false);
  assert.deepEqual(await page.evaluate(() => ({base: latest.base.settings.startup.openAtLogin, dirty: [...latest.dirtySections], committed: latest.save.outcome.committed})),
    {base: true, dirty: ['hooks'], committed: ['core']});
  await page.evaluate(() => { hooksFail = false; });
  assert.equal(await page.evaluate(() => latest.save.run()), true);
  await page.waitForFunction(() => latest.diff.count === 0);
  assert.deepEqual(await page.evaluate(() => writes), ['core', 'hooks', 'hooks']);
});

test('discard after index failure keeps successful core and Hooks commits', async () => {
  await settingsFixture('p1');
  await page.evaluate(() => {
    hooksFail = false; window.indexFail = true;
    latest.update(d => {d.settings.startup.openAtLogin = true; d.hooks.hooks = {PreToolUse: []}; d.index.paused = true;});
  });
  await page.waitForFunction(() => latest.diff.count > 0);
  assert.equal(await page.evaluate(() => latest.save.run()), false);
  await page.waitForFunction(() => latest.save.outcome !== null);
  assert.deepEqual(await page.evaluate(() => [...latest.dirtySections]), ['rag']);
  await page.evaluate(() => latest.discard());
  await page.waitForFunction(() => latest.diff.count === 0);
  assert.deepEqual(await page.evaluate(() => [latest.draft.settings.startup.openAtLogin, latest.draft.hooks.hooks, latest.draft.index.paused]), [true, {PreToolUse: []}, false]);
});

test('edits made during save survive normalized commit', async () => {
  await settingsFixture();
  await page.evaluate(() => {
    window.write = deferred();
    client.api.settings.save = async request => { await write.promise; Object.assign(snapshot, request); return ok(structuredClone(snapshot)); };
    latest.update(d => {d.settings.startup.openAtLogin = true;});
  });
  await page.waitForFunction(() => latest.diff.count > 0);
  await page.evaluate(() => { window.saving = latest.save.run(); });
  await page.waitForFunction(() => latest.save.pending);
  await page.evaluate(() => latest.update(d => {d.settings.globalHotkey = 'Command+F9';}));
  await page.waitForFunction(() => latest.draft.settings.globalHotkey === 'Command+F9');
  await page.evaluate(async () => { write.resolve(); await saving; });
  assert.equal(await page.evaluate(() => latest.draft.settings.globalHotkey), 'Command+F9');
  assert.equal(await page.evaluate(() => latest.base.settings.globalHotkey), null);
});

async function mcpFixture(kind = 'mcp') {
  await page.evaluate((kind) => {
    window.server = {id: 'm1', name: 'MCP one', transport: 'stdio', command: 'node', args: [], env: {}, enabled: true, allowedTools: [], riskLevel: 'medium'};
    window.config = {schemaVersion: 1, approvalMode: 'default', servers: [server]};
    window.previews = [];
    window.client = {api: {
      mcp: {getConfig: async () => ok(structuredClone(config)), listServers: async () => fail('runtime offline'),
        setServerEnabled: async ({enabled}) => {if (window.toggleFail) return fail('toggle refused'); server.enabled = enabled; return ok(structuredClone(server));},
        setApprovalMode: async ({approvalMode}) => {config.approvalMode = approvalMode; return ok(structuredClone(config));}
      },
      agent: {getCapabilityPreview: async () => { const d = deferred(); previews.push(d); return d.promise; }}
    }};
    mount(kind, {client, skills: []}, true);
  }, kind);
  await page.waitForFunction(() => latest.status === 'ready');
}

test('MCP retains authored rows without runtime and hides stale preview during reload', async () => {
  await mcpFixture();
  assert.deepEqual(await page.evaluate(() => [latest.rows.length, latest.rows[0].snapshot, latest.runtimeError]), [1, null, 'runtime offline']);
  await page.waitForFunction(() => previews.length > 0);
  await page.evaluate(() => previews.at(-1).resolve(ok({manifest: {tools: [], skippedCapabilities: []}})));
  await page.waitForFunction(() => latest.previewStatus === 'ready');
  await page.evaluate(() => latest.reloadPreview());
  await page.waitForFunction(() => latest.previewStatus === 'loading');
  assert.equal(await page.evaluate(() => latest.preview), null);
});

test('MCP refreshes same-enabled-set edits and ignores earlier preview completion', async () => {
  await mcpFixture();
  await page.waitForFunction(() => previews.length > 0);
  await page.evaluate(() => { window.oldPreview = previews.at(-1); server.command = 'new-command'; latest.reload(); });
  await page.waitForFunction(() => previews.length >= 2);
  await page.evaluate(() => oldPreview.resolve(ok({manifest: {tools: [], skippedCapabilities: []}, marker: 'old'})));
  assert.equal(await page.evaluate(() => latest.preview), null);
  await page.evaluate(() => previews.at(-1).resolve(ok({manifest: {tools: [], skippedCapabilities: []}, marker: 'new'})));
  await page.waitForFunction(() => latest.previewStatus === 'ready');
  assert.equal(await page.evaluate(() => latest.preview.marker), 'new');
});

test('MCP failed toggle rolls back and another mounted reader adopts authorization changes', async () => {
  await mcpFixture('mcpPair');
  await page.evaluate(() => { window.toggleFail = true; });
  assert.equal(await page.evaluate(() => latest.toggle.run('m1', false)), false);
  await page.waitForFunction(() => !latest.toggle.pending);
  assert.equal(await page.evaluate(() => latest.rows[0].enabled), true);
  await page.evaluate(() => { window.toggleFail = false; });
  assert.equal(await page.evaluate(() => authorization.approvalMode.run('fully_automatic')), true);
  await page.waitForFunction(() => latest.config.approvalMode === 'fully_automatic');
});

async function chatFixture() {
  await page.evaluate(() => {
    window.activeA = deferred(); window.replayA = deferred(); window.live = null; window.replayCalls = [];
    window.client = {api: {
      window: {onHidden: () => () => {}},
      chat: {onRunEvent: cb => {live = cb; return () => {live = null;};},
        getActiveRun: async ({threadId}) => threadId === 'a' ? activeA.promise : ok(null),
        runInputs: async ({runId, threadId}) => ok({runId, threadId, items: []}),
        replayRunEvents: async request => {replayCalls.push(request); return replayA.promise;}
      },
      tasks: {getThreadMessages: async () => ok({items: [], hasMoreBefore: false, hasMoreAfter: false, oldestSequence: null, newestSequence: null})}
    }};
    window.props = {client, threadId: 'a', projectId: 'p', workspacePath: '/p', onThreadId: id => { window.selected = id; }};
    mount('chat', props, true);
  });
  await page.waitForFunction(() => typeof live === 'function');
}

async function chatSendFixture() {
  await chatFixture();
  await page.evaluate(() => {
    window.sendCalls = [];
    window.mcpConfig = {schemaVersion: 1, approvalMode: 'default', servers: [
      {id: 'enabled-exa', enabled: true}, {id: 'disabled-server', enabled: false}
    ]};
    client.api.mcp = {getConfig: async () => ok(structuredClone(mcpConfig))};
    client.api.chat.startRun = async request => {
      sendCalls.push(structuredClone(request));
      return ok({runId: 'send-run', threadId: request.threadId});
    };
    window.sendInput = {text: ' Search once ', mode: 'chat', skillIds: ['reader'], attachments: []};
    window.selected = null;
  });
}

for (const boundary of ['client', 'projectId', 'workspacePath']) {
  test(`terminal transcript handoff does not cross a same-thread ${boundary} change`, async () => {
    await chatFixture();
    await page.evaluate(() => {
      live({type: 'run_started', runId: 'old-scope', threadId: 'a', providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'});
      live({type: 'run_completed', runId: 'old-scope', threadId: 'a', providerId: 'p', modelId: 'm', createdAt: 'now',
        assistantMessage: 'Previous scope private answer', durationMs: 1, summary: null});
    });
    await page.waitForFunction(() => latest.messages.some(message => message.content === 'Previous scope private answer'));
    await page.evaluate(boundary => {
      window.newScopeHistory = deferred();
      client.api.tasks.getThreadMessages = () => newScopeHistory.promise;
      const replacement = boundary === 'client' ? {...client, api: {...client.api}} : boundary === 'projectId' ? 'new-project' : '/new-workspace';
      window.chatMessageSnapshots = [];
      mount('chat', {...props, [boundary]: replacement});
    }, boundary);
    await page.waitForFunction(() => latest.history.loadingInitial);
    const snapshots = await page.evaluate(() => chatMessageSnapshots);
    assert.ok(snapshots.length > 0);
    assert.ok(snapshots.every(messages => !messages.includes('Previous scope private answer')), JSON.stringify(snapshots));
    await page.evaluate(() => {
      newScopeHistory.resolve(ok({items: [], hasMoreBefore: false, hasMoreAfter: false, oldestSequence: null, newestSequence: null}));
      delete window.chatMessageSnapshots;
    });
    await page.waitForFunction(() => !latest.history.loadingInitial && latest.messages.length === 0);
  });
}

async function replayBudgetFixture() {
  await page.evaluate(() => {
    clearHook();
    window.runListeners = new Map();
    window.hiddenListeners = new Map();
    window.replayGate = deferred();
    window.budgetProps = {
      strictMode: true,
      scope: {threadId: 'a', acceptUnboundEvents: false},
      clients: [0, 1].map(index => ({api: {
        window: {onHidden: callback => {
          hiddenListeners.set(index, callback);
          return () => hiddenListeners.delete(index);
        }},
        chat: {
          onRunEvent: callback => {
            runListeners.set(index, callback);
            return () => runListeners.delete(index);
          },
          replayRunEvents: () => replayGate.promise
        }
      }}))
    };
    window.emitBudgetEvent = (index, runId, sequence, event) => runListeners.get(index)({
      runId, sequence, createdAt: 'now', event: {...event, runId}
    });
    window.beginBudgetRun = (index, runId) => emitBudgetEvent(index, runId, 1, {
      type:'run_started', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'
    });
    window.endBudgetRun = (index, runId, sequence, assistantMessage = 'finished') => emitBudgetEvent(index, runId, sequence, {
      type:'run_completed', threadId:'a', providerId:'p', modelId:'m', createdAt:'now',
      assistantMessage, durationMs:1, summary:null
    });
    mount('chatRunPair', budgetProps, true);
  });
  assert.equal(await page.evaluate(() => runListeners.size), 2, 'StrictMode must leave one subscription per controller');
  assert.equal(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes), 0);
}

test('shared replay budget bounds 64 completed runs and releases references on reset and StrictMode unmount', async () => {
  await replayBudgetFixture();
  await page.evaluate(() => {
    for (let run = 0; run < 64; run++) {
      const index = run % 2, runId = 'history-' + run;
      beginBudgetRun(index, runId);
      for (let sequence = 2; sequence <= 3; sequence++) emitBudgetEvent(index, runId, sequence, {
        type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'x'.repeat(700 * 1024)}
      });
      endBudgetRun(index, runId, 4);
    }
  });
  await page.waitForFunction(() => runPair.every(run => run.state.status === 'completed'));
  const before = await page.evaluate(() => rendererReplayByteBudget.snapshot());
  assert.ok(before.storedBytes <= 24 * 1024 * 1024 && before.storedBytes > 20 * 1024 * 1024);
  assert.ok(before.tailCount < 64, 'global eviction must remove empty tails from the global owner');
  await page.evaluate(() => runPair[0].reset());
  const remaining = await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes);
  assert.ok(remaining > 0 && remaining < before.storedBytes);
  await page.evaluate(() => clearHook());
  assert.deepEqual(await page.evaluate(() => [
    rendererReplayByteBudget.snapshot().storedBytes, runListeners.size, hiddenListeners.size
  ]), [0, 0, 0]);
  await page.evaluate(() => {
    mount('chatRunPair', budgetProps, true);
    beginBudgetRun(0, 'strict-remount');
  });
  await page.waitForFunction(() => runPair[0].state.status === 'running');
  assert.ok(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes) > 0);
  await page.evaluate(() => clearHook());
  assert.equal(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes), 0);
});

test('a globally evicted empty replay tail rejects stale recovery and accepts the fresh server snapshot', async () => {
  await replayBudgetFixture();
  await page.evaluate(() => {
    beginBudgetRun(0, 'recover');
    emitBudgetEvent(0, 'recover', 2, {type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'old'}});
    endBudgetRun(0, 'recover', 3, 'old');
    for (let run = 0; run < 4; run++) {
      const runId = 'competing-' + run;
      beginBudgetRun(1, runId);
      emitBudgetEvent(1, runId, 2, {type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'x'.repeat(7 * 1024 * 1024)}});
    }
    emitBudgetEvent(0, 'recover', 5, {type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'five'}});
    window.staleRecovery = {
      kind:'replay_gap', runId:'recover', requestedAfterSequence:3, firstAvailableSequence:3,
      snapshot:{version:1, runId:'recover', throughSequence:2, historyComplete:true,
        state:{...createEmptyChatRunState(), runId:'recover', threadId:'a', status:'running', assistantMessage:'stale'}},
      events:[]
    };
    runPair[0].applyReplay(staleRecovery, 3);
  });
  await page.waitForFunction(() => runPair[0].errorMessage?.includes('Run history changed during recovery'));
  assert.equal(await page.evaluate(() => runPair[0].state.historyComplete), false);
  await page.evaluate(() => runPair[0].applyReplay({
    ...staleRecovery, firstAvailableSequence:6,
    snapshot:{...staleRecovery.snapshot, throughSequence:5,
      state:{...staleRecovery.snapshot.state, assistantMessage:'server-through-five'}}
  }, 3));
  await page.waitForFunction(() => runPair[0].state.assistantMessage === 'server-through-five' && runPair[0].state.historyComplete);
  await page.evaluate(() => replayGate.resolve(ok(staleRecovery)));
  await page.waitForTimeout(30);
  assert.deepEqual(await page.evaluate(() => [
    runPair[0].state.assistantMessage, runPair[0].errorMessage
  ]), ['server-through-five', null]);
  await page.evaluate(() => clearHook());
  assert.equal(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes), 0);
});

test('12k sequenced events preserve hidden flush, subagents and terminal delivery without duplicate deltas', async () => {
  await replayBudgetFixture();
  await page.evaluate(() => {
    beginBudgetRun(0, 'long');
    hiddenListeners.get(0)({hidden:true});
    window.emitLongHalf = start => {
      for (let index = start; index < start + 6000; index++) {
        emitBudgetEvent(0, 'long', index + 2, index % 1000 === 0 ? {
          type:'subagent_event', sequence:index + 1,
          identity:{subagentId:'sub-' + index, parentSubagentId:null, name:'scout', depth:1, path:['scout']},
          event:{kind:'started'}
        } : {type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'x'}});
      }
    };
    emitLongHalf(0);
  });
  assert.equal(await page.evaluate(() => runPair[0].state.assistantMessage), '');
  await page.evaluate(() => hiddenListeners.get(0)({hidden:false}));
  await page.waitForFunction(() => runPair[0].state.assistantMessage.length === 5994 && runPair[0].state.subagents.length === 6);
  await page.evaluate(() => {
    hiddenListeners.get(0)({hidden:true});
    emitLongHalf(6000);
    // A duplicate already-seen wrapper must never be appended or applied.
    emitBudgetEvent(0, 'long', 12_001, {type:'assistant_block', block:{kind:'text', blockId:'text', phase:'delta', text:'duplicate'}});
    endBudgetRun(0, 'long', 12_002, 'x'.repeat(11_988));
  });
  await page.waitForFunction(() => runPair[0].state.status === 'completed');
  assert.deepEqual(await page.evaluate(() => [
    runPair[0].state.assistantMessage.length, runPair[0].state.subagents.length,
    runPair[0].state.historyComplete, runPair[0].errorMessage
  ]), [11_988, 12, true, null]);
  assert.ok(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes) <= 24 * 1024 * 1024);
  await page.evaluate(() => clearHook());
});

test('hidden run approvals and continuation update authoritative state immediately in event order', async () => {
  await replayBudgetFixture();
  const transitions = await page.evaluate(() => {
    beginBudgetRun(0, 'hidden-control');
    hiddenListeners.get(0)({hidden:true});
    const emit=(sequence,event)=>emitBudgetEvent(0,'hidden-control',sequence,event);
    const snapshot=()=>{
      const state=runPair[0].getCurrentState();
      return {status:state.status,text:state.assistantMessage,interrupts:state.pendingInterrupts.map(item=>item.interruptId),error:state.errorMessage};
    };
    emit(2,{type:'assistant_block',block:{kind:'text',blockId:'text',phase:'delta',text:'Before approval. '}});
    const buffered=snapshot();
    const interrupt=interruptId=>({type:'run_interrupted',threadId:'a',interruptId,payload:{kind:'approval',request:{
      actionRequests:[{name:'write_file',args:{file_path:'draft.md'},description:'Write the reviewed draft'}],
      reviewConfigs:[{actionName:'write_file',allowedDecisions:['approve','reject']}]
    }}});
    emit(3,interrupt('first-approval'));
    const first=snapshot();
    emit(4,interrupt('second-approval'));
    const both=snapshot();
    emit(5,{type:'run_resumed',threadId:'a',interruptId:'first-approval'});
    const oneRemaining=snapshot();
    emit(6,{type:'run_resumed',threadId:'a',interruptId:'second-approval'});
    const resumed=snapshot();
    emit(7,{type:'assistant_block',block:{kind:'text',blockId:'text',phase:'delta',text:'After approval. '}});
    emit(8,{type:'run_failed',threadId:'a',code:'provider_unavailable',message:'Retry required',retryable:true});
    const failed=snapshot();
    emit(9,{type:'run_continued',threadId:'a',continuedAt:'now'});
    const continued=snapshot();
    emit(10,{type:'assistant_block',block:{kind:'text',blockId:'text',phase:'delta',text:'Continued.'}});
    // Already observed wrappers must not reintroduce approvals or duplicate output.
    emit(4,interrupt('second-approval'));
    hiddenListeners.get(0)({hidden:false});
    return {buffered,first,both,oneRemaining,resumed,failed,continued,visible:snapshot()};
  });
  assert.equal(transitions.buffered.text,'','ordinary hidden output remains batched');
  assert.deepEqual(transitions.first,{status:'waiting_user',text:'Before approval. ',interrupts:['first-approval'],error:null});
  assert.deepEqual(transitions.both.interrupts,['first-approval','second-approval']);
  assert.deepEqual(transitions.oneRemaining.interrupts,['second-approval']);
  assert.equal(transitions.oneRemaining.status,'waiting_user');
  assert.deepEqual(transitions.resumed,{status:'running',text:'Before approval. ',interrupts:[],error:null});
  assert.deepEqual(transitions.failed,{status:'failed',text:'Before approval. After approval. ',interrupts:[],error:'Retry required'});
  assert.deepEqual(transitions.continued,{status:'running',text:'Before approval. After approval. ',interrupts:[],error:null});
  assert.deepEqual(transitions.visible,{status:'running',text:'Before approval. After approval. Continued.',interrupts:[],error:null});
  await page.waitForFunction(()=>runPair[0].state.assistantMessage==='Before approval. After approval. Continued.');
  await page.evaluate(()=>clearHook());
  assert.deepEqual(await page.evaluate(()=>[rendererReplayByteBudget.snapshot().storedBytes,runListeners.size,hiddenListeners.size]),[0,0,0]);
});

test('conversation switch releases the old shared replay allocation', async () => {
  await chatFixture();
  await page.evaluate(() => {
    live({runId:'ra', sequence:1, createdAt:'now', event:{type:'run_started', runId:'ra', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'}});
    live({runId:'ra', sequence:2, createdAt:'now', event:{type:'assistant_block', runId:'ra', block:{kind:'text', blockId:'text', phase:'delta', text:'retained'}}});
  });
  assert.ok(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes) > 0);
  await page.evaluate(() => mount('chat', {...props, threadId:'b'}));
  await page.waitForFunction(() => latest.history.threadId === 'b');
  assert.equal(await page.evaluate(() => rendererReplayByteBudget.snapshot().storedBytes), 0);
  await page.evaluate(() => clearHook());
});

test('chat send includes currently enabled MCP servers and rereads changes for the next run', async () => {
  await chatSendFixture();
  assert.equal(await page.evaluate(() => latest.send(sendInput)), true);
  assert.deepEqual(await page.evaluate(() => sendCalls[0].enabledCapabilities), {
    mcpServers: ['enabled-exa'], skills: ['reader']
  });
  await page.evaluate(() => { mcpConfig.servers[0].enabled = false; mcpConfig.servers[1].enabled = true; });
  assert.equal(await page.evaluate(() => latest.send(sendInput)), true);
  assert.deepEqual(await page.evaluate(() => sendCalls[1].enabledCapabilities.mcpServers), ['disabled-server']);
});

test('chat send keeps the prompt and exposes MCP config lookup failure without starting a run', async () => {
  await chatSendFixture();
  await page.evaluate(() => { client.api.mcp.getConfig = async () => fail('MCP config unavailable'); });
  assert.equal(await page.evaluate(() => latest.send(sendInput)), false);
  await page.waitForFunction(() => latest.sending === false);
  assert.deepEqual(await page.evaluate(() => ({
    calls: sendCalls.length, pending: latest.pendingUserInput, error: latest.errorMessage
  })), {calls: 0, pending: 'Search once', error: 'MCP config unavailable'});
});

test('chat send stops before starting a run if its scope changes during MCP config lookup', async () => {
  await chatSendFixture();
  await page.evaluate(() => {
    window.mcpLookup = deferred();
    client.api.mcp.getConfig = () => mcpLookup.promise;
    window.sendingPromise = latest.send(sendInput);
  });
  await page.evaluate(() => mount('chat', {...props, threadId: 'b'}));
  await page.evaluate(() => mcpLookup.resolve(ok(mcpConfig)));
  assert.equal(await page.evaluate(() => sendingPromise), false);
  assert.deepEqual(await page.evaluate(() => ({calls: sendCalls.length, selected})), {calls: 0, selected: null});
});

test('chat dispatch serializes same-event sends before creating distinct dispatch keys', async () => {
  await chatSendFixture();
  await page.evaluate(() => {
    window.pendingDispatch = deferred();
    client.api.chat.startRun = request => {sendCalls.push(request); return pendingDispatch.promise;};
    window.dispatchResults = Promise.all([latest.send(sendInput), latest.send(sendInput)]);
  });
  await page.waitForFunction(() => sendCalls.length > 0);
  const count = await page.evaluate(() => sendCalls.length);
  await page.evaluate(() => pendingDispatch.resolve(ok({runId: 'send-run', threadId: 'a'})));
  assert.deepEqual(await page.evaluate(() => dispatchResults), [true, false]);
  assert.equal(count, 1);
});

async function chatControlFixture() {
  await chatSendFixture();
  await page.evaluate(() => live({
    type: 'run_started', runId: 'ra', threadId: 'a', providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'
  }));
  await page.waitForFunction(() => latest.runState.runId === 'ra');
}

for (const kind of ['question', 'approval', 'checkpoint']) {
  test(`chat resume serializes ${kind} with visible pending state`, async () => {
    await chatControlFixture();
    await page.evaluate(kind => {
      window.resumeCalls = [];
      window.pendingResume = deferred();
      client.api.chat.resumeRun = request => {resumeCalls.push(request); return pendingResume.promise;};
      client.api.chat.replayRunEvents = async () => ok({kind: 'events', runId: 'ra', events: []});
      const resume = () => kind === 'question' ? latest.resumeQuestion('q1', '保留回答') :
        kind === 'approval' ? latest.resumeApproval('a1', [{type: 'approve'}]) : latest.resumeCheckpoint('ra');
      window.resumeResults = Promise.all([resume(), resume()]);
    }, kind);
    const pending = await page.evaluate(() => ({count: resumeCalls.length, sending: latest.sending}));
    await page.evaluate(() => pendingResume.resolve(ok({runId: 'ra', threadId: 'a', resumedAt: 'now'})));
    const results = await page.evaluate(() => resumeResults);
    assert.deepEqual(pending, {count: 1, sending: true}, kind);
    assert.deepEqual(results, [true, false], kind);
    await page.waitForFunction(() => latest.sending === false);
  });

  test(`chat resume catches ${kind} bridge errors and unlocks a retry`, async () => {
    await chatControlFixture();
    const result = await page.evaluate(async kind => {
      const resume = () => kind === 'question' ? latest.resumeQuestion('q1', '保留回答') :
        kind === 'approval' ? latest.resumeApproval('a1', [{type: 'approve'}]) : latest.resumeCheckpoint('ra');
      client.api.chat.resumeRun = () => {throw new Error('bridge unavailable');};
      const sync = await Promise.allSettled([resume()]);
      client.api.chat.resumeRun = () => Promise.reject(new Error('transport disconnected'));
      const rejected = await Promise.allSettled([resume()]);
      client.api.chat.resumeRun = async () => ok({runId: 'ra', threadId: 'a', resumedAt: 'now'});
      client.api.chat.replayRunEvents = async () => ok({kind: 'events', runId: 'ra', events: []});
      return {sync: sync[0], rejected: rejected[0], retry: await resume()};
    }, kind);
    assert.deepEqual(result, {
      sync: {status: 'fulfilled', value: false}, rejected: {status: 'fulfilled', value: false}, retry: true
    }, kind);
    await page.waitForFunction(() => !latest.sending);
  });
}

test('chat stop sends one signal, catches bridge failures and retains the real run state', async () => {
  await chatControlFixture();
  await page.evaluate(() => {
    window.cancelCalls = 0; window.pendingCancel = deferred();
    client.api.chat.cancelRun = () => {cancelCalls++; return pendingCancel.promise;};
    client.api.chat.replayRunEvents = async () => ok({kind: 'events', runId: 'ra', events: [
      {runId: 'ra', sequence: 1, createdAt: 'now', event: {
        type: 'run_cancelled', runId: 'ra', threadId: 'a', reason: 'user_cancelled'
      }}
    ]});
    window.cancelResults = Promise.all([latest.cancel(), latest.cancel()]);
  });
  await page.waitForFunction(() => latest.cancelling);
  const count = await page.evaluate(() => cancelCalls);
  await page.evaluate(() => pendingCancel.resolve(ok({runId: 'ra', cancelled: true})));
  await page.evaluate(() => cancelResults);
  await page.waitForFunction(() => latest.runState.status === 'cancelled' && !latest.cancelling);
  assert.equal(count, 1);
});

test('chat stop keeps the run state and unlocks retry if replay has no terminal event', async () => {
  await chatControlFixture();
  await page.evaluate(() => {
    client.api.chat.cancelRun = async () => ok({runId: 'ra', cancelled: true});
    client.api.chat.replayRunEvents = async () => ok({kind: 'events', runId: 'ra', events: []});
    return latest.cancel();
  });
  await page.waitForFunction(() => !latest.cancelling && latest.errorMessage === '未确认停止。可重试。');
  assert.equal(await page.evaluate(() => latest.runState.status), 'running');
});

test('chat stop catches bridge failures and unlocks a retry', async () => {
  await chatControlFixture();
  const failure = await page.evaluate(async () => {
    client.api.chat.cancelRun = () => {throw new Error('stop unavailable');};
    return (await Promise.allSettled([latest.cancel()]))[0].status;
  });
  assert.equal(failure, 'fulfilled');
  await page.waitForFunction(() => latest.errorMessage === 'stop unavailable');
});

async function persistedHistoryFixture({
  threadId = 'history-a',
  initialPage,
  switchedPage,
  reloadPages = [],
  beforePages = [],
  afterPages = [],
  deferredInitial = false,
  deferredBefore = false
}) {
  await page.evaluate((input) => {
    window.historyCalls = [];
    window.initialCounts = {};
    window.reloadPages = input.reloadPages;
    window.beforePages = input.beforePages;
    window.afterPages = input.afterPages;
    window.initialPageDeferred = input.deferredInitial ? deferred() : null;
    window.beforePageDeferred = input.deferredBefore ? deferred() : null;
    window.beforeDeferredUsed = false;
    window.live = null;
    window.client = {api: {
      window: {onHidden: () => () => {}},
      chat: {
        onRunEvent: cb => { live = cb; return () => { live = null; }; },
        getActiveRun: async () => ok(null),
        replayRunEvents: async () => ok({kind:'events', runId:'ra', events: []})
      },
      tasks: {
        getThreadMessages: async request => {
          historyCalls.push(structuredClone(request));
          if (request.cursor === null) {
            const count = initialCounts[request.threadId] ?? 0;
            initialCounts[request.threadId] = count + 1;
            if (count === 0 && request.threadId === input.threadId && initialPageDeferred !== null) {
              return initialPageDeferred.promise;
            }
            if (count === 0) {
              return ok(request.threadId === input.threadId ? input.initialPage : input.switchedPage);
            }
            return ok(reloadPages.shift() ?? input.initialPage);
          }
          if (request.cursor.direction === 'before') {
            if (!beforeDeferredUsed && beforePageDeferred !== null) {
              beforeDeferredUsed = true;
              return beforePageDeferred.promise;
            }
            return ok(beforePages.shift());
          }
          return ok(afterPages.shift());
        }
      }
    }};
    window.props = {client, threadId: input.threadId, projectId: 'p', workspacePath: '/p', onThreadId: () => {}};
    mount('chat', props, true);
  }, {threadId, initialPage, switchedPage, reloadPages, beforePages, afterPages, deferredInitial, deferredBefore});
  await page.waitForFunction(() => typeof live === 'function' && historyCalls.length > 0);
  if (!deferredInitial) {
    await page.waitForFunction(() => latest.history.loadingInitial === false);
  }
}

function persistedEvent(threadId, sequence) {
  return {
    id: threadId + '-event-' + sequence,
    threadId,
    runId: 'run-' + threadId,
    createdAt: '2026-10-27T00:00:00.000Z',
    sequence,
    type: 'message',
    payload: {role: 'user', content: 'message ' + sequence}
  };
}

function persistedPage(threadId, first, last, options = {}) {
  const items = [];
  for (let sequence = first; sequence <= last; sequence += 1) {
    items.push(persistedEvent(threadId, sequence));
  }
  return {
    items,
    hasMoreBefore: options.hasMoreBefore ?? false,
    hasMoreAfter: options.hasMoreAfter ?? false,
    oldestSequence: items[0]?.sequence ?? null,
    newestSequence: items.at(-1)?.sequence ?? null
  };
}

test('switching conversations ignores old active-run response and unrelated live events', async () => {
  await chatFixture();
  await page.evaluate(() => { mount('chat', {...props, threadId: 'b'}); activeA.resolve(ok({runId: 'ra'})); });
  await page.waitForFunction(() => latest.history.threadId === 'b');
  assert.equal(await page.evaluate(() => replayCalls.length), 0);
  await page.evaluate(() => live({type:'run_started', runId:'ra', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'}));
  assert.equal(await page.evaluate(() => latest.runState.status), 'idle');
});

test('persisted history reconciles an event that arrives during initial load and retains the newest window', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 1, 400),
    afterPages: [
      persistedPage('history-a', 400, 450, {hasMoreAfter: true}),
      persistedPage('history-a', 450, 500)
    ],
    deferredInitial: true
  });
  await page.evaluate(() => live({
    type: 'run_started', runId: 'run-history-a', threadId: 'history-a',
    providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'
  }));
  await page.evaluate((initialPage) => initialPageDeferred.resolve(ok(initialPage)), persistedPage('history-a', 1, 400));
  await page.waitForFunction(() => historyCalls.length === 3 && latest.history.events.length === 400 && latest.history.events.at(-1).sequence === 500);
  assert.deepEqual(await page.evaluate(() => ({
    cursors: historyCalls.slice(1).map(request => request.cursor),
    first: latest.history.events[0].sequence,
    last: latest.history.events.at(-1).sequence,
    count: latest.history.events.length,
    hasMoreBefore: latest.history.hasMoreBefore,
    tailTrimmed: latest.history.tailTrimmed,
    trimRevision: latest.history.trimRevision
  })), {
    cursors: [
      {direction: 'after', sequence: 400},
      {direction: 'after', sequence: 450}
    ],
    first: 101,
    last: 500,
    count: 400,
    hasMoreBefore: true,
    tailTrimmed: false,
    trimRevision: 2
  });
});

for (const deferredInitial of [false, true]) {
  test(`first run can fill an empty transcript when it starts ${deferredInitial ? 'during' : 'after'} initial history`, async () => {
    const empty = persistedPage('history-a', 1, 0);
    await persistedHistoryFixture({deferredInitial, initialPage: empty,
      reloadPages: [persistedPage('history-a', 8, 9, {hasMoreBefore: true})]});
    await page.evaluate(() => live({type: 'run_started', runId: 'run-history-a', threadId: 'history-a',
      providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'}));
    await page.waitForFunction(() => latest.runState.runId === 'run-history-a');
    if (deferredInitial) await page.evaluate(value => initialPageDeferred.resolve(ok(value)), empty);
    await page.waitForFunction(() => latest.messages.some(row => row.content === 'message 9'));
    assert.deepEqual(await page.evaluate(() => ({
      cursors: historyCalls.map(request => request.cursor), more: latest.history.hasMoreBefore,
      text: latest.messages.map(row => row.content)
    })), {cursors: [null, null], more: true, text: ['message 8', 'message 9']});
  });
}

test('run signals during a pending history read coalesce without losing the newest cursor', async () => {
  await persistedHistoryFixture({initialPage: persistedPage('history-a', 1, 1)});
  await page.evaluate(() => {
    window.historyPending = [];
    client.api.tasks.getThreadMessages = request => {
      const pending = deferred();
      historyCalls.push(request);
      historyPending.push(pending);
      return pending.promise;
    };
  });
  for (const id of ['run-1', 'run-2', 'run-1']) {
    await page.evaluate(runId => live({type: 'run_started', runId, threadId: 'history-a',
      providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'}), id);
    await page.waitForFunction(runId => latest.runState.runId === runId, id);
  }
  assert.equal(await page.evaluate(() => historyPending.length), 1, 'no parallel reads of the same cursor');
  await page.evaluate(value => historyPending[0].resolve(ok(value)), persistedPage('history-a', 2, 2));
  await page.waitForFunction(() => historyPending.length === 2);
  await page.evaluate(value => historyPending[1].resolve(ok(value)), persistedPage('history-a', 3, 3));
  await page.waitForFunction(() => latest.history.events.at(-1)?.sequence === 3);
  assert.deepEqual(await page.evaluate(() => historyCalls.map(request => request.cursor)),
    [null, {direction: 'after', sequence: 1}, {direction: 'after', sequence: 2}]);
});

test('older-page prepend trims the tail, and reloadLatest starts a new window', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 101, 500, {hasMoreBefore: true}),
    beforePages: [persistedPage('history-a', 1, 100)],
    reloadPages: [persistedPage('history-a', 401, 500, {hasMoreBefore: true})]
  });
  await page.evaluate(() => latest.history.loadOlder());
  await page.waitForFunction(() => latest.history.prependRevision === 1 && latest.history.tailTrimmed);
  assert.deepEqual(await page.evaluate(() => ({
    cursor: historyCalls[1].cursor,
    first: latest.history.events[0].sequence,
    last: latest.history.events.at(-1).sequence,
    count: latest.history.events.length,
    hasMoreBefore: latest.history.hasMoreBefore,
    prependRevision: latest.history.prependRevision
  })), {
    cursor: {direction: 'before', sequence: 101},
    first: 1,
    last: 400,
    count: 400,
    hasMoreBefore: false,
    prependRevision: 1
  });
  await page.evaluate(() => latest.history.reloadLatest());
  await page.waitForFunction(() => latest.history.windowEpoch === 1 && !latest.history.tailTrimmed);
  assert.deepEqual(await page.evaluate(() => ({
    cursor: historyCalls[2].cursor,
    first: latest.history.events[0].sequence,
    last: latest.history.events.at(-1).sequence,
    count: latest.history.events.length,
    hasMoreBefore: latest.history.hasMoreBefore
  })), {
    cursor: null,
    first: 401,
    last: 500,
    count: 100,
    hasMoreBefore: true
  });
});

test('dense event history pages preserve a bounded window without requiring forty messages', async () => {
  const densePage = (first, last) => {
    const value = persistedPage('history-a', first, last, {hasMoreBefore: first > 1});
    value.items = value.items.map(event => {
      const turn = Math.floor((event.sequence - 1) / 50);
      const user = (event.sequence - 1) % 50 === 0;
      return {...event, runId: `dense-run-${turn}`, payload: {
        role: user ? 'user' : 'assistant', content: `${user ? 'question' : 'answer'} ${turn}`
      }};
    });
    return value;
  };
  await persistedHistoryFixture({
    initialPage: densePage(12401, 12500),
    beforePages: Array.from({length: 6}, (_, index) => densePage(12301 - index * 100, 12400 - index * 100)),
    reloadPages: [densePage(12401, 12500)]
  });
  assert.equal(await page.evaluate(() => latest.history.events.length), 100);
  assert.equal(await page.evaluate(() => latest.messages.length), 4);
  for (let index = 0; index < 6; index += 1) {
    await page.evaluate(() => latest.history.loadOlder());
    await page.waitForFunction(revision => latest.history.prependRevision === revision, index + 1);
    assert.equal(await page.evaluate(() => latest.history.events.length), Math.min(400, (index + 2) * 100));
  }
  assert.deepEqual(await page.evaluate(() => ({
    cursors: historyCalls.map(request => request.cursor),
    limits: [...new Set(historyCalls.map(request => request.limit))],
    first: latest.history.events[0].sequence, last: latest.history.events.at(-1).sequence,
    events: latest.history.events.length, messages: latest.messages.length,
    tailTrimmed: latest.history.tailTrimmed, hasMoreBefore: latest.history.hasMoreBefore, error: latest.history.error
  })), {
    cursors: [null, ...Array.from({length: 6}, (_, index) => ({direction: 'before', sequence: 12401 - index * 100}))],
    limits: [100], first: 11801, last: 12200, events: 400, messages: 16,
    tailTrimmed: true, hasMoreBefore: true, error: null
  });
  await page.evaluate(() => latest.history.reloadLatest());
  await page.waitForFunction(() => latest.history.windowEpoch === 1);
  assert.deepEqual(await page.evaluate(() => ({
    events: latest.history.events.length, messages: latest.messages.length,
    first: latest.history.events[0].sequence, last: latest.history.events.at(-1).sequence,
    tailTrimmed: latest.history.tailTrimmed
  })), {events: 100, messages: 4, first: 12401, last: 12500, tailTrimmed: false});
});

test('latest history reload has one visible pending request and permits retry after failure', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 101, 500, {hasMoreBefore: true}),
    beforePages: [persistedPage('history-a', 1, 100)]
  });
  await page.evaluate(() => latest.history.loadOlder());
  await page.waitForFunction(() => latest.history.tailTrimmed);
  const requestCount = await page.evaluate(() => {
    window.latestPageDeferred = deferred();
    client.api.tasks.getThreadMessages = request => {
      historyCalls.push(request);
      return latestPageDeferred.promise;
    };
    window.reloadResults = Promise.all([latest.history.reloadLatest(), latest.history.reloadLatest()]);
    return historyCalls.length - 2;
  });
  const pending = {count: requestCount, pending: await page.evaluate(() => latest.history.loadingLatest === true)};
  await page.evaluate(() => latestPageDeferred.reject(new Error('history bridge unavailable')));
  await page.evaluate(() => reloadResults);
  await page.waitForFunction(() => latest.history.error === 'history bridge unavailable');
  await page.evaluate(async latestPage => {
    client.api.tasks.getThreadMessages = async request => {
      historyCalls.push(request);
      return ok(latestPage);
    };
    await latest.history.reloadLatest();
  }, persistedPage('history-a', 401, 500, {hasMoreBefore: true}));
  await page.waitForFunction(() => latest.history.windowEpoch === 1 && !latest.history.loadingLatest);
  const result = await page.evaluate(() => ({count: historyCalls.length - 2,
    first: latest.history.events[0].sequence, epoch: latest.history.windowEpoch, error: latest.history.error}));
  assert.deepEqual(pending, {count: 1, pending: true});
  assert.deepEqual(result, {count: 2, first: 401, epoch: 1, error: null});
});

test('unmounting initial history prevents its delayed catch-up request', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 1, 2),
    afterPages: [persistedPage('history-a', 3, 4)],
    deferredInitial: true
  });
  await page.evaluate(() => live({
    type: 'run_started', runId: 'run-history-a', threadId: 'history-a',
    providerId: 'p', modelId: 'm', mode: 'chat', createdAt: 'now'
  }));
  await page.evaluate(async initialPage => {
    clearHook();
    initialPageDeferred.resolve(ok(initialPage));
    await new Promise(resolve => setTimeout(resolve, 0));
  }, persistedPage('history-a', 1, 2));
  assert.equal(await page.evaluate(() => historyCalls.length), 1);
});

test('failed initial history can retry without requiring a trimmed tail', async () => {
  await persistedHistoryFixture({initialPage: persistedPage('history-a', 1, 2), deferredInitial: true});
  await page.evaluate(() => initialPageDeferred.resolve(fail('initial history unavailable')));
  await page.waitForFunction(() => latest.history.error === 'initial history unavailable');
  await page.evaluate(() => latest.history.reloadLatest());
  assert.deepEqual(await page.evaluate(() => ({count: historyCalls.length,
    ids: latest.history.events.map(event => event.id), error: latest.history.error})), {
    count: 2, ids: ['history-a-event-1', 'history-a-event-2'], error: null
  });
});

test('stale older-page response cannot replace the selected thread history', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 201, 300, {hasMoreBefore: true}),
    switchedPage: persistedPage('history-b', 1001, 1001),
    deferredBefore: true
  });
  await page.evaluate(() => { window.olderLoad = latest.history.loadOlder(); });
  await page.waitForFunction(() => historyCalls.length === 2 && latest.history.loadingOlder);
  await page.evaluate(() => mount('chat', {...props, threadId: 'history-b'}));
  await page.waitForFunction(() => latest.history.threadId === 'history-b' && !latest.history.loadingInitial);
  await page.evaluate((beforePage) => beforePageDeferred.resolve(ok(beforePage)), persistedPage('history-a', 101, 200));
  await page.evaluate(async () => await olderLoad);
  assert.deepEqual(await page.evaluate(() => ({
    threadId: latest.history.threadId,
    ids: latest.history.events.map(event => event.id),
    loadingOlder: latest.history.loadingOlder,
    error: latest.history.error
  })), {
    threadId: 'history-b',
    ids: ['history-b-event-1001'],
    loadingOlder: false,
    error: null
  });
});

test('stale initial history response cannot replace the selected thread', async () => {
  await persistedHistoryFixture({
    initialPage: persistedPage('history-a', 1, 2),
    switchedPage: persistedPage('history-b', 1001, 1001),
    deferredInitial: true
  });
  await page.evaluate(() => mount('chat', {...props, threadId: 'history-b'}));
  await page.waitForFunction(() => latest.history.threadId === 'history-b' && !latest.history.loadingInitial);
  await page.evaluate(async (initialPage) => {
    initialPageDeferred.resolve(ok(initialPage));
    await new Promise(resolve => setTimeout(resolve, 0));
  }, persistedPage('history-a', 1, 2));
  assert.deepEqual(await page.evaluate(() => ({
    threadId: latest.history.threadId,
    eventIds: latest.history.events.map(event => event.id),
    loadingInitial: latest.history.loadingInitial,
    error: latest.history.error
  })), {
    threadId: 'history-b',
    eventIds: ['history-b-event-1001'],
    loadingInitial: false,
    error: null
  });
});

test('transcript virtual index preserves the visible key across prepend, trim, and reload', async () => {
  const original = Array.from({length: 400}, (_, index) => 'event-' + (101 + index));
  const prepended = Array.from({length: 400}, (_, index) => 'event-' + (1 + index));
  await page.evaluate((messageKeys) => mount('transcriptIndex', {
    threadId: 'history-a', messageCount: messageKeys.length, messageKeys,
    prependRevision: 0, trimRevision: 0, windowEpoch: 0
  }, true), original);
  const originalIndex = await page.evaluate(() => latest);
  await page.evaluate((messageKeys) => mount('transcriptIndex', {
    threadId: 'history-a', messageCount: messageKeys.length, messageKeys,
    prependRevision: 1, trimRevision: 0, windowEpoch: 0
  }), prepended);
  const prependedIndex = await page.evaluate(() => latest);
  assert.equal(prependedIndex + 100, originalIndex);

  await page.evaluate((messageKeys) => mount('transcriptIndex', {
    threadId: 'history-a', messageCount: messageKeys.length, messageKeys,
    prependRevision: 1, trimRevision: 0, windowEpoch: 1
  }), Array.from({length: 100}, (_, index) => 'event-' + (401 + index)));
  assert.equal(await page.evaluate(() => latest), 1_000_000);
  assert.deepEqual(await page.evaluate(() => buildTranscriptVirtuosoWindow({firstItemIndex: latest, messageCount: 100})), {
    firstItemIndex: 1_000_000,
    initialTopMostItemIndex: 1_000_099
  });

  const recentStart = Array.from({length: 400}, (_, index) => 'event-' + (1 + index));
  const recentEnd = Array.from({length: 400}, (_, index) => 'event-' + (51 + index));
  await page.evaluate((messageKeys) => mount('transcriptIndex', {
    threadId: 'history-trim', messageCount: messageKeys.length, messageKeys,
    prependRevision: 0, trimRevision: 0, windowEpoch: 0
  }, true), recentStart);
  const beforeTrimIndex = await page.evaluate(() => latest);
  await page.evaluate((messageKeys) => mount('transcriptIndex', {
    threadId: 'history-trim', messageCount: messageKeys.length, messageKeys,
    prependRevision: 0, trimRevision: 1, windowEpoch: 0
  }), recentEnd);
  assert.equal(await page.evaluate(() => latest), beforeTrimIndex + 50);
});

async function transcriptMetrics() {
  return page.evaluate(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    if (!parent) return {missing: true};
    const parentRect = parent.getBoundingClientRect();
    const rows = [...parent.querySelectorAll('[data-testid="assistant-message-user"], [data-testid="assistant-message-assistant"]')];
    const visible = rows.filter(row => {
      const rect = row.getBoundingClientRect();
      return row.checkVisibility({visibilityProperty: true}) && rect.bottom > parentRect.top && rect.top < parentRect.bottom;
    });
    const describe = row => row ? {text: row.textContent.slice(0, 100), top: row.getBoundingClientRect().top - parentRect.top,
      height: row.getBoundingClientRect().height, visible: row.checkVisibility({visibilityProperty: true}),
      index: row.closest('[data-index]')?.getAttribute('data-index')} : null;
    return {scrollTop: parent.scrollTop, scrollHeight: parent.scrollHeight, clientHeight: parent.clientHeight,
      firstItemIndex: parent.dataset.firstItemIndex, messageCount: parent.dataset.messageCount,
      mountedCount: rows.length, firstMounted: describe(rows[0]), lastMounted: describe(rows.at(-1)),
      firstVisible: describe(visible[0]), lastVisible: describe(visible.at(-1)),
      list: parent.querySelector('[data-testid="virtuoso-item-list"]')?.getAttribute('style'),
      session: window.latest?.history ? {runId: latest.runState.runId, status: latest.runState.status,
        events: latest.history.events.length, firstSequence: latest.history.events[0]?.sequence,
        lastSequence: latest.history.events.at(-1)?.sequence, historyError: latest.history.error,
        messages: latest.messages.map(message => ({key: message.key, length: message.content.length}))} : null,
      visibility: document.visibilityState};
  });
}

test('five hundred retained transcript messages render only viewport rows and scroll to both ends', async () => {
  const messages = Array.from({length: 500}, (_, index) => ({
    key: `virtual-message-${index}`, source: 'persisted', role: 'user', content: `Message ${index}`,
    reasoning: null, blocks: [], interrupts: [], isStreaming: false
  }));
  await page.evaluate(messages => {
    clearHook();
    window.latest = null;
    mountTranscript({threadId: 'virtual-500', messages, prependRevision: 0, trimRevision: 0,
      windowEpoch: 0, tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
      loadOlder: async () => {}, onJumpToLatest: async () => {}});
  }, messages);
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.dataset.messageCount === '500' && node.scrollTop > 0
      && node.scrollHeight - node.clientHeight - node.scrollTop <= 2
      && node.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty: true})
      && [...node.querySelectorAll('[data-testid="assistant-message-user"]')].some(row => row.textContent === 'Message 499'
        && row.checkVisibility({visibilityProperty: true}));
  });
  const tail = await transcriptMetrics();
  assert.ok(tail.mountedCount > 0 && tail.mountedCount < 50 && tail.lastVisible?.text === 'Message 499', JSON.stringify(tail));
  await page.evaluate(() => { document.querySelector('[data-testid="assistant-transcript"]').scrollTop = 0; });
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop === 0 && node.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty: true})
      && [...node.querySelectorAll('[data-testid="assistant-message-user"]')]
        .some(row => row.textContent === 'Message 0' && row.checkVisibility({visibilityProperty: true}));
  });
  await page.getByTestId('assistant-scroll-bottom').waitFor();
  const head = await transcriptMetrics();
  assert.ok(head.mountedCount > 0 && head.mountedCount < 50 && head.firstVisible?.text === 'Message 0', JSON.stringify(head));
  await page.getByTestId('assistant-scroll-bottom').click();
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  });
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'detached'});
  if (process.env.ROC_TRANSCRIPT_VERIFICATION_OUTPUT) {
    writeFileSync(process.env.ROC_TRANSCRIPT_VERIFICATION_OUTPUT, JSON.stringify({
      messages: messages.length, tail, head, returnedToLatest: true
    }, null, 2) + '\n');
    await page.locator('#transcript-fixture').screenshot({path: process.env.ROC_TRANSCRIPT_VERIFICATION_OUTPUT + '.png'});
  }
});

test('a trimmed history window keeps the latest button available even at its own bottom', async () => {
  await page.evaluate(() => {
    clearHook();
    window.latest = null;
    window.latestJumps = 0;
    window.trimmedProps = {
      threadId: 'trimmed-history',
      messages: Array.from({length: 12}, (_, index) => ({
        key: `trimmed-${index}`, source: 'persisted', role: 'user', content: `Older message ${index}`,
        reasoning: null, blocks: [], interrupts: [], isStreaming: false
      })),
      prependRevision: 0, trimRevision: 0, windowEpoch: 0,
      tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
      loadOlder: async () => {},
      onJumpToLatest: async () => {
        latestJumps += 1;
        mountTranscript({...trimmedProps, tailTrimmed: false, windowEpoch: 1});
      }
    };
    mountTranscript(trimmedProps);
  });
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2
      && node.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty: true});
  });
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'detached'});
  await page.evaluate(() => mountTranscript({...trimmedProps, tailTrimmed: true}));
  await page.getByRole('button', {name: '滚动到最新'}).waitFor({state: 'visible', timeout: 1500});
  const jump = page.getByTestId('assistant-scroll-bottom');
  await page.evaluate(() => mountTranscript({...trimmedProps, tailTrimmed: true, loadingLatest: true}));
  await expect(jump).toHaveAccessibleName('正在读取最新记录');
  await expect(jump).toHaveAttribute('aria-busy', 'true');
  await jump.evaluate(button => button.click());
  assert.equal(await page.evaluate(() => latestJumps), 0);
  const leaving = await page.evaluate(() => {
    mountTranscript(trimmedProps);
    const button = document.querySelector('[data-testid="assistant-scroll-bottom"]');
    const inert = !button || button.inert && button.getAttribute('aria-hidden') === 'true';
    mountTranscript({...trimmedProps, tailTrimmed: true});
    return inert;
  });
  assert.equal(leaving, true);
  await expect(jump).toHaveAccessibleName('滚动到最新');
  await page.getByTestId('assistant-scroll-bottom').click();
  assert.equal(await page.evaluate(() => latestJumps), 1);
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'detached'});
});

for (const delay of [0, 250]) test(`native upward scrolling retains tall history after a ${delay}ms older-page response`, async () => {
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].show();
    BrowserWindow.getAllWindows()[0].focus();
  });
  await page.evaluate(delay => {
    clearHook();
    window.latest = null;
    window.pageRequests = 0;
    const base = {source: 'persisted', role: 'user', reasoning: null, blocks: [], interrupts: [], isStreaming: false};
    const message = index => ({...base, key: `native-page-${index}`,
      content: `History ${index} ` + 'Keep the original evidence and reading position. '.repeat(500)});
    window.nativePageProps = {
      threadId: `native-pages-${delay}`, messages: [message(10), message(11)],
      prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false,
      hasMoreBefore: true, loadingOlder: false,
      loadOlder: async () => {
        if (pageRequests > 0) return;
        pageRequests += 1;
        nativePageProps = {...nativePageProps, loadingOlder: true};
        mountTranscript(nativePageProps);
        await new Promise(resolve => setTimeout(resolve, delay));
        nativePageProps = {...nativePageProps, messages: [message(8), message(9), ...nativePageProps.messages],
          prependRevision: 1, loadingOlder: false, hasMoreBefore: false};
        mountTranscript(nativePageProps);
      },
      onJumpToLatest: async () => {}
    };
    mountTranscript(nativePageProps);
  }, delay);
  const scroller = page.getByTestId('assistant-transcript');
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 4
      && node.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty: true});
  });
  const height = await scroller.evaluate(node => node.scrollHeight);
  await scroller.evaluate(node => {node.scrollTop = Math.floor(node.scrollTop / 2);});
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'visible'});
  await page.getByTestId('assistant-scroll-bottom').click();
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 4;
  });
  await scroller.hover({position: {x: 8, y: 100}});
  await page.mouse.wheel(0, -height * 2);
  await page.waitForFunction(() => document.querySelector('[data-testid="assistant-transcript"]')?.dataset.prependRevision === '1');
  const samples = await scroller.evaluate(node => new Promise(resolve => {
    const started = performance.now(), values = [];
    const sample = () => {
      values.push({top: node.scrollTop, height: node.scrollHeight, client: node.clientHeight});
      if (performance.now() - started >= 500) resolve(values);
      else requestAnimationFrame(sample);
    };
    sample();
  }));
  const last = samples.at(-1);
  assert.ok(last.height - last.client - last.top > 100, JSON.stringify(samples));
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'visible', timeout: 1500});
});

test('native upward scrolling through dense session events keeps the loaded history visible', async () => {
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].show();
    BrowserWindow.getAllWindows()[0].focus();
  });
  await page.evaluate(() => {
    clearHook();
    window.historyCalls = [];
    window.historyRows = Array.from({length: 800}, (_, index) => {
      const sequence = index + 1, turn = Math.floor(index / 43);
      return {id: `dense-session-${sequence}`, threadId: 'dense-session', runId: `turn-${turn}`, sequence,
        createdAt: '2026-12-01T00:00:00.000Z', type: 'message', payload: {
          role: index % 43 === 0 ? 'user' : 'assistant',
          content: index % 43 === 0 ? `Question ${turn} ` + 'Preserve this original research instruction. '.repeat(500) : `Answer ${turn}`
        }};
    });
    window.client = {api: {
      window: {onHidden: () => () => {}},
      chat: {onRunEvent: callback => {window.live = callback; return () => {};}, getActiveRun: async () => ok(null),
        runInputs: async request => ok({...request, items: []})},
      tasks: {getThreadMessages: async request => {
        historyCalls.push(structuredClone(request));
        const earlier = request.cursor === null ? historyRows : historyRows.filter(event => event.sequence < request.cursor.sequence);
        const items = earlier.slice(-100);
        await new Promise(resolve => setTimeout(resolve, 10));
        return ok({items, hasMoreBefore: items[0]?.sequence > 1, hasMoreAfter: false,
          oldestSequence: items[0]?.sequence ?? null, newestSequence: items.at(-1)?.sequence ?? null});
      }}
    }};
    mountSessionTranscript({client, threadId: 'dense-session', projectId: 'p', workspacePath: '/p', onThreadId: () => {}});
  });
  const scroller = page.getByTestId('assistant-transcript');
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 4
      && node.querySelector('[data-testid="virtuoso-item-list"]')?.checkVisibility({visibilityProperty: true});
  });
  const revision = await scroller.getAttribute('data-prepend-revision');
  const height = await scroller.evaluate(node => node.scrollHeight);
  await scroller.hover({position: {x: 8, y: 100}});
  await page.mouse.wheel(0, -height * 2);
  await page.waitForFunction(previous => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return Number(node?.dataset.prependRevision) > Number(previous) && node?.dataset.loadingOlder === 'false';
  }, revision);
  await page.waitForTimeout(500);
  const metrics = await transcriptMetrics();
  assert.ok(metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop > 100, JSON.stringify(metrics));
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'visible', timeout: 1500});
});

for (const delay of [0, 100, 250]) test(`prepending unequal rows preserves the top of a tall assistant message after ${delay}ms`, async () => {
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].show();
    BrowserWindow.getAllWindows()[0].focus();
  });
  await page.evaluate(delay => {
    clearHook();
    window.pageRequests = 0;
    const message = index => ({
      key: `unequal-history-${index}`, source: 'persisted', role: 'assistant',
      content: 'Preserve the original research evidence and its reading position. '.repeat(320),
      reasoning: null, blocks: [], interrupts: [], isStreaming: false
    });
    window.unequalProps = {
      threadId: `unequal-prepend-${delay}`, messages: [message(2)],
      prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false,
      hasMoreBefore: true, loadingOlder: false,
      loadOlder: async () => {
        if (pageRequests++ > 0) return;
        unequalProps = {...unequalProps, loadingOlder: true};
        mountTranscript(unequalProps);
        await new Promise(resolve => setTimeout(resolve, delay));
        unequalProps = {...unequalProps, messages: [message(0), {
          ...message(1), role: 'user', content: 'Short question'
        }, ...unequalProps.messages], prependRevision: 1, loadingOlder: false, hasMoreBefore: false};
        mountTranscript(unequalProps);
      },
      onJumpToLatest: async () => {}, onOpenArtifact: () => {}, onReadGateContext: async () => null
    };
    mountTranscript(unequalProps);
    Object.assign(document.getElementById('transcript-fixture').style, {width: '344px', height: '538px'});
  }, delay);
  const scroller = page.getByTestId('assistant-transcript');
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 4;
  });
  const height = await scroller.evaluate(node => node.scrollHeight);
  await scroller.hover({position: {x: 8, y: 269}});
  await page.mouse.wheel(0, -height * 2);
  await page.waitForFunction(() => document.querySelector('[data-testid="assistant-transcript"]')?.dataset.prependRevision === '1');
  const offsets = await scroller.evaluate(node => new Promise(resolve => {
    const values = [], started = performance.now();
    const sample = () => {
      const row = node.querySelector('[data-index="2"]');
      values.push(row === null ? null : row.getBoundingClientRect().top - node.getBoundingClientRect().top);
      if (performance.now() - started >= 500) resolve(values);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
  const settled = offsets.slice(-5);
  assert.ok(settled.every(offset => offset !== null && Math.abs(offset) <= 2), JSON.stringify(offsets));
  await page.getByTestId('assistant-scroll-bottom').waitFor({state: 'visible'});
  await page.getByTestId('assistant-scroll-bottom').click();
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.scrollHeight - node.clientHeight - node.scrollTop <= 4;
  });
});

test('rendered transcript keeps the same visible message anchored across prepend and retention trim', async () => {
  const initial = Array.from({length: 80}, (_, index) => ({
    key: `event-${index}`,
    source: 'persisted',
    role: 'user',
    content: `Message ${index}`,
    reasoning: null,
    blocks: [],
    interrupts: [],
    isStreaming: false
  }));
  const prepended = Array.from({length: 20}, (_, index) => ({
    key: `event-${index - 20}`,
    source: 'persisted',
    role: 'user',
    content: `Message ${index - 20}`,
    reasoning: null,
    blocks: [],
    interrupts: [],
    isStreaming: false
  }));
  const props = {
    threadId: 'history-anchor',
    messages: initial,
    prependRevision: 0,
    trimRevision: 0,
    windowEpoch: 0,
    tailTrimmed: false,
    hasMoreBefore: true,
    loadingOlder: false
  };
  await page.evaluate(props => mountTranscript({...props, loadOlder: async () => {}, onJumpToLatest: async () => {}}), props);
  await page.waitForFunction(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    return parent.querySelector('[data-testid="virtuoso-item-list"]').checkVisibility({visibilityProperty: true}) &&
      parent.scrollTop > 0 && parent.scrollHeight - parent.clientHeight - parent.scrollTop <= 2;
  }).catch(async error => {
    throw new Error(`Initial anchor transcript position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  // Preserve a history-reading anchor. A reader already at the bottom intentionally
  // follows the new tail messages included in the retention update below.
  await page.evaluate(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    parent.scrollTop = Math.floor(parent.scrollTop / 2);
  });
  await page.getByTestId('assistant-scroll-bottom').waitFor();
  const visibleAnchorHandle = await page.waitForFunction(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    if (!parent) return null;
    const parentRect = parent.getBoundingClientRect();
    const anchor = Array.from(document.querySelectorAll('[data-testid="assistant-message-user"]')).find(element => {
      const rect = element.getBoundingClientRect();
      return element.checkVisibility({visibilityProperty: true}) && rect.bottom > parentRect.top && rect.top < parentRect.bottom;
    });
    if (!anchor) return null;
    return {
      content: anchor.textContent,
      top: anchor.getBoundingClientRect().top - parentRect.top,
      index: Number(anchor.closest('[data-index]').dataset.index)
    };
  });
  const visibleAnchor = await visibleAnchorHandle.jsonValue();
  const readAnchorTop = async addedLeadingItems => {
    const handle = await page.waitForFunction(({content, index}) => {
      const parent = document.querySelector('[data-testid="assistant-transcript"]');
      const anchor = Array.from(document.querySelectorAll('[data-testid="assistant-message-user"]'))
        .find(element => element.textContent === content);
      if (!parent || !anchor || !anchor.checkVisibility({visibilityProperty: true})) return null;
      // Virtuoso may still expose the previous rows while it applies a prepend or trim.
      if (Number(anchor.closest('[data-index]').dataset.index) !== index) return null;
      const parentRect = parent.getBoundingClientRect();
      const rect = anchor.getBoundingClientRect();
      if (rect.bottom <= parentRect.top || rect.top >= parentRect.bottom) return null;
      return {top: rect.top - parentRect.top};
    }, {content: visibleAnchor.content, index: visibleAnchor.index + addedLeadingItems}).catch(async error => {
      throw new Error(`Transcript anchor ${JSON.stringify(visibleAnchor)}: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
    });
    return (await handle.jsonValue()).top;
  };
  const beforeTop = visibleAnchor.top;

  await page.evaluate(({props, prepended}) => {
    mountTranscript({
      ...props,
      messages: [...prepended, ...props.messages],
      prependRevision: 1,
      loadOlder: async () => {},
      onJumpToLatest: async () => {}
    });
  }, {props, prepended});
  const afterTop = await readAnchorTop(20);
  assert.ok(Math.abs(afterTop - beforeTop) <= 2, `visible message moved from ${beforeTop}px to ${afterTop}px`);

  const retainedWindow = [
    ...prepended.slice(10),
    ...initial,
    ...Array.from({length: 10}, (_, index) => ({
      key: `event-${80 + index}`,
      source: 'persisted',
      role: 'user',
      content: `Message ${80 + index}`,
      reasoning: null,
      blocks: [],
      interrupts: [],
      isStreaming: false
    }))
  ];
  await page.evaluate(({props, retainedWindow}) => {
    mountTranscript({
      ...props,
      messages: retainedWindow,
      prependRevision: 1,
      trimRevision: 1,
      loadOlder: async () => {},
      onJumpToLatest: async () => {}
    });
  }, {props, retainedWindow});
  const afterTrimTop = await readAnchorTop(10);
  assert.ok(Math.abs(afterTrimTop - afterTop) <= 2, `visible message moved from ${afterTop}px to ${afterTrimTop}px after trim`);
});

test('transcript follows a live review gate after opening a message taller than its viewport', async () => {
  await page.evaluate(() => {
    window.gateMessages = [{
      key: 'long-history', source: 'persisted', role: 'user',
      content: 'Review the formal manuscript and retain the evidence boundaries. '.repeat(80),
      reasoning: null, blocks: [], interrupts: [], isStreaming: false
    }];
    window.renderGateTranscript = messages => mountTranscript({
      threadId: 'long-review-gate', messages, prependRevision: 0, trimRevision: 0,
      windowEpoch: 0, tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
      loadOlder: async () => {}, onJumpToLatest: async () => {},
      onOpenArtifact: () => {}, onReadGateContext: async () => null,
      onApprovalDecision: () => {}
    });
    renderGateTranscript(gateMessages);
  });
  await page.waitForFunction(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    return parent.querySelector('[data-testid="virtuoso-item-list"]').checkVisibility({visibilityProperty: true}) &&
      parent.scrollHeight > parent.clientHeight &&
      parent.scrollHeight - parent.clientHeight - parent.scrollTop <= 2;
  }).catch(async error => {
    const metrics = await page.getByTestId('assistant-transcript').evaluate(parent => ({
      height: parent.clientHeight, scrollHeight: parent.scrollHeight, scrollTop: parent.scrollTop
    }));
    throw new Error(`Initial transcript scroll position: ${JSON.stringify(metrics)}`, {cause: error});
  });
  await page.evaluate(() => {
    window.liveGateMessage = {
      key: 'live-review', source: 'live', role: 'assistant', content: '', reasoning: null,
      blocks: [{id: 'gate-tool', kind: 'tool_call', callId: 'gate-tool',
        name: 'research_approve_gate', input: {}, output: null, error: null, status: 'end'}],
      interrupts: [], isStreaming: true
    };
    renderGateTranscript([...gateMessages, liveGateMessage]);
  });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="assistant-message-assistant"]').length === 1);
  await page.evaluate(() => {
    renderGateTranscript([...gateMessages, {...liveGateMessage, isStreaming: false, interrupts: [{
      kind: 'approval', toolProtocolVersion: 2, operation: 'research.gate.review', interruptId: 'live-gate',
      actionRequests: [{name: 'research.gate.review', description: 'Review decision',
        args: {projectId: 'project-review', stage: 'review', artifactLinks: [],
          reviewError: null, summary: 'Review is ready for a human decision.'}}],
      reviewConfigs: [{actionName: 'research.gate.review', allowedDecisions: ['approve', 'revise', 'reject']}]
    }]}]);
  });
  await page.getByTestId('assistant-gate-stage').waitFor();
  await page.waitForFunction(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]').getBoundingClientRect();
    const gate = document.querySelector('[data-testid="assistant-gate-card"]').getBoundingClientRect();
    return gate.top < parent.bottom && gate.bottom > parent.top;
  });
});

for (const historyEventCount of [0, 5000]) {
test(`transcript follows the next run while a completed long answer transfers through ${historyEventCount} persisted deltas`, async () => {
  await page.evaluate(() => {
    clearHook();
    window.catchup = deferred();
    window.catchupRequested = false;
    window.catchupReleased = false;
    window.longAnswer = Array.from({length: 5000}, (_, index) => `SCALE5000-${String(index + 1).padStart(4, '0')}`).join(' ');
    window.historyRows = Array.from({length: 100}, (_, index) => ({
      id: `history-${index}`, threadId: 'long-turns', runId: `history-${index}`, sequence: index + 1,
      type: 'message', payload: {role: 'user', content: `History ${index}`}, createdAt: '2026-11-23T00:00:00.000Z'
    }));
    window.allStreamEvents = historyRows;
    window.historyPage = (items, hasMoreAfter = false) => ({items, hasMoreBefore: false, hasMoreAfter,
      oldestSequence: items[0]?.sequence ?? null, newestSequence: items.at(-1)?.sequence ?? null});
    window.client = {api: {
      window: {onHidden: () => () => {}},
      chat: {onRunEvent: callback => {window.live = callback; return () => {window.live = null;};},
        getActiveRun: async () => ok(null), runInputs: async ({runId, threadId}) => ok({runId, threadId, items: []})},
      tasks: {getThreadMessages: async request => {
        if (request.cursor === null) return ok(historyPage(historyRows));
        if (request.cursor.direction === 'before') {
          const earlier = allStreamEvents.filter(event => event.sequence < request.cursor.sequence);
          return ok({...historyPage(earlier.slice(-100)), hasMoreBefore: earlier.length > 100});
        }
        if (latest.runState.runId !== 'next-turn') return ok(historyPage([]));
        catchupRequested = true;
        if (!catchupReleased) return catchup.promise;
        const later = allStreamEvents.filter(event => event.sequence > request.cursor.sequence);
        return ok(historyPage(later.slice(0, 100), later.length > 100));
      }}
    }};
    mountSessionTranscript({client, threadId: 'long-turns', projectId: 'p', workspacePath: '/p', onThreadId: () => {}});
    window.startTurn = runId => live({type: 'run_started', runId, threadId: 'long-turns',
      providerId: 'p', modelId: 'm', mode: 'chat', createdAt: '2026-11-23T00:00:01.000Z'});
    window.textDelta = (runId, text) => live({type: 'assistant_block', runId,
      block: {kind: 'text', phase: 'delta', blockId: `${runId}-text`, text}});
  });
  const atBottom = () => page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  }).catch(async error => {throw new Error(`Transcript position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});});
  await atBottom();
  await page.evaluate(() => {startTurn('long-turn'); textDelta('long-turn', longAnswer);});
  await page.getByTestId('assistant-message-assistant').waitFor();
  await atBottom();
  await page.evaluate(() => live({type: 'run_completed', runId: 'long-turn', threadId: 'long-turns',
    providerId: 'p', modelId: 'm', createdAt: '2026-11-23T00:00:01.000Z', assistantMessage: longAnswer,
    durationMs: 1000, summary: null}));
  await page.waitForFunction(() => latest.runState.status === 'completed');
  await atBottom();
  await page.evaluate(() => {startTurn('next-turn'); textDelta('next-turn', 'SUSTAINED-0001');});
  await page.waitForFunction(() => catchupRequested && latest.runState.assistantMessage === 'SUSTAINED-0001');
  // Let Virtuoso measure the new live state before the async persisted page arrives.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(historyEventCount => {
    const deltas = Array.from({length: historyEventCount}, (_, index) => ({
      ...historyRows[0], id: `long-delta-${index}`, runId: 'long-turn', sequence: 101 + index,
      type: 'assistant_block', payload: {kind: 'text', phase: 'delta', blockId: 'long-turn-text',
        text: `SCALE5000-${String(index + 1).padStart(4, '0')} `}, createdAt: '2026-11-23T00:00:01.000Z'
    }));
    const events = [...deltas, {...historyRows[0], id: 'long-answer', runId: 'long-turn', sequence: 101 + historyEventCount,
      payload: {role: 'assistant', content: longAnswer}, createdAt: '2026-11-23T00:00:01.000Z'},
    {...historyRows[0], id: 'next-prompt', runId: 'next-turn', sequence: 102 + historyEventCount,
      payload: {role: 'user', content: 'Continue'}, createdAt: '2026-11-23T00:00:02.000Z'}
    ];
    allStreamEvents = [...historyRows, ...events];
    catchupReleased = true;
    catchup.resolve(ok(historyPage(events.slice(0, 100), events.length > 100)));
  }, historyEventCount);
  await page.waitForFunction(() => latest.history.events.some(event => event.id === 'long-answer'));
  await page.waitForFunction(() => document.querySelector('[data-testid="assistant-transcript"]')?.textContent.includes('SUSTAINED-0001'))
    .catch(async error => {throw new Error(`Next turn is offscreen: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});});
  await atBottom();
});
}

test('transcript follows output after a question card removal remounts an expanded historical tool', async () => {
  await page.evaluate(() => {
    const base = {source: 'persisted', reasoning: null, blocks: [], interrupts: [], isStreaming: false};
    window.questionHistory = [
      {...base, key: 'tool-prompt', role: 'user', content: '验收闸门 1：列一下工作目录。 ROC-P4-MODE:tool ROC-P4-RUN:r1'},
      {...base, key: 'tool-answer', role: 'assistant', content: '工具已返回，先记录看到的内容。\n结论完成。P4-TOOL-DONE',
        blocks: [{id: 'history-tool', kind: 'tool_call', name: 'ls', status: 'end', input: {path: '/workspace'},
          output: Array.from({length: 30}, (_, index) => '/workspace/file-' + index).join('\n'), error: null}]},
      {...base, key: 'approve-prompt', role: 'user', content: '验收闸门 2：删除一个文件。 ROC-P4-MODE:approval ROC-P4-DELETE:/workspace/p4-approval-ok.txt ROC-P4-RUN:r2'},
      {...base, key: 'approve-answer', role: 'assistant', content: '审批流程已结束。P4-APPROVAL-DONE'},
      {...base, key: 'reject-prompt', role: 'user', content: '验收闸门 2：删除另一个文件。 ROC-P4-MODE:approval ROC-P4-DELETE:/workspace/p4-approval-reject.txt ROC-P4-RUN:r3'},
      {...base, key: 'reject-answer', role: 'assistant', content: '审批流程已结束。P4-APPROVAL-DONE'},
      {...base, key: 'question-prompt', role: 'user', content: '验收闸门 3：先问一个问题。 ROC-P4-MODE:question ROC-P4-RUN:r4'}
    ];
    window.questionMessage = {...base, key: 'question-live', source: 'live', role: 'assistant', content: '',
      blocks: [{id: 'ask-tool', kind: 'tool_call', name: 'ask_user', input: {question: '这次运行要按哪个口径继续？'},
        output: null, error: null, status: 'end'}],
      interrupts: [{kind: 'question', interruptId: 'ask-interrupt', question: '这次运行要按哪个口径继续？',
        context: 'P4 提问中断的验收运行。', suggestedResponses: ['按最小范围继续', '先补数据再继续']}]};
    window.renderQuestionTranscript = messages => {
      mountTranscript({threadId: 'question-resume', messages,
        prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
        loadOlder: async () => {}, onJumpToLatest: async () => {}, onOpenArtifact: () => {}, onReadGateContext: async () => null});
      Object.assign(document.getElementById('transcript-fixture').style, {width: '344px', height: '545px'});
    };
    renderQuestionTranscript(questionHistory.slice(0, 2));
  });
  await page.getByTestId('assistant-activity-tool-summary').click();
  await page.waitForTimeout(200);
  // Opening a tall historical payload intentionally changes the reading position.
  // The real P4 flow explicitly returns to latest before the question is resumed.
  await page.getByTestId('assistant-scroll-bottom').click();
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  });
  await page.evaluate(() => renderQuestionTranscript([...questionHistory, questionMessage]));
  const atBottom = () => page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  }, null, {timeout: 2_000}).catch(async error => {
    throw new Error(`Question resume position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  await atBottom();
  await page.evaluate(() => {
    questionMessage = {...questionMessage, interrupts: [], isStreaming: true};
    renderQuestionTranscript([...questionHistory, questionMessage]);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    questionMessage = {...questionMessage, content: '收到回答：按最小范围继续\nP4-QUESTION-ANSWER:按最小范围继续', isStreaming: false};
    renderQuestionTranscript([...questionHistory, questionMessage]);
  });
  await atBottom();
  await page.evaluate(() => {
    renderQuestionTranscript([...questionHistory, questionMessage,
      {...questionHistory[0], key: 'question-reply', content: '按最小范围继续'},
      {...questionHistory[0], key: 'next-prompt', content: '验收闸门 4：慢流。 ROC-P4-MODE:slow ROC-P4-SLOW:400x100 ROC-P4-SLOW-TAG:G4S'},
      {...questionMessage, key: 'next-live', blocks: [], content: 'G4S-0001 ', isStreaming: true}]);
  });
  await atBottom();
  await page.waitForFunction(() => document.querySelector('[title="ls"]') === null);
  await page.getByTestId('assistant-transcript').evaluate(node => {node.scrollTop = 0;});
  await page.waitForFunction(() => document.querySelector('[title="ls"]') !== null);
  assert.equal(await page.locator('[title="ls"]').evaluate(node => node.closest('details').open), true,
    'a historical tool must retain its expanded payload after virtual unmount/remount');
});

const disclosureMessage = (blocks, isStreaming = false, reasoning = null) => ({
  key: 'disclosure-message', source: 'persisted', role: 'assistant', content: '保留活动回执',
  reasoning, blocks, interrupts: [], isStreaming
});
const disclosureTool = (id, status = 'end') => ({
  id, kind: 'tool_call', name: id, status, input: {path: '/workspace'},
  output: status === 'end' ? '已读取文件' : null, error: status === 'error' ? '读取失败' : null
});
const disclosureSubagent = (id, status, blocks = []) => ({
  id, kind: 'subagent',
  identity: {subagentId: id, parentSubagentId: null, name: id, depth: 1, path: [id], execution: 'sync', taskInput: null},
  status, summary: '子代理回执', error: status === 'failed' ? '子代理失败' : null, blocks, children: []
});

async function mountDisclosureTranscript(message) {
  await page.evaluate(message => {
    clearHook();
    window.disclosureProps = {
      threadId: 'disclosure-retention', messages: [message, ...Array.from({length: 80}, (_, index) => ({
        key: `disclosure-history-${index}`, source: 'persisted', role: 'user', content: `历史记录 ${index}`,
        reasoning: null, blocks: [], interrupts: [], isStreaming: false
      }))],
      prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false,
      hasMoreBefore: false, loadingOlder: false, loadOlder: async () => {}, onJumpToLatest: async () => {},
      onOpenArtifact: () => {}, onReadGateContext: async () => null
    };
    window.renderDisclosureTranscript = changes => {
      disclosureProps = {...disclosureProps, ...changes};
      mountTranscript(disclosureProps);
    };
    renderDisclosureTranscript({});
  }, message);
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.querySelector('[data-testid="virtuoso-item-list"]').checkVisibility({visibilityProperty: true}) &&
      node.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  }).catch(async error => {
    throw new Error(`Disclosure initial position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  await returnToDisclosure();
}

async function updateDisclosureMessage(message) {
  await page.evaluate(message => renderDisclosureTranscript({messages: [message, ...disclosureProps.messages.slice(1)]}), message);
}

async function unmountDisclosure() {
  await page.getByTestId('assistant-transcript').press('End');
  await expect(page.getByTestId('assistant-message-assistant')).toHaveCount(0);
  await settledDisclosureScroll();
}

async function returnToDisclosure() {
  await page.waitForFunction(() => document.querySelector('[data-testid="virtuoso-item-list"]')
    ?.checkVisibility({visibilityProperty: true}));
  await settledDisclosureScroll();
  await page.getByTestId('assistant-transcript').press('Home');
  await page.getByTestId('assistant-message-assistant').waitFor({state: 'visible'}).catch(async error => {
    throw new Error(`Disclosure return position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  await settledDisclosureScroll();
}

async function settledDisclosureScroll() {
  return page.getByTestId('assistant-transcript').evaluate(node => new Promise((resolve, reject) => {
    const signature = () => `${node.scrollTop}:${node.scrollHeight}`;
    let previous = signature(), since = performance.now(), frame = 0;
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error('Disclosure transcript measurements did not settle'));
    }, 2_000);
    const settle = () => {
      const current = signature(), now = performance.now();
      if (current !== previous) {previous = current; since = now;}
      if (now - since >= 200) {window.clearTimeout(timeout); resolve(node.scrollTop);}
      else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
  }));
}

for (const kind of ['reasoning', 'bare-reasoning', 'subagent']) {
  const streamedMessage = streaming => kind === 'subagent'
    ? disclosureMessage([disclosureSubagent('streamed-agent', streaming ? 'running' : 'completed')], streaming)
    : kind === 'bare-reasoning' ? disclosureMessage([], streaming, '核对证据\n\n继续读取来源')
    : disclosureMessage([{id: 'streamed-reasoning', kind: 'reasoning', content: '核对证据\n\n继续读取来源', isStreaming: streaming}], streaming);
  const receiptId = `assistant-activity-${kind === 'subagent' ? 'subagent' : 'reasoning'}`;

  test(`virtual ${kind} completes while unmounted and returns already collapsed`, async () => {
    await mountDisclosureTranscript(streamedMessage(true));
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
    await unmountDisclosure();
    await updateDisclosureMessage(streamedMessage(false));
    await page.waitForTimeout(1100);
    await returnToDisclosure();
    assert.equal(await page.getByTestId(receiptId).evaluate(node => node.open), false,
      'an expired completion must not briefly reveal its body on remount');
  });

  test(`virtual ${kind} retains its collapse deadline and later manual expansion`, async () => {
    await mountDisclosureTranscript(streamedMessage(true));
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
    await updateDisclosureMessage(streamedMessage(false));
    await unmountDisclosure();
    await page.waitForTimeout(1100);
    await returnToDisclosure();
    await expect(page.getByTestId(receiptId)).not.toHaveAttribute('open');
    await page.getByTestId(`${receiptId}-summary`).click();
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
    await unmountDisclosure();
    await page.waitForTimeout(1100);
    await returnToDisclosure();
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
  });
}

for (const kind of ['tool', 'hook', 'subagent']) {
  const retryMessage = failed => disclosureMessage([kind === 'tool' ? disclosureTool('retry-tool', failed ? 'error' : 'progress') :
    kind === 'subagent' ? disclosureSubagent('retry-agent', failed ? 'failed' : 'running') :
    {id: 'retry-hook', kind: 'hook_call', event: 'PreToolUse', handlerId: 'policy', status: failed ? 'blocked' : 'running',
      durationMs: null, message: failed ? '目标不在授权范围' : null, additionalContext: null,
      requestContinue: null, commandDisplay: 'check workspace'}]);
  const receiptId = `assistant-activity-${kind}`;
  test(`virtual ${kind} reveals a new retry failure but retains disclosure of the same failure`, async () => {
    await mountDisclosureTranscript(retryMessage(true));
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
    await page.getByTestId(`${receiptId}-summary`).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(receiptId)).not.toHaveAttribute('open');
    await unmountDisclosure();
    await updateDisclosureMessage(retryMessage(false));
    await updateDisclosureMessage(retryMessage(true));
    await returnToDisclosure();
    await expect(page.getByTestId(receiptId)).toHaveAttribute('open', '');
    await page.getByTestId(`${receiptId}-summary`).click();
    await expect(page.getByTestId(receiptId)).not.toHaveAttribute('open');
    await unmountDisclosure();
    await updateDisclosureMessage({...retryMessage(true), content: '同一次失败的补充回执'});
    await returnToDisclosure();
    await expect(page.getByTestId(receiptId)).not.toHaveAttribute('open');
  });
}

for (const input of ['wheel', 'Home']) {
  test(`native ${input} retains history while a failed receipt is remeasured and native or explicit latest resumes following`, async () => {
    await app.evaluate(({BrowserWindow}) => {
      BrowserWindow.getAllWindows()[0].show();
      BrowserWindow.getAllWindows()[0].focus();
    });
    const retryMessage = failed => disclosureMessage([{
      id:'native-retry-hook',kind:'hook_call',event:'PreToolUse',handlerId:'policy',
      status:failed?'blocked':'running',durationMs:null,message:failed?'目标不在授权范围':null,
      additionalContext:null,requestContinue:null,commandDisplay:'check workspace'
    }]);
    await mountDisclosureTranscript(retryMessage(true));
    const scroller = page.getByTestId('assistant-transcript');
    await scroller.evaluate(node => {node.tabIndex = 0; node.focus({preventScroll:true});});
    await scroller.hover({position:{x:20,y:100}});
    const receipt = page.getByTestId('assistant-activity-hook');
    const summary = page.getByTestId('assistant-activity-hook-summary');
    await summary.focus();await page.keyboard.press('Enter');
    await expect(receipt).not.toHaveAttribute('open');
    await unmountDisclosure();
    await updateDisclosureMessage(retryMessage(false));
    await updateDisclosureMessage(retryMessage(true));
    await returnToDisclosure();
    await expect(receipt).toHaveAttribute('open','');
    await summary.click();
    await unmountDisclosure();
    await updateDisclosureMessage({...retryMessage(true),content:'同一次失败的补充回执'});
    await scroller.evaluate(node => node.focus({preventScroll:true}));
    if (input === 'wheel') {
      await scroller.hover({position:{x:20,y:100}});
      await page.mouse.wheel(0,-40_000);
    }
    else await page.keyboard.press('Home');
    const samples = await scroller.evaluate(node => new Promise(resolve => {
      const started = performance.now(), rows = [];
      const sample = () => {
        rows.push({elapsed:performance.now()-started,top:node.scrollTop,height:node.scrollHeight});
        if (performance.now()-started >= 600) resolve(rows);
        else requestAnimationFrame(sample);
      };
      sample();
    }));
    assert.equal(samples.at(-1).top,0,`Native ${input} must retain the history viewport: ${JSON.stringify(samples)}`);
    await expect(page.getByTestId('assistant-message-assistant')).toBeVisible();
    await expect(receipt).not.toHaveAttribute('open');
    // A thumb drag can resume after the short measurement handoff without a new
    // pointerdown. The native scroll event must still re-enable tail following.
    await scroller.evaluate(node => {node.scrollTop = node.scrollHeight;});
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="assistant-transcript"]');
      return node.scrollHeight-node.clientHeight-node.scrollTop <= 2;
    });
    await settledDisclosureScroll();
    await page.evaluate(() => renderDisclosureTranscript({messages:[...disclosureProps.messages,{
      key:'native-bottom-follow-output',source:'live',role:'assistant',content:'回到底部后的实时回执',
      reasoning:null,blocks:[],interrupts:[],isStreaming:true
    }]}));
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="assistant-transcript"]');
      return node.scrollHeight-node.clientHeight-node.scrollTop <= 2 &&
        node.textContent.includes('回到底部后的实时回执');
    });
    await scroller.evaluate(node => node.focus({preventScroll:true}));
    if (input === 'wheel') {
      await scroller.hover({position:{x:20,y:100}});
      await page.mouse.wheel(0,-40_000);
    }
    else await page.keyboard.press('Home');
    await expect(receipt).toBeVisible();
    await settledDisclosureScroll();
    await page.getByTestId('assistant-scroll-bottom').click();
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="assistant-transcript"]');
      return node.scrollHeight-node.clientHeight-node.scrollTop <= 2;
    });
    await settledDisclosureScroll();
    await page.evaluate(() => renderDisclosureTranscript({messages:[...disclosureProps.messages,{
      key:'native-follow-output',source:'live',role:'assistant',content:'新的实时回执',
      reasoning:null,blocks:[],interrupts:[],isStreaming:true
    }]}));
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="assistant-transcript"]');
      return node.scrollHeight-node.clientHeight-node.scrollTop <= 2 &&
        node.textContent.includes('新的实时回执');
    });
  });
}

test('native transcript handoff preserves half-pixel positions through a continuous scroll without feedback loops', async () => {
  await app.evaluate(({BrowserWindow}) => {
    BrowserWindow.getAllWindows()[0].show();
    BrowserWindow.getAllWindows()[0].focus();
  });
  await page.evaluate(() => {
    clearHook();
    mountTranscript({threadId:'fractional-scroll',messages:Array.from({length:80},(_,index)=>({
      key:`fractional-history-${index}`,source:'persisted',role:'user',content:`历史记录 ${index}`,
      reasoning:null,blocks:[],interrupts:[],isStreaming:false
    })),prependRevision:0,trimRevision:0,windowEpoch:0,tailTrimmed:false,hasMoreBefore:false,
    loadingOlder:false,loadOlder:async()=>{},onJumpToLatest:async()=>{},onOpenArtifact:()=>{},onReadGateContext:async()=>null});
  });
  const scroller = page.getByTestId('assistant-transcript');
  await settledDisclosureScroll();
  assert.equal(await page.evaluate(() => devicePixelRatio),2);
  assert.equal(await scroller.evaluate(node => {node.scrollTop=1000.5;return node.scrollTop;}),1000.5);
  await settledDisclosureScroll();
  await scroller.evaluate(node => {
    window.fractionalScrollEvents=[];
    node.addEventListener('scroll',()=>window.fractionalScrollEvents.push(node.scrollTop));
  });
  await scroller.hover({position:{x:10,y:80}});
  await page.mouse.down();
  try {
    const samples = await scroller.evaluate(async node => {
      const rows=[];
      for(let index=0;index<8;index++){
        const requested=1000.5+index*.5;
        node.scrollTop=requested;
        const accepted=node.scrollTop;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        rows.push({requested,accepted,observed:node.scrollTop});
      }
      return rows;
    });
    assert.deepEqual(samples.map(({requested})=>requested),samples.map(({accepted})=>accepted));
    assert.deepEqual(samples.map(({requested})=>requested),samples.map(({observed})=>observed),JSON.stringify(samples));
    assert.equal(await settledDisclosureScroll(),1004);
    assert.ok(await page.evaluate(()=>fractionalScrollEvents.length)<=10,
      `Native positions must not generate a scroll feedback loop: ${JSON.stringify(await page.evaluate(()=>fractionalScrollEvents))}`);
  } finally {await page.mouse.up();}
});

test('virtual reasoning preserves a manual reopen that cancels its pending completion collapse', async () => {
  const reasoning = streaming => disclosureMessage([
    {id: 'manual-reasoning', kind: 'reasoning', content: '核对证据', isStreaming: streaming}
  ], streaming);
  await mountDisclosureTranscript(reasoning(true));
  const receipt = page.getByTestId('assistant-activity-reasoning');
  await expect(receipt).toHaveAttribute('open', '');
  await updateDisclosureMessage(reasoning(false));
  await page.getByTestId('assistant-activity-reasoning-summary').focus();
  await page.keyboard.press('Enter');
  await expect(receipt).not.toHaveAttribute('open');
  await page.keyboard.press('Enter');
  await expect(receipt).toHaveAttribute('open', '');
  await unmountDisclosure();
  await page.waitForTimeout(1100);
  await returnToDisclosure();
  await expect(receipt).toHaveAttribute('open', '');
});

test('virtual streamed tools retain individual rows and expanded payloads after completion', async () => {
  const blocks = ['first', 'second', 'third'].map(id => disclosureTool(id));
  await mountDisclosureTranscript(disclosureMessage(blocks, true));
  await page.getByTestId('assistant-activity-tool-summary').first().click();
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
  await unmountDisclosure();
  await updateDisclosureMessage(disclosureMessage(blocks));
  await returnToDisclosure();
  await expect(page.getByTestId('assistant-completed-tools')).toHaveCount(0);
  await expect(page.getByTestId('assistant-activity-tool')).toHaveCount(3);
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
});

test('virtual completed tool groups and similarly named blocks retain independent disclosures', async () => {
  await mountDisclosureTranscript(disclosureMessage([
    ...['first', 'second', 'third'].map(id => disclosureTool(id)), disclosureTool('completed:first', 'progress')
  ]));
  const groupSummary = page.getByTestId('assistant-completed-tools-summary');
  await groupSummary.focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('assistant-activity-tool')).toHaveCount(4);
  await page.getByTestId('assistant-activity-tool-summary').first().click();
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
  await groupSummary.focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('assistant-completed-tools')).not.toHaveAttribute('open');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('assistant-completed-tools')).toHaveAttribute('open', '');
  await unmountDisclosure();
  await returnToDisclosure();
  await expect(page.getByTestId('assistant-completed-tools')).toHaveAttribute('open', '');
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
  await expect(page.getByTestId('assistant-activity-tool').last()).not.toHaveAttribute('open');
});

test('virtual nested tools with the same ID retain independent parent paths', async () => {
  const blocks = ['parent-a', 'parent-b'].map(id => disclosureSubagent(id, 'completed', [disclosureTool('shared-tool')]));
  await mountDisclosureTranscript(disclosureMessage(blocks));
  const parents = page.getByTestId('assistant-activity-subagent');
  for (const parent of await parents.all()) await parent.locator(':scope > summary').click();
  await page.getByTestId('assistant-activity-tool-summary').first().click();
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
  await unmountDisclosure();
  await returnToDisclosure();
  await expect(parents).toHaveCount(2);
  await expect(page.getByTestId('assistant-activity-tool').first()).toHaveAttribute('open', '');
  await expect(page.getByTestId('assistant-activity-tool').last()).not.toHaveAttribute('open');
});

test('virtual disclosure resets after block eviction, message eviction, epoch and thread changes', async () => {
  const message = disclosureMessage([disclosureTool('evicted-tool')]);
  await mountDisclosureTranscript(message);
  const receipt = page.getByTestId('assistant-activity-tool');
  const openAndUnmount = async () => {
    await page.getByTestId('assistant-activity-tool-summary').click();
    await expect(receipt).toHaveAttribute('open', '');
    await unmountDisclosure();
  };
  await openAndUnmount();
  await updateDisclosureMessage(disclosureMessage([]));
  await updateDisclosureMessage(message);
  await returnToDisclosure();
  await expect(receipt).not.toHaveAttribute('open');
  await openAndUnmount();
  await page.evaluate(() => {
    window.evictedMessage = disclosureProps.messages[0];
    renderDisclosureTranscript({messages: disclosureProps.messages.slice(1), trimRevision: 1});
    renderDisclosureTranscript({messages: [evictedMessage, ...disclosureProps.messages], prependRevision: 1});
  });
  await returnToDisclosure();
  await expect(receipt).not.toHaveAttribute('open');
  await openAndUnmount();
  await page.evaluate(() => renderDisclosureTranscript({windowEpoch: 1}));
  await returnToDisclosure();
  await expect(receipt).not.toHaveAttribute('open');
  await openAndUnmount();
  await page.evaluate(() => renderDisclosureTranscript({threadId: 'disclosure-next-thread'}));
  await returnToDisclosure();
  await expect(receipt).not.toHaveAttribute('open');
});

test('transcript preserves an intentional scroll away from the bottom when new output arrives', async () => {
  await page.evaluate(() => {
    window.readingMessages = Array.from({length: 80}, (_, index) => ({
      key: `reading-${index}`, source: 'persisted', role: 'user', content: `Reading message ${index}`,
      reasoning: null, blocks: [], interrupts: [], isStreaming: false
    }));
    window.renderReadingTranscript = messages => mountTranscript({
      threadId: 'reading-history', messages, prependRevision: 0, trimRevision: 0,
      windowEpoch: 0, tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
      loadOlder: async () => {}, onJumpToLatest: async () => {},
      onOpenArtifact: () => {}, onReadGateContext: async () => null
    });
    renderReadingTranscript(readingMessages);
  });
  await page.waitForFunction(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    return parent.querySelector('[data-testid="virtuoso-item-list"]').checkVisibility({visibilityProperty: true}) &&
      parent.scrollTop > 0 && parent.scrollHeight - parent.clientHeight - parent.scrollTop <= 2;
  }).catch(async error => {
    throw new Error(`Initial reading transcript position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  await page.evaluate(() => {
    const parent = document.querySelector('[data-testid="assistant-transcript"]');
    parent.scrollTop = Math.floor(parent.scrollTop / 2);
    parent.dispatchEvent(new Event('scroll'));
  });
  await page.getByTestId('assistant-scroll-bottom').waitFor();
  const beforeTop = await page.evaluate(() => document.querySelector('[data-testid="assistant-transcript"]').scrollTop);
  await page.evaluate(() => renderReadingTranscript([...readingMessages, {
    ...readingMessages[0], key: 'new-output', role: 'assistant', source: 'live', content: 'New output'
  }]));
  await page.waitForTimeout(200);
  const afterTop = await page.evaluate(() => document.querySelector('[data-testid="assistant-transcript"]').scrollTop);
  assert.ok(Math.abs(afterTop - beforeTop) <= 2, `reading position moved from ${beforeTop}px to ${afterTop}px`);
});

test('accepted submission returns to latest and subsequent streaming respects native history scrolling', async () => {
  await page.evaluate(() => {
    clearHook();
    const base = {source: 'persisted', role: 'user', reasoning: null, blocks: [], interrupts: [], isStreaming: false};
    window.acceptedMessages = Array.from({length: 80}, (_, index) => ({
      ...base, key: `accepted-history-${index}`, content: `历史记录 ${index}，保留原始阅读位置。`
    }));
    window.acceptedRequest = 0;
    window.renderAcceptedTranscript = () => {
      mountTranscript({
        threadId: 'accepted-submission', messages: acceptedMessages, jumpToLatestRequest: acceptedRequest,
        prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false,
        hasMoreBefore: false, loadingOlder: false, loadOlder: async () => {}, onJumpToLatest: async () => {},
        onOpenArtifact: () => {}, onReadGateContext: async () => null
      });
      Object.assign(document.getElementById('transcript-fixture').style, {width: '344px', height: '536px'});
    };
    renderAcceptedTranscript();
  });
  const scroller = page.getByTestId('assistant-transcript');
  const jump = page.getByTestId('assistant-scroll-bottom');
  const atBottom = () => page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node.querySelector('[data-testid="virtuoso-item-list"]').checkVisibility({visibilityProperty: true}) &&
      node.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  }, null, {timeout: 2_000}).catch(async error => {
    throw new Error(`Accepted submission position: ${JSON.stringify(await transcriptMetrics())}`, {cause: error});
  });
  const settledTop = () => scroller.evaluate(node => new Promise((resolve, reject) => {
    let previous = node.scrollTop, since = performance.now(), frame = 0;
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error('Transcript native scroll did not settle'));
    }, 2_000);
    const settle = () => {
      const current = node.scrollTop, now = performance.now();
      if (current !== previous) {previous = current; since = now;}
      if (now - since >= 200) {window.clearTimeout(timeout); resolve(current);}
      else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
  }));
  const readHistory = async () => {
    await scroller.hover({position: {x: 24, y: 100}});
    await page.mouse.wheel(0, -480);
    await jump.waitFor({state: 'visible'});
    await page.waitForFunction(() => {
      const node = document.querySelector('[data-testid="assistant-transcript"]');
      return node.scrollHeight - node.clientHeight - node.scrollTop >= 200;
    });
    return settledTop();
  };
  await atBottom();
  await settledTop();
  const originalTop = await readHistory();
  await page.evaluate(() => {
    acceptedMessages = [...acceptedMessages, {
      ...acceptedMessages[0], key: 'background-output', source: 'live', role: 'assistant',
      content: '后台输出不能移走历史阅读位置。', isStreaming: true
    }];
    renderAcceptedTranscript();
  });
  await page.waitForTimeout(200);
  const beforeAcceptanceTop = await scroller.evaluate(node => node.scrollTop);
  assert.ok(Math.abs(beforeAcceptanceTop - originalTop) <= 2,
    `streamed data alone must preserve the native history position: ${originalTop}px to ${beforeAcceptanceTop}px`);
  await page.evaluate(() => new Promise(resolve => {
    acceptedRequest += 1;
    renderAcceptedTranscript();
    // Acceptance and the first new output can arrive in separate renderer commits.
    requestAnimationFrame(() => {
      acceptedMessages = [...acceptedMessages,
        {...acceptedMessages[0], key: 'accepted-prompt', source: 'live', content: '成功发送后查看当前输出。'},
        {...acceptedMessages[0], key: 'accepted-output', source: 'live', role: 'assistant',
          content: 'CURRENT-OUTPUT '.repeat(120), isStreaming: true}];
      renderAcceptedTranscript();
      resolve();
    });
  }));
  await atBottom();
  await expect(scroller).toContainText('CURRENT-OUTPUT');
  const readingTop = await readHistory();
  await page.evaluate(() => {
    acceptedMessages = acceptedMessages.map(message => message.key === 'accepted-output'
      ? {...message, content: message.content + 'LATER-OUTPUT '.repeat(120)} : message);
    renderAcceptedTranscript();
  });
  await page.waitForTimeout(200);
  assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - readingTop) <= 2,
    'later streaming must respect wheel input after the accepted submission');
  await expect(jump).toBeVisible();
  await jump.focus();
  await page.keyboard.press('Enter');
  await atBottom();
  await expect(scroller).toContainText('LATER-OUTPUT');
  const latestTop = await settledTop();
  await page.evaluate(() => {
    // Deliver acceptance before the native wheel packet reaches React capture,
    // so user input can take over while the requested end alignment is pending.
    document.addEventListener('wheel', () => {
      acceptedRequest += 1;
      renderAcceptedTranscript();
    }, {capture: true, once: true});
  });
  const interruptedTop = await readHistory();
  assert.ok(latestTop - interruptedTop >= 200,
    'native wheel must cancel the pending submission jump and reach history');
  await page.evaluate(() => {
    acceptedMessages = acceptedMessages.map(message => message.key === 'accepted-output'
      ? {...message, content: message.content + 'AFTER-TAKEOVER '.repeat(120)} : message);
    renderAcceptedTranscript();
  });
  await page.waitForTimeout(200);
  assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - interruptedTop) <= 2,
    'streaming after native takeover must preserve the reading position');
});

test('switching conversations ignores replay already in flight', async () => {
  await chatFixture();
  await page.evaluate(() => activeA.resolve(ok({runId: 'ra'})));
  await page.waitForFunction(() => replayCalls.length === 1);
  await page.evaluate(() => {
    mount('chat', {...props, threadId: 'b'});
    replayA.resolve(ok({kind:'events', runId:'ra', events: [{runId:'ra', sequence:1, createdAt:'now', event:{type:'run_started', runId:'ra', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'}}]}));
  });
  await page.waitForFunction(() => latest.history.threadId === 'b');
  assert.equal(await page.evaluate(() => latest.runState.status), 'idle');
});


test('index save obeys strict preload request and advances its revision for the next save', async () => {
  await settingsFixture('p1');
  await page.evaluate(() => latest.update(d => {d.index.paused = true;}));
  await page.waitForFunction(() => latest.diff.count > 0);
  assert.equal(await page.evaluate(() => latest.save.run()), true);
  await page.waitForFunction(() => latest.diff.count === 0);
  assert.equal(await page.evaluate(() => latest.base.index.revision), 2);
  await page.evaluate(() => latest.update(d => {d.index.paused = false;}));
  await page.waitForFunction(() => latest.diff.count > 0);
  assert.equal(await page.evaluate(() => latest.save.run()), true);
  await page.waitForFunction(() => latest.diff.count === 0);
  assert.equal(await page.evaluate(() => latest.base.index.revision), 3);
  assert.deepEqual(await page.evaluate(() => writes), ['index', 'index']);
});

test('project switch stops remaining writes and waits for the new index before building a draft', async () => {
  await settingsFixture('p1');
  await page.evaluate(() => {
    window.write = deferred(); window.nextIndex = deferred();
    client.api.settings.save = async request => {writes.push('core'); await write.promise; Object.assign(snapshot, request); return ok(structuredClone(snapshot));};
    client.api.research.getIndexStatus = async () => nextIndex.promise;
    latest.update(d => {d.settings.startup.openAtLogin = true; d.hooks.hooks = {PreToolUse: []};});
  });
  await page.waitForFunction(() => latest.diff.count > 0);
  await page.evaluate(() => {window.saving = latest.save.run();});
  await page.waitForFunction(() => latest.save.pending);
  await page.evaluate(() => mount('settings', {client, projectId: 'p2'}));
  await page.waitForFunction(() => latest.draft === null);
  await page.evaluate(async () => {write.resolve(); await saving;});
  assert.deepEqual(await page.evaluate(() => writes), ['core']);
  await page.evaluate(() => nextIndex.resolve(ok({settings: {...index, projectId: 'p2', revision: 7}})));
  await page.waitForFunction(() => latest.draft?.index?.projectId === 'p2');
  assert.equal(await page.evaluate(() => latest.base.index.revision), 7);
  assert.equal(await page.evaluate(() => latest.save.outcome), null);
});

test('replay drains buffered live events before applying its deduplicated tail', async () => {
  await chatFixture();
  await page.evaluate(() => {
    window.started = {runId:'ra', sequence:1, createdAt:'now', event:{type:'run_started', runId:'ra', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'}};
    window.first = {runId:'ra', sequence:2, createdAt:'now', event:{type:'assistant_block', runId:'ra', block:{kind:'text', blockId:'t', phase:'delta', text:'a'}}};
    live(started); live(first);
    activeA.resolve(ok({runId:'ra'}));
    replayA.resolve(ok({kind:'events', runId:'ra', events:[started, first, {runId:'ra', sequence:3, createdAt:'now', event:{type:'assistant_block', runId:'ra', block:{kind:'text', blockId:'t', phase:'delta', text:'b'}}}]}));
  });
  await page.waitForFunction(() => latest.runState.assistantMessage === 'ab');
});

test('replay snapshot rebases a complete live projection when its sequence is newer', async () => {
  await chatFixture();
  await page.evaluate(() => {
    const started = {runId:'ra', sequence:1, createdAt:'now', event:{type:'run_started', runId:'ra', threadId:'a', providerId:'p', modelId:'m', mode:'chat', createdAt:'now'}};
    const first = {runId:'ra', sequence:2, createdAt:'now', event:{type:'assistant_block', runId:'ra', block:{kind:'text', blockId:'t', phase:'delta', text:'live'}}};
    activeA.resolve(ok({runId:'ra'}));
    live(started);
    live(first);
  });
  await page.waitForFunction(() => replayCalls.length === 1 && latest.runState.assistantMessage === 'live');
  await page.evaluate(() => {
    const state = { ...latest.runState, historyComplete: true, assistantMessage: 'snapshot-through-four' };
    replayA.resolve(ok({
      kind:'replay_gap',
      runId:'ra',
      requestedAfterSequence:0,
      firstAvailableSequence:5,
      snapshot:{version:1, runId:'ra', throughSequence:4, historyComplete:true, state},
      events:[{runId:'ra', sequence:5, createdAt:'now', event:{type:'assistant_block', runId:'ra', block:{kind:'text', blockId:'t', phase:'delta', text:'-five'}}}]
    }));
  });
  await page.waitForFunction(() => latest.runState.assistantMessage === 'snapshot-through-four-five');
});

test('checkpoint continuation cannot replay into a different conversation', async () => {
  await chatFixture();
  await page.evaluate(() => {
    activeA.resolve(ok(null));
    window.checkpoint = deferred();
    client.api.chat.resumeRun = async () => checkpoint.promise;
    window.resuming = latest.resumeCheckpoint('ra');
    mount('chat', {...props, threadId:'b'});
  });
  await page.waitForFunction(() => latest.history.threadId === 'b');
  assert.equal(await page.evaluate(async () => {checkpoint.resolve(ok({})); return await resuming;}), false);
  assert.equal(await page.evaluate(() => replayCalls.length), 0);
});

test('switching workspaces cancels an in-flight push and ignores its stale result', async () => {
  await page.evaluate(() => {
    window.currentWorkspace = '/old';
    window.pendingPush = deferred();
    window.cancelledPushIds = [];
    window.client = {api: {
      workspace: {onChanged: () => () => {}},
      git: {
        status: async () => ok({workspacePath: currentWorkspace, isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0}),
        diffStat: async () => ok({workspacePath: currentWorkspace, stat: ''}),
        listBranches: async () => ok({workspacePath: currentWorkspace, currentBranch: 'main', branches: [{name: 'main', current: true}]}),
        push: async request => { window.pushRequest = request; return pendingPush.promise; },
        cancel: async request => { cancelledPushIds.push(request.operationId); return ok(true); }
      }
    }};
    mount('git', {client, workspacePath: currentWorkspace}, true);
  });
  await page.waitForFunction(() => latest.phase === 'ready');

  await page.evaluate(() => { window.pushPromise = latest.push(); });
  await page.waitForFunction(() => latest.pending === 'push' && window.pushRequest !== undefined);
  const operationId = await page.evaluate(() => pushRequest.operationId);
  await page.evaluate(() => {
    window.currentWorkspace = '/new';
    mount('git', {client, workspacePath: currentWorkspace});
  });
  await page.waitForFunction((id) => cancelledPushIds.includes(id), operationId);
  await page.waitForFunction(() => latest.phase === 'ready' && latest.snapshot?.workspacePath === '/new');

  await page.evaluate(async () => {
    pendingPush.resolve(ok({
      workspacePath: '/old', remoteName: 'origin', branch: 'main', output: 'pushed',
      status: {workspacePath: '/old', isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0}
    }));
    await pushPromise;
  });
  assert.deepEqual(await page.evaluate(() => ({workspacePath: latest.snapshot.workspacePath, lastPush: latest.lastPush, pending: latest.pending})), {
    workspacePath: '/new', lastPush: null, pending: null
  });
});

test('file actions from an old workspace ignore late success and skip stale error recovery', async () => {
  await page.evaluate(() => {
    window.currentWorkspace = '/old';
    window.firstStage = deferred();
    window.secondStage = deferred();
    window.pendingStageResults = [firstStage, secondStage];
    window.stageCallCount = 0;
    window.statusCallCount = 0;
    window.client = {api: {
      workspace: {onChanged: () => () => {}},
      git: {
        status: async () => {
          statusCallCount += 1;
          return ok({workspacePath: currentWorkspace, isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0});
        },
        diffStat: async () => ok({workspacePath: currentWorkspace, stat: ''}),
        listBranches: async () => ok({workspacePath: currentWorkspace, currentBranch: 'main', branches: [{name: 'main', current: true}]}),
        stageFile: async () => { stageCallCount += 1; return pendingStageResults.shift().promise; },
        cancel: async () => ok(true)
      }
    }};
    mount('git', {client, workspacePath: currentWorkspace}, true);
  });
  await page.waitForFunction(() => latest.phase === 'ready');

  await page.evaluate(() => { window.oldFailure = latest.stage(['file.txt']); });
  await page.waitForFunction(() => stageCallCount === 1);
  await page.evaluate(() => {
    window.currentWorkspace = '/new';
    mount('git', {client, workspacePath: currentWorkspace});
  });
  await page.waitForFunction(() => latest.phase === 'ready' && latest.snapshot?.workspacePath === '/new');
  const statusCallsAfterSwitch = await page.evaluate(() => statusCallCount);
  await page.evaluate(async () => {
    firstStage.resolve(fail('old workspace stage failed'));
    await oldFailure;
  });
  assert.deepEqual(await page.evaluate(() => ({workspacePath: latest.snapshot.workspacePath, actionError: latest.actionError, pending: latest.pending})), {
    workspacePath: '/new', actionError: null, pending: null
  });
  assert.equal(await page.evaluate(() => statusCallCount), statusCallsAfterSwitch);

  await page.evaluate(() => { window.oldSuccess = latest.stage(['file.txt']); });
  await page.waitForFunction(() => stageCallCount === 2);
  await page.evaluate(() => {
    window.currentWorkspace = '/third';
    mount('git', {client, workspacePath: currentWorkspace});
  });
  await page.waitForFunction(() => latest.phase === 'ready' && latest.snapshot?.workspacePath === '/third');
  await page.evaluate(async () => {
    secondStage.resolve(ok({
      workspacePath: '/new', isRepository: true, branch: 'main', porcelain: [],
      changes: [{porcelain: 'A  stale.txt', index: 'A', worktree: ' ', relativePath: 'stale.txt'}], changedFiles: 1
    }));
    await oldSuccess;
  });
  assert.deepEqual(await page.evaluate(() => ({workspacePath: latest.snapshot.workspacePath, actionError: latest.actionError, pending: latest.pending})), {
    workspacePath: '/third', actionError: null, pending: null
  });
});

for (const action of ['stage', 'unstage', 'discard', 'commit', 'createBranch', 'checkoutBranch', 'push', 'refresh']) {
  test(`Git ${action} rejects a second operation in the same event`, async () => {
    await page.evaluate(action => {
      window.heldGit = deferred();
      window.gitCalls = [];
      window.gitSnapshot = {workspacePath: '/git', isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0};
      window.client = {api: {
        workspace: {onChanged: () => () => {}},
        git: {
          status: async () => ok(gitSnapshot),
          diffStat: async () => ok({workspacePath: '/git', stat: ''}),
          listBranches: async () => ok({workspacePath: '/git', currentBranch: 'main', branches: []}),
          stageFile: async request => {gitCalls.push(request); return ok(gitSnapshot);},
          cancel: async () => ok(true)
        }
      }};
      const method = {stage: 'stageFile', unstage: 'unstageFile', discard: 'discardFile',
        commit: 'commit', createBranch: 'createBranch', checkoutBranch: 'checkoutBranch', push: 'push', refresh: 'status'}[action];
      window.installOperation = () => {
        client.api.git[method] = request => {gitCalls.push(request); return heldGit.promise;};
      };
      mount('git', {client, workspacePath: '/git'}, true);
    }, action);
    await page.waitForFunction(() => latest.phase === 'ready');
    await page.evaluate(action => {
      installOperation();
      const args = action === 'stage' ? [['file.txt']] : action === 'refresh' || action === 'push' ? [] : ['file.txt', false];
      window.firstGit = latest[action](...args);
      window.secondGit = latest[action](...args);
      window.overlappingGit = latest.stage(['another.txt']);
    }, action);
    const count = await page.evaluate(() => gitCalls.length);
    await page.evaluate(async action => {
      const data = action === 'push' ? {workspacePath: '/git', remoteName: 'origin', branch: 'main', output: '', status: gitSnapshot}
        : action === 'commit' ? {workspacePath: '/git', commitMessage: 'file.txt', status: gitSnapshot}
        : action.endsWith('Branch') ? {branchInfo: {workspacePath: '/git', currentBranch: 'main', branches: []}, status: gitSnapshot}
        : gitSnapshot;
      heldGit.resolve(ok(data));
      await Promise.all([firstGit, secondGit, overlappingGit]);
    }, action);
    assert.equal(count, 1, `${action} must hold a synchronous workspace operation lock`);
    await page.waitForFunction(() => latest.pending === null);
  });

  if (action !== 'refresh') {
    test(`Git ${action} reports transport errors, releases pending and permits retry`, async () => {
      await page.evaluate(action => {
        window.gitSnapshot = {workspacePath: '/git', isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0};
        const method = {stage: 'stageFile', unstage: 'unstageFile', discard: 'discardFile',
          commit: 'commit', createBranch: 'createBranch', checkoutBranch: 'checkoutBranch', push: 'push'}[action];
        window.client = {api: {workspace: {onChanged: () => () => {}}, git: {
          status: async () => ok(gitSnapshot), diffStat: async () => ok({workspacePath: '/git', stat: ''}),
          listBranches: async () => ok({workspacePath: '/git', currentBranch: 'main', branches: []}),
          cancel: async () => ok(true),
          [method]: () => {throw new Error('Git bridge unavailable');}
        }}};
        mount('git', {client, workspacePath: '/git'}, true);
      }, action);
      await page.waitForFunction(() => latest.phase === 'ready');
      const escaped = await page.evaluate(async action => {
        const args = action === 'stage' ? [['file.txt']] : action === 'push' ? [] : ['file.txt', false];
        try {await latest[action](...args); return null;} catch (error) {return error.message;}
      }, action);
      assert.equal(escaped, null, 'the UI action boundary must handle bridge rejection');
      await page.waitForFunction(() => latest.pending === null);
      assert.match(await page.evaluate(() => latest.actionError), /Git bridge unavailable/u);
      await page.evaluate(async () => {await latest.refresh();});
      await page.waitForFunction(() => latest.phase === 'ready' && latest.pending === null);
    });
  }
}

test('Git cancels once and holds pending until both push and cancellation settle', async () => {
  await page.evaluate(() => {
    window.heldPush = deferred(); window.heldCancel = deferred(); window.cancelCalls = [];
    window.gitSnapshot = {workspacePath: '/git', isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0};
    window.client = {api: {workspace: {onChanged: () => () => {}}, git: {
      status: async () => ok(gitSnapshot), diffStat: async () => ok({workspacePath: '/git', stat: ''}),
      listBranches: async () => ok({workspacePath: '/git', currentBranch: 'main', branches: []}),
      push: () => heldPush.promise,
      cancel: request => {cancelCalls.push(request); return heldCancel.promise;}
    }}};
    mount('git', {client, workspacePath: '/git'}, true);
  });
  await page.waitForFunction(() => latest.phase === 'ready');
  await page.evaluate(() => {
    window.pushPromise = latest.push();
    window.cancelPromise = latest.cancelPush();
    window.secondCancel = latest.cancelPush();
  });
  const cancelCount = await page.evaluate(() => cancelCalls.length);
  await page.evaluate(async () => {heldPush.resolve(fail('Push cancelled')); await pushPromise;});
  const pending = await page.evaluate(() => latest.pending);
  await page.evaluate(async () => {heldCancel.resolve(ok(true)); await Promise.all([cancelPromise, secondCancel]);});
  await page.waitForFunction(() => latest.pending === null);
  assert.deepEqual({cancelCount, pending}, {cancelCount: 1, pending: 'push'},
    'cancellation is singular and remains an operation until it settles');
});

test('Git does not let an old watcher snapshot overwrite a completed mutation', async () => {
  await page.evaluate(() => {
    window.heldWatch = deferred();
    window.gitSnapshot = {workspacePath: '/git', isRepository: true, branch: 'main', porcelain: [],
      changes: [{porcelain: ' M file.txt', index: ' ', worktree: 'M', relativePath: 'file.txt'}], changedFiles: 1};
    window.client = {api: {workspace: {onChanged: callback => {window.gitWatcher = callback; return () => {};}},
      git: {
        status: async () => ok(gitSnapshot), diffStat: async () => ok({workspacePath: '/git', stat: ''}),
        listBranches: async () => ok({workspacePath: '/git', currentBranch: 'main', branches: []}),
        stageFile: async () => ok({...gitSnapshot, changes: [{porcelain: 'M  file.txt', index: 'M', worktree: ' ', relativePath: 'file.txt'}]})
      }}};
    mount('git', {client, workspacePath: '/git'}, true);
  });
  await page.waitForFunction(() => latest.phase === 'ready');
  await page.evaluate(() => {
    client.api.git.status = () => heldWatch.promise;
    gitWatcher({workspacePath: '/git'});
  });
  await page.evaluate(async () => {await latest.stage(['file.txt']);});
  await page.waitForFunction(() => latest.snapshot?.changes[0]?.index === 'M');
  await page.evaluate(async () => {heldWatch.resolve(ok(gitSnapshot)); await heldWatch.promise;});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => latest.snapshot.changes[0].index), 'M');
});

test('Git skips late mutation follow-up reads after its renderer consumer unmounts', async () => {
  await page.evaluate(() => {
    window.heldStage = deferred(); window.statCalls = 0;
    window.gitSnapshot = {workspacePath: '/git', isRepository: true, branch: 'main', porcelain: [], changes: [], changedFiles: 0};
    window.client = {api: {workspace: {onChanged: () => () => {}}, git: {
      status: async () => ok(gitSnapshot),
      diffStat: async () => {statCalls++; return ok({workspacePath: '/git', stat: ''});},
      listBranches: async () => ok({workspacePath: '/git', currentBranch: 'main', branches: []}),
      stageFile: () => heldStage.promise
    }}};
    mount('git', {client, workspacePath: '/git'}, true);
  });
  await page.waitForFunction(() => latest.phase === 'ready');
  await page.evaluate(() => {window.stagePromise = latest.stage(['file.txt']); clearHook();});
  const before = await page.evaluate(() => statCalls);
  await page.evaluate(async () => {heldStage.resolve(ok(gitSnapshot)); await stagePromise;});
  assert.equal(await page.evaluate(() => statCalls), before);
});

test('conversation renders its answer without historical or live task acceptance cards', async () => {
  for (const source of ['persisted', 'live']) {
    await page.evaluate(source => {
      const report = {status: 'passed', criteria: [], summary: '任务验收'};
      const events = [{id: 'acceptance', threadId: 'no-acceptance', runId: 'past', sequence: 1,
        type: 'task_acceptance', payload: report, createdAt: '2026-11-09T00:00:00.000Z'}];
      if (source === 'persisted') events.push({id: 'answer', threadId: 'no-acceptance', runId: 'past', sequence: 2,
        type: 'message', payload: {role: 'assistant', content: 'Answer remains visible'}, createdAt: '2026-11-09T00:00:01.000Z'});
      const liveRun = source === 'live' ? {...createEmptyChatRunState(), threadId: 'no-acceptance', runId: 'live',
        status: 'completed', assistantMessage: 'Answer remains visible',
        activityBlocks: [{id: 'acceptance', kind: 'task_acceptance', report}]} : null;
      mountTranscript({threadId: 'no-acceptance', messages: projectChatTranscript({events, liveRun, pendingUserInput: null, threadId: 'no-acceptance'}),
        prependRevision: 0, trimRevision: 0, windowEpoch: 0, tailTrimmed: false, hasMoreBefore: false, loadingOlder: false,
        loadOlder: async () => {}, onJumpToLatest: async () => {}});
    }, source);
    await page.getByText('Answer remains visible', {exact: true}).waitFor();
    assert.equal(await page.getByText('任务验收').count(), 0);
    assert.equal(await page.locator('[data-testid="assistant-message-assistant"]').count(), 1);
  }
});
