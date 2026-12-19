import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
const documentCaptureDirectory = process.env.ROC_ASSISTANT_PANEL_DOCUMENT_CAPTURE_DIR;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-assistant-panel-guards-'));
  await buildViteRenderer({directory, style: 'html,body,#root{height:100%;margin:0}', script: `
    import React, {useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion, domMax, MotionConfig} from 'motion/react';
    import {AssistantPanel} from './src/renderer/assistant/AssistantPanel';
    import {clearAssistantComposerDraft} from './src/renderer/assistant/composer-draft';
    import {chatRunEventSchema} from './src/shared/schemas/chat';
    import {persistedTaskEventSchema} from './src/shared/schemas/task-event';
    import {FileText} from 'reicon-react/icons/FileText';
    const ok = data => ({ok: true, data});
    window.emitRunEvent = event => liveRun(chatRunEventSchema.parse(event));
    const client = {api: {
      window: {onHidden: () => () => {}},
      settings: {get: async () => ok(window.settingsSnapshot)},
      mcp: {getConfig: async () => ok({schemaVersion: 1, approvalMode: 'default', servers: []})},
      research: {onTaskUpdated: () => () => {}, getTaskForChat: async () => ok(null)},
      agent: {getRunDiagnostics: async () => ({ok: false, error: {message: 'No diagnostics in this fixture'}})},
      chat: {
        onRunEvent: callback => {window.liveRun = callback; return () => {};},
        getActiveRun: async () => ok(window.activeRun),
        replayRunEvents: async ({runId}) => ok({kind: 'events', runId, events: window.replayEvents}),
        runInputs: async ({runId, threadId}) => ok({runId, threadId, items: window.inputItems.filter(item => item.runId === runId)}),
        onRunInputsChanged: listener => {window.notifyInputs=listener;return () => {};},
        changeRunInput: async request => {
          window.changes.push(request);
          const item = window.inputItems.find(value=>value.submissionId===request.submissionId);
          const applied = item.status==='queued' && item.revision===request.expectedRevision;
          if (applied) {
            item.revision++;item.content=request.content ?? '已撤回补充指令';
            if (request.content===null) item.status='withdrawn';
          }
          if(window.loseChange){window.loseChange=false;throw new Error('offline');}
          return ok({runId:request.runId,threadId:request.threadId,item,applied});
        },
        correctRun: request => {
          window.correctCalls.push(request);
          return new Promise(resolve => {window.finishCorrect = result => {
            if (result.ok && !window.inputItems.some(item => item.submissionId === request.submissionId)) {
              window.inputItems.push({...request, sequence: result.data.sequence, status: 'queued'});
            }
            resolve(result);
          };});
        },
        cancelRun: runId => {
          window.cancelCalls.push(runId);
          return new Promise(resolve => {window.finishCancel = resolve;});
        },
        startRun: request => {
          window.sendCalls.push(request);
          return new Promise(resolve => {window.finishSend = resolve;});
        },
        resumeRun: request => {
          window.resumeCalls.push(request);
          return new Promise(resolve => {window.finishResume = resolve;});
        }
      },
      tasks: {getThreadMessages: async () => ok({
        items: window.historyItems, hasMoreBefore: false, hasMoreAfter: false,
        oldestSequence: window.historyItems[0]?.sequence ?? null,
        newestSequence: window.historyItems.at(-1)?.sequence ?? null
      })}
    }};
    function Harness({initialThread}) {
      const [threadId, setThreadId] = useState(initialThread);
      const [seed, setSeed] = useState(null);
      window.panelThread = threadId;
      window.setPanelThread = setThreadId;
      window.setPanelSeed = setSeed;
      return <div style={{height: 700, width: 400}}>
        <span hidden data-testid="document-icon-reference"><FileText weight="Outline" /></span>
        <AssistantPanel client={client} projectId="fixture-project" threadId={threadId}
          onThreadIdChange={setThreadId} workspacePath="/fixture" projectName="Fixture"
          onOpenTask={() => {}} onOpenArtifact={() => {}} onOpenReviewInspector={() => {}}
          onOpenSettings={() => {}} composerSeed={seed} onComposerSeedConsumed={() => setSeed(null)} />
      </div>;
    }
    const root = createRoot(document.getElementById('root'));
    let instance = 0;
    window.mount = (initialThread, items = [], recovery = null, supportsImages = null) => {
      for (const threadId of [null, 'a', 'b', 'created']) clearAssistantComposerDraft('fixture-project', threadId);
      window.sendCalls = [];
      window.resumeCalls = [];
      window.correctCalls = []; window.changes=[];
      window.cancelCalls = [];
      window.inputItems = recovery?.inputs ?? [];
      window.activeRun = recovery?.activeRun ?? null;
      window.historyItems = items;
      window.replayEvents = recovery?.events ?? [];
      window.settingsSnapshot = supportsImages === null
        ? {defaultModelId: null, providers: [], skills: []}
        : {defaultModelId: 'fixture-provider:fixture-model', skills: [], providers: [{
          id: 'fixture-provider', name: '回归服务', type: 'custom', endpoint: 'https://fixture.invalid/v1',
          credentialRef: null, enabled: true, models: [{id: 'fixture-model',
            displayName: supportsImages ? '图文模型' : '纯文本模型', enabled: true,
            supportsStreaming: true, supportsToolCalls: true, supportsImages}]
        }]};
      flushSync(() => root.render(<MotionConfig reducedMotion="always"><LazyMotion features={domMax} strict>
        <Harness key={++instance} initialThread={initialThread} />
      </LazyMotion></MotionConfig>));
    };
    window.checkpointReport = available => ({
      taskId: 'checkpoint-task', runId: 'checkpoint-run', contractVersion: 1, status: 'blocked',
      checkpointResumeAvailable: available, criteria: [], remainingItems: [], blockedBy: ['process_restart'],
      nextSafeAction: '从已保存的检查点继续'
    });
    window.scrollHistory = threadId => Array.from({length: 80}, (_, index) => persistedTaskEventSchema.parse({
      id: 'history-' + index, sequence: index + 1, threadId, runId: 'history-run-' + index,
      createdAt: '2026-11-24T00:00:00.000Z', type: 'message',
      payload: {role: 'user', content: '历史消息 ' + index + '，保持当前阅读位置。'}
    }));
    window.attachmentHistory = attachments => [persistedTaskEventSchema.parse({
      id: 'document-history', sequence: 1, threadId: 'a', runId: 'document-history-run',
      createdAt: '2026-12-08T00:00:00.000Z', type: 'message',
      payload: {role: 'user', content: '请核对这些文档的结论。', attachments}
    })];
    window.mountCheckpoint = available => window.mount('a', [persistedTaskEventSchema.parse({
      id: 'checkpoint-receipt', sequence: 1, threadId: 'a', runId: 'checkpoint-run',
      createdAt: '2026-11-12T00:00:00.000Z', type: 'task_acceptance',
      payload: window.checkpointReport(available)
    })]);
    window.unmount = () => flushSync(() => root.render(null));
    window.mount('a');
  `});
  await writeFile(join(directory, 'main.cjs'), `
    const {app, BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => new BrowserWindow({show: false, width: 1000, height: 850})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));
  `);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('assistant-composer-input').waitFor();
});
after(async () => {
  try {
    await page?.evaluate(() => window.unmount());
    await app?.close();
  } finally {
    if (directory) await rm(directory, {recursive: true, force: true});
  }
  assert.deepEqual(errors, [], 'the actual assistant panel must not throw');
});

async function mountAttachmentPanel({attachments = [], supportsImages = false} = {}) {
  await page.evaluate(({attachments, supportsImages}) => {
    mount('a', attachments.length === 0 ? [] : attachmentHistory(attachments), null, supportsImages);
  }, {attachments, supportsImages});
  await expect(page.getByTestId('assistant-model-settings')).toHaveAttribute('aria-label',
    `默认模型：${supportsImages ? '图文模型' : '纯文本模型'}（回归服务）`);
  await expect(page.getByTestId('assistant-composer-input')).toBeEnabled();
}

async function selectAttachments(files) {
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', {name: '添加附件', exact: true}).click();
  const chooser = await picker;
  assert.equal(chooser.isMultiple(), true);
  await chooser.setFiles(files);
  const chips = page.getByTestId('assistant-composer-attachments');
  for (const file of Array.isArray(files) ? files : [files]) {
    await expect(chips.getByTitle(file.name, {exact: true})).toBeVisible();
  }
  await expect(page.getByRole('button', {name: '添加附件', exact: true})).toBeEnabled();
}

function documentPayload(file, mediaType = 'text/plain') {
  return {kind: 'document', source: 'file', name: file.name, mediaType,
    sizeBytes: file.buffer.length, data: file.buffer.toString('base64')};
}

async function expectDocumentIcon(chip) {
  const svg = chip.locator(':scope > svg');
  await expect(svg).toHaveCount(1);
  await expect(svg).toHaveAttribute('aria-hidden', 'true');
  await expect(svg).toHaveAttribute('focusable', 'false');
  await expect(chip.locator('img')).toHaveCount(0);
  const paths = locator => locator.locator('path').evaluateAll(nodes => nodes.map(node => node.getAttribute('d')));
  const expected = await paths(page.getByTestId('document-icon-reference'));
  assert.ok(expected.length > 0, 'the reference file icon must contain artwork');
  assert.deepEqual(await paths(svg), expected, 'documents must render the existing FileText artwork');
}

test('actual panel file button sends documents through chat.startRun with a configured text-only model', async () => {
  await mountAttachmentPanel();
  const files = [
    {name: '研究笔记.MD', mimeType: '', buffer: Buffer.from('# 研究笔记\n\n样本量为 42。\n')},
    {name: '补充资料.txt', mimeType: 'text/plain', buffer: Buffer.from('保留中文和 UTF-8 字节。\n')}
  ];
  await selectAttachments(files);
  const chips = page.getByTestId('assistant-composer-attachments').locator('.assistant-attachment');
  await expect(chips).toHaveCount(2);
  for (const chip of await chips.all()) await expectDocumentIcon(chip);
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('比较这两份文档');
  await page.getByTestId('assistant-composer-send').click();
  await page.waitForFunction(() => sendCalls.length === 1);
  const {dispatchKey, ...request} = await page.evaluate(() => sendCalls[0]);
  assert.equal(typeof dispatchKey, 'string');
  assert.deepEqual(request, {
    input: '比较这两份文档', mode: 'chat', threadId: 'a', researchProjectId: 'fixture-project',
    enabledCapabilities: {mcpServers: [], skills: []},
    attachments: [documentPayload(files[0], 'text/markdown'), documentPayload(files[1])]
  });
  await page.evaluate(() => finishSend({ok: true, data: {runId: 'document-run', threadId: 'a'}}));
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
});

for (const [code, message] of [
  ['chat_document_unreadable', '无法读取文档，请检查文件是否损坏或受密码保护后重试。'],
  ['chat_document_invalid_encoding', '文档编码无法识别，请将文本另存为 UTF-8 后重试。'],
  ['chat_document_empty', '文档为空或未包含可读取的文字，请选择有内容的文档。'],
  ['chat_document_too_long', '文档文字过长，请缩短内容或拆分文档后重试。'],
  ['chat_document_too_large', '每个文档不能超过 5 MB。'],
  ['chat_document_unsupported_type', '支持 PNG、JPEG、WebP 图片，以及 MD、TXT、DOC 和 DOCX 文档。'],
  ['chat_document_source_invalid', '文档数据不完整，请重新添加文档后重试。'],
  ['chat_document_size_mismatch', '文档数据不完整，请重新添加文档后重试。']
]) {
  test(`actual panel maps ${code}, retains its draft and permits file replacement and retry`, async () => {
    await mountAttachmentPanel();
    const original = {name: '待修复.txt', mimeType: '', buffer: Buffer.from([0xc3, 0x28])};
    await selectAttachments(original);
    const input = page.getByTestId('assistant-composer-input');
    await input.fill('请核对文档，保留这段文字');
    await input.press('Enter');
    await page.waitForFunction(() => sendCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => sendCalls[0].attachments), [documentPayload(original)]);
    // This is the validation message preserved by the main-process IPC error boundary.
    await page.evaluate(code => finishSend({ok: false, error: {category: 'validation', message: code}}), code);
    const error = page.getByTestId('assistant-errors');
    await expect(error).toContainText(message);
    await expect(error).not.toContainText(code);
    await expect(page.getByTestId('assistant-status-pill')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('assistant-execution-timeline')).toHaveCount(0);
    await expect(input).toBeEnabled();
    await expect(input).toHaveValue('请核对文档，保留这段文字');
    const attachments = page.getByTestId('assistant-composer-attachments');
    await expect(attachments.locator('.assistant-attachment')).toHaveCount(1);
    await expect(attachments).toContainText(original.name);
    const remove = page.getByRole('button', {name: `移除附件 ${original.name}`, exact: true});
    await expect(remove).toBeEnabled();
    await remove.click();
    await expect(attachments).toHaveCount(0);
    await expect(input).toHaveValue('请核对文档，保留这段文字');
    const replacement = {name: '已修复.MD', mimeType: '', buffer: Buffer.from('# 已修复\n正文以 UTF-8 保存。\n')};
    await selectAttachments(replacement);
    await page.getByTestId('assistant-composer-send').click();
    await page.waitForFunction(() => sendCalls.length === 2);
    await expect(error).toHaveCount(0);
    assert.deepEqual(await page.evaluate(() => ({input: sendCalls[1].input, attachments: sendCalls[1].attachments})), {
      input: '请核对文档，保留这段文字', attachments: [documentPayload(replacement, 'text/markdown')]
    });
    await page.evaluate(() => finishSend({ok: true, data: {runId: 'repaired-document-run', threadId: 'a'}}));
    await expect(input).toHaveValue('');
    await expect(attachments).toHaveCount(0);
  });
}

test('actual panel restores persisted document metadata with file icons for every supported format', async () => {
  const attachments = [
    {kind: 'document', name: '历史笔记.md', mediaType: 'text/markdown', sizeBytes: 513},
    {kind: 'document', name: '历史资料.txt', mediaType: 'text/plain', sizeBytes: 2048},
    {kind: 'document', name: '历史报告.doc', mediaType: 'application/msword', sizeBytes: 4096},
    {kind: 'document', name: '历史报告.docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 8192}
  ];
  await mountAttachmentPanel({attachments});
  const message = page.getByTestId('assistant-message-user');
  await expect(message).toContainText('请核对这些文档的结论。');
  const chips = message.getByTestId('assistant-message-attachments').locator(':scope > span');
  await expect(chips).toHaveCount(4);
  for (let index = 0; index < attachments.length; index++) {
    await expect(chips.nth(index)).toContainText(attachments[index].name);
    await expect(chips.nth(index)).toContainText(`${Math.ceil(attachments[index].sizeBytes / 1024)} KB`);
    await expectDocumentIcon(chips.nth(index));
  }
  await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(() => sendCalls), [], 'reading persisted attachments must not dispatch a run');
});

async function settleDocumentVisual() {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('[data-testid="assistant-composer-attachments"] img')]
      .map(image => image.decode()));
  });
  return page.getByTestId('assistant-panel').evaluate(root => new Promise((resolve, reject) => {
    let frame, previous = '', stableSince = performance.now();
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error('Document layout and opacity did not settle: ' + previous));
    }, 5000);
    const sample = () => {
      const nodes = [root, ...root.querySelectorAll([
        '[data-testid="assistant-composer"]', '[data-testid="assistant-composer-attachments"]',
        '.assistant-attachment', '.assistant-attachment > *', '[data-testid="assistant-message-user"]',
        '[data-testid="assistant-message-attachments"]', '[data-testid="assistant-message-attachments"] > span',
        '[data-testid="assistant-errors"]', '[role="alert"]'
      ].join(','))];
      const opaque = nodes.every(node => {
        for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
          if (getComputedStyle(ancestor).opacity !== '1') return false;
        }
        return true;
      });
      const geometry = nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 100) / 100);
      });
      const signature = JSON.stringify(geometry);
      const animating = root.getAnimations({subtree: true}).some(animation =>
        ['running', 'pending'].includes(animation.playState) && animation.effect?.getTiming().iterations !== Infinity);
      if (signature !== previous || !opaque || animating || root.querySelector('[data-list-motion="active"]')) {
        previous = signature;
        stableSince = performance.now();
      }
      if (performance.now() - stableSince >= 200) {
        window.clearTimeout(timeout);
        resolve({width: root.getBoundingClientRect().width, opaque, stableMs: 200, nodes: nodes.length});
      } else frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
  }));
}

test('320px document and image drafts, persisted icons and backend errors fit stable light and dark layouts', async t => {
  const viewport = page.viewportSize();
  const clipAudit = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
  if (documentCaptureDirectory) await mkdir(documentCaptureDirectory, {recursive: true});
  try {
    await page.setViewportSize({width: 320, height: 760});
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
      await mountAttachmentPanel({supportsImages: true, attachments: [
        {kind: 'document', name: '历史摘要.docx', mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', sizeBytes: 4096}
      ]});
      await page.getByTestId('assistant-panel').evaluate(element => {element.parentElement.style.width = '320px';});
      const imageData = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 16;
        const context = canvas.getContext('2d');
        context.fillStyle = '#3688c8'; context.fillRect(0, 0, 16, 16);
        context.fillStyle = '#eebc59'; context.fillRect(3, 5, 10, 6);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await selectAttachments([
        {name: '研究笔记.MD', mimeType: '', buffer: Buffer.from('# 研究笔记\n结果需要核对。\n')},
        {name: '图表.png', mimeType: 'image/png', buffer: Buffer.from(imageData, 'base64')}
      ]);
      const input = page.getByTestId('assistant-composer-input');
      const text = '请结合图表核对文档中的结论，并保留引用来源。';
      await input.fill(text);
      const drafts = page.getByTestId('assistant-composer-attachments');
      await expect(drafts.locator('.assistant-attachment')).toHaveCount(2);
      await expectDocumentIcon(drafts.locator('.assistant-attachment').first());
      await expect(drafts.locator('img')).toHaveCount(1);
      await expectDocumentIcon(page.getByTestId('assistant-message-attachments').locator(':scope > span'));

      for (const state of ['draft', 'error']) {
        if (state === 'error') {
          await page.getByTestId('assistant-composer-send').click();
          await page.waitForFunction(() => sendCalls.length === 1);
          assert.deepEqual(await page.evaluate(() => sendCalls[0].attachments.map(item => item.kind)), ['document', 'image']);
          await page.evaluate(() => finishSend({ok: false, error: {
            category: 'validation', message: 'chat_document_unreadable'
          }}));
          await expect(page.getByTestId('assistant-errors')).toContainText('无法读取文档，请检查文件是否损坏或受密码保护后重试。');
          await expect(input).toHaveValue(text);
          await expect(drafts.locator('.assistant-attachment')).toHaveCount(2);
          await expect(page.getByRole('button', {name: '移除附件 研究笔记.MD', exact: true})).toBeEnabled();
          await expect(page.getByRole('button', {name: '移除附件 图表.png', exact: true})).toBeEnabled();
          await expect(page.getByTestId('assistant-status-pill')).toHaveAttribute('aria-expanded', 'false');
          await expect(page.getByTestId('assistant-execution-timeline')).toHaveCount(0);
        }
        await page.mouse.move(319, 740);
        const settled = await settleDocumentVisual();
        assert.equal(settled.width, 320);
        assert.equal(settled.opaque, true);
        const bounds = await page.getByTestId('assistant-panel').evaluate(panel => {
          const outer = panel.getBoundingClientRect();
          const composer = panel.querySelector('[data-testid="assistant-composer"]');
          const targets = [...composer.querySelectorAll('textarea, button, .assistant-attachment'),
            ...panel.querySelectorAll('[data-testid="assistant-message-attachments"] > span, [data-testid="assistant-errors"]')];
          return {overflow: panel.scrollWidth > panel.clientWidth + 1,
            controls: targets.filter(node => node.getClientRects().length > 0).map(node => {
              const rect = node.getBoundingClientRect();
              return {label: node.getAttribute('aria-label') ?? node.textContent,
                fits: rect.left >= outer.left - 1 && rect.right <= outer.right + 1 &&
                  rect.top >= outer.top - 1 && rect.bottom <= outer.bottom + 1};
            })};
        });
        assert.equal(bounds.overflow, false, `${theme} ${state}: the panel must not overflow horizontally`);
        assert.ok(bounds.controls.every(control => control.fits), `${theme} ${state}: ${JSON.stringify(bounds)}`);
        if (state === 'error') {
          const text = page.getByTestId('assistant-errors').getByText(
            '无法读取文档，请检查文件是否损坏或受密码保护后重试。', {exact: true});
          const readable = await text.evaluate(element => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0).map(rect => {
              const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
              return hit === element || element.contains(hit);
            });
          });
          assert.ok(readable.length > 0 && readable.every(Boolean), `${theme}: every error text line must be unobscured`);
        }
        for (const area of ['assistant-composer', 'assistant-message-attachments', ...(state === 'error' ? ['assistant-errors'] : [])]) {
          const audit = await page.evaluate(`(${clipAudit})({root:'[data-testid="${area}"]',viewport:true})`);
          assert.equal(audit.cut, 0, `${theme} ${state} ${area}: ${JSON.stringify(audit)}`);
          assert.equal(audit.hidden, 0, `${theme} ${state} ${area}: ${JSON.stringify(audit)}`);
        }
        t.diagnostic(`${theme} ${state}: 320px, opacity=1, layout stable ${settled.stableMs}ms; controls fit; cut=0, hidden=0`);
        if (documentCaptureDirectory) {
          const path = join(documentCaptureDirectory, `assistant-panel-documents-${theme}-${state}-320.png`);
          await page.getByTestId('assistant-panel').screenshot({path});
          t.diagnostic(`capture: ${path}`);
        }
      }
    }
  } finally {
    await page.setViewportSize(viewport ?? {width: 1000, height: 850});
    await page.evaluate(() => {document.documentElement.dataset.theme = 'light';});
  }
});

async function mountRunning() {
  await page.evaluate(() => {
    mount('a');
    emitRunEvent({type: 'run_started', runId: 'input-run', threadId: 'a',
      providerId: 'p', modelId: 'm', mode: 'run', createdAt: 'now'});
  });
  await expect(page.getByTestId('assistant-composer-mode-steer')).toBeVisible();
}

test('running correction guards IME, reuses failed submission identity and shows authoritative consumption', async () => {
  await mountRunning();
  const input = page.getByTestId('assistant-composer-input');
  assert.equal(await page.getByTestId('assistant-status-header').evaluate(element => Math.round(element.getBoundingClientRect().height)), 40);
  assert.deepEqual(await input.evaluate(element => ({min: getComputedStyle(element).minHeight, max: getComputedStyle(element).maxHeight})),
    {min: '48px', max: '200px'});
  await input.fill('先核对引用来源');
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true}));
    element.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true}));
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
  });
  assert.equal(await page.evaluate(() => correctCalls.length), 0);
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('先核对引用来源\n');
  await input.press('Meta+Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  await page.getByTestId('assistant-composer-send').evaluate(button => {button.click(); button.click();});
  assert.equal(await page.evaluate(() => correctCalls.length), 1);
  await expect(page.getByTestId('assistant-composer-stop')).toBeEnabled();
  await page.evaluate(() => finishCorrect({ok: false, error: {message: '提交响应丢失'}}));
  await expect(input).toHaveValue('先核对引用来源\n');
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 2);
  assert.deepEqual(await page.evaluate(() => correctCalls[0]), await page.evaluate(() => correctCalls[1]));
  assert.deepEqual(await page.evaluate(() => ({...correctCalls[0], submissionId: 'stable'})), {
    runId: 'input-run', threadId: 'a', submissionId: 'stable', content: '先核对引用来源', kind: 'steer'
  });
  await page.evaluate(() => finishCorrect({ok: true, data: {sequence: 1}}));
  await expect(input).toHaveValue('');
  const receipts = page.getByTestId('assistant-run-inputs');
  await receipts.locator('summary').click();
  await expect(page.getByTestId('assistant-run-input')).toContainText('已排队');
  await page.evaluate(() => {inputItems[0].status = 'consumed';});
  await expect(page.getByTestId('assistant-run-input')).toContainText('已送入上下文');
  assert.equal(await page.evaluate(() => sendCalls.length), 0);
});

test('running follow-up uses keyboard selection, retains stop and ignores replies after a thread switch', async () => {
  await mountRunning();
  const input = page.getByTestId('assistant-composer-input');
  await page.getByTestId('assistant-composer-mode-steer').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('assistant-composer-mode-follow_up')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('assistant-composer-mode-follow_up')).toBeFocused();
  await input.fill('结束后整理参考文献');
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  assert.equal(await page.evaluate(() => correctCalls[0].kind), 'follow_up');
  await page.evaluate(() => setPanelThread('b'));
  await input.fill('线程 B 的草稿');
  await page.evaluate(() => finishCorrect({ok: true, data: {sequence: 1}}));
  await expect(input).toHaveValue('线程 B 的草稿');
  await expect(page.getByTestId('assistant-run-inputs')).toHaveCount(0);
  assert.equal(await page.evaluate(() => sendCalls.length), 0);
});

test('running stop stays keyboard accessible while a correction is awaiting acceptance', async () => {
  await mountRunning();
  await page.getByTestId('assistant-composer-input').fill('补充说明');
  await page.getByTestId('assistant-composer-send').click();
  await page.waitForFunction(() => correctCalls.length === 1);
  const stop = page.getByTestId('assistant-composer-stop');
  await stop.focus();
  await page.keyboard.press('Enter');
  await stop.evaluate(button => {button.click(); button.click();});
  assert.deepEqual(await page.evaluate(() => cancelCalls), ['input-run']);
  await expect(stop).toHaveAttribute('aria-busy', 'true');
  await expect(page.getByTestId('assistant-composer-input')).toBeDisabled();
  await page.evaluate(() => {
    emitRunEvent({type: 'run_cancelled', runId: 'input-run', threadId: 'a', reason: 'user_cancelled'});
    finishCancel({ok: true, data: {runId: 'input-run', cancelled: true}});
    finishCorrect({ok: false, error: {message: '运行已结束'}});
  });
  await expect(page.getByTestId('assistant-run-status')).toHaveAttribute('data-status', 'cancelled');
  await expect(page.getByTestId('assistant-composer-input')).toHaveValue('补充说明');
});

test('opening an active thread restores queued and consumed input receipts without resubmission', async () => {
  await page.evaluate(() => mount('a', [], {
    activeRun: {runId: 'restored-run', threadId: 'a', status: 'running'},
    events: [{sequence: 1, event: {type: 'run_started', runId: 'restored-run', threadId: 'a',
      providerId: 'p', modelId: 'm', mode: 'run', createdAt: 'now'}}],
    inputs: [
      {runId: 'restored-run', submissionId: 'restored-1', sequence: 1, content: '只用原始研究', kind: 'steer', status: 'consumed'},
      {runId: 'restored-run', submissionId: 'restored-2', sequence: 2, content: '最后列出局限', kind: 'follow_up', status: 'queued'}
    ]
  }));
  const receipts = page.getByTestId('assistant-run-inputs');
  await receipts.locator('summary').click();
  await expect(page.getByTestId('assistant-run-input')).toHaveCount(2);
  await expect(page.getByTestId('assistant-run-input').nth(0)).toContainText('已送入上下文');
  await expect(page.getByTestId('assistant-run-input').nth(1)).toContainText('已排队');
  assert.deepEqual(await page.evaluate(() => correctCalls), []);
});

test('uncertain correction retains its submission ID after the assistant remounts', async () => {
  await mountRunning();
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('保留所有原始结果');
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  const submissionId = await page.evaluate(() => correctCalls[0].submissionId);
  await page.evaluate(() => finishCorrect({ok: false, error: {message: '响应未确认'}}));
  await expect(input).toBeEnabled();
  await mountRunning();
  await input.fill('保留所有原始结果');
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  assert.equal(await page.evaluate(() => correctCalls[0].submissionId), submissionId);
  await page.evaluate(() => finishCorrect({ok: true, data: {sequence: 1}}));
  await expect(input).toHaveValue('');
});

test('a correction racing with run completion never dispatches another run', async () => {
  await mountRunning();
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('补查缺失证据');
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  await page.evaluate(() => {
    emitRunEvent({type: 'run_failed', runId: 'input-run', threadId: 'a', code: 'test_terminal',
      message: '运行已结束', retryable: false});
    finishCorrect({ok: false, error: {message: '运行已结束，补充未接收'}});
  });
  await expect(input).toHaveValue('补查缺失证据');
  await expect(page.getByTestId('assistant-errors')).toContainText('补充未接收');
  assert.equal(await page.evaluate(() => sendCalls.length), 0);
});

test('failure opens diagnostics without stealing the draft; Escape respects composition and restores the pill', async () => {
  await mountRunning();
  const input = page.getByTestId('assistant-composer-input');
  const pill = page.getByTestId('assistant-status-pill');
  await input.fill('继续编辑的草稿');
  await input.focus();
  await page.evaluate(() => emitRunEvent({type: 'run_failed', runId: 'input-run', threadId: 'a',
    code: 'test_terminal', message: '运行失败', retryable: false}));
  await expect(pill).toHaveAttribute('aria-expanded', 'true');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('继续编辑的草稿');
  await input.evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', isComposing: true, bubbles: true, cancelable: true
  })));
  await expect(pill).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(pill).toHaveAttribute('aria-expanded', 'false');
  await expect(pill).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(pill).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => page.getByTestId('assistant-execution-timeline').evaluate(element =>
    element === document.activeElement || element.contains(document.activeElement))).toBe(true);
  await expect(input).toHaveValue('继续编辑的草稿');
});

test('running controls fit the minimum assistant width in light and dark themes', async t => {
  await mountRunning();
  await page.getByTestId('assistant-panel').evaluate(element => {element.parentElement.style.width = '320px';});
  const clipAudit = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
  const audit = async state => {
    for (const area of ['assistant-composer', 'assistant-run-inputs']) {
      const result = await page.evaluate(`(${clipAudit})({root:'[data-testid="${area}"]',viewport:true})`);
      assert.equal(result.cut, 0, `${state} ${area}: ${JSON.stringify(result)}`);
      assert.equal(result.hidden, 0, `${state} ${area}: ${JSON.stringify(result)}`);
    }
    t.diagnostic(`${state}: new composer controls and input receipts cut=0, hidden=0`);
  };
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('请先核对引用来源，再继续汇总分析。'.repeat(5));
  await input.press('Enter');
  await page.waitForFunction(() => correctCalls.length === 1);
  await page.evaluate(() => finishCorrect({ok: true, data: {sequence: 1}}));
  await expect(page.getByTestId('assistant-run-inputs')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
    const bounds = await page.getByTestId('assistant-composer').evaluate(element => {
      const composer = element.getBoundingClientRect();
      return [...element.querySelectorAll('textarea, button')].filter(control => control.getClientRects().length > 0)
        .map(control => {const box = control.getBoundingClientRect(); return {
          label: control.getAttribute('aria-label') ?? control.textContent,
          fits: box.left >= composer.left && box.right <= composer.right
        };});
    });
    assert.ok(bounds.every(control => control.fits), `${theme}: ${JSON.stringify(bounds)}`);
    await expect(page.getByTestId('assistant-composer-stop')).toBeVisible();
    await expect(page.getByTestId('assistant-composer-mode-follow_up')).toBeVisible();
    await audit(`${theme} default`);
    await page.getByTestId('assistant-composer-mode-follow_up').hover();
    await audit(`${theme} hover`);
    await page.getByTestId('assistant-run-inputs').locator('summary').click();
    await input.fill('补充核对来源与证据\n'.repeat(12));
    await audit(`${theme} expanded and long content at final layout`);
    await page.getByTestId('assistant-run-inputs').locator('summary').click();
    await input.fill('');
  }
  await page.evaluate(() => {document.documentElement.dataset.theme = 'light';});
});

for (const initialThread of ['a', null]) {
  test(`assistant panel preserves the next seed after sending ${initialThread === null ? 'a new thread' : 'an existing thread'}`, async () => {
    await page.evaluate(threadId => window.mount(threadId), initialThread);
    const input = page.getByTestId('assistant-composer-input');
    await input.fill('第一份草稿');
    await page.getByTestId('assistant-composer-send').click();
    await page.waitForFunction(() => sendCalls.length === 1);
    await page.evaluate(() => setPanelSeed({text: '下一份草稿', nonce: 1}));
    await expect(input).toHaveValue('下一份草稿');
    await page.evaluate(threadId => finishSend({ok: true, data: {
      runId: 'fixture-run', threadId: threadId ?? 'created'
    }}), initialThread);
    await page.waitForFunction(() => !document.querySelector('[data-testid="assistant-composer-input"]').disabled);
    assert.equal(await input.inputValue(), '下一份草稿');
    assert.equal(await page.evaluate(() => panelThread), initialThread ?? 'created');
  });
}

test('assistant panel ignores an old dispatch after switching threads and retains both drafts', async () => {
  await page.evaluate(() => window.mount('a'));
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('线程 A 的草稿');
  await page.getByTestId('assistant-composer-send').click();
  await page.waitForFunction(() => sendCalls.length === 1);
  await page.evaluate(() => setPanelThread('b'));
  await expect(input).toBeEnabled();
  await input.fill('线程 B 的草稿');
  await page.evaluate(() => finishSend({ok: true, data: {runId: 'old-run', threadId: 'a'}}));
  await expect(input).toHaveValue('线程 B 的草稿');
  await page.evaluate(() => setPanelThread('a'));
  await expect(input).toHaveValue('线程 A 的草稿');
});

async function transcriptAtBottom() {
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="assistant-transcript"]');
    return node?.scrollTop > 0 && node.scrollHeight - node.clientHeight - node.scrollTop <= 2;
  });
}

async function readTranscriptHistory() {
  const scroller = page.getByTestId('assistant-transcript');
  await transcriptAtBottom();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await scroller.hover({position: {x: 24, y: 100}});
  await page.mouse.wheel(0, -480);
  await page.getByTestId('assistant-scroll-bottom').waitFor();
  return scroller.evaluate(node => new Promise((resolve, reject) => {
    let previous = node.scrollTop, since = performance.now(), frame = 0;
    const timeout = window.setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error('Assistant native scroll did not settle'));
    }, 2_000);
    const settle = () => {
      const current = node.scrollTop, now = performance.now();
      if (current !== previous) {previous = current; since = now;}
      if (now - since >= 200) {window.clearTimeout(timeout); resolve(current);}
      else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
  }));
}

test('assistant accepted send returns to latest while a rejected send preserves native history', async () => {
  await page.evaluate(() => mount('a', scrollHistory('a')));
  const readingTop = await readTranscriptHistory();
  const scroller = page.getByTestId('assistant-transcript');
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('查看最新输出');
  await input.press('Enter');
  await page.waitForFunction(() => sendCalls.length === 1);
  await page.evaluate(() => finishSend({ok: false, error: {message: '发送未接收'}}));
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('查看最新输出');
  await expect(page.getByTestId('assistant-scroll-bottom')).toBeVisible();
  assert.ok(Math.abs(await scroller.evaluate(node => node.scrollTop) - readingTop) <= 2,
    'a failed send must preserve the native history position');
  await input.press('Enter');
  await page.waitForFunction(() => sendCalls.length === 2);
  await page.evaluate(() => finishSend({ok: true, data: {runId: 'accepted-run', threadId: 'a'}}));
  await expect(input).toHaveValue('');
  await transcriptAtBottom();
});

test('assistant stale send acceptance does not move another conversation from native history', async () => {
  await page.evaluate(() => mount('a', scrollHistory('a')));
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('线程 A 的请求');
  await input.press('Enter');
  await page.waitForFunction(() => sendCalls.length === 1);
  await page.evaluate(() => {historyItems = scrollHistory('b'); setPanelThread('b');});
  await expect(input).toBeEnabled();
  const readingTop = await readTranscriptHistory();
  await input.fill('线程 B 的草稿');
  await page.evaluate(() => finishSend({ok: true, data: {runId: 'stale-run', threadId: 'a'}}));
  await expect(input).toHaveValue('线程 B 的草稿');
  await expect(page.getByTestId('assistant-scroll-bottom')).toBeVisible();
  assert.ok(Math.abs(await page.getByTestId('assistant-transcript').evaluate(node => node.scrollTop) - readingTop) <= 2,
    'a late acceptance must preserve the other conversation reading position');
});

test('checkpoint continuation follows the latest live availability receipt and stays hidden during execution', async () => {
  await page.evaluate(() => {
    mount('a');
    emitRunEvent({type: 'run_started', runId: 'checkpoint-run', threadId: 'a',
      providerId: 'p', modelId: 'm', mode: 'run', createdAt: 'now'});
    emitRunEvent({type: 'run_failed', runId: 'checkpoint-run', threadId: 'a',
      code: 'process_restart', message: '运行因进程重启中断', retryable: false});
    emitRunEvent({type: 'task_acceptance', runId: 'checkpoint-run', report: checkpointReport(true)});
  });
  const resume = page.getByTestId('assistant-task-resume-checkpoint');
  await expect(resume).toBeVisible();
  await page.evaluate(() => emitRunEvent({
    type: 'task_acceptance', runId: 'checkpoint-run', report: checkpointReport(false)
  }));
  await expect(resume).toHaveCount(0);
  await page.evaluate(() => {
    emitRunEvent({type: 'run_continued', runId: 'checkpoint-run', threadId: 'a', continuedAt: 'now'});
    emitRunEvent({type: 'task_acceptance', runId: 'checkpoint-run', report: checkpointReport(true)});
  });
  await expect(page.getByTestId('assistant-run-status')).toHaveAttribute('data-status', 'running');
  await expect(resume).toHaveCount(0);
});

test('persisted checkpoint continuation guards duplicate requests, preserves refusal and isolates late replies', async () => {
  await page.evaluate(() => mountCheckpoint(false));
  await expect(page.getByTestId('assistant-task-resume-checkpoint')).toHaveCount(0);
  await page.evaluate(() => mountCheckpoint(true));
  const resume = page.getByTestId('assistant-task-resume-checkpoint');
  await expect(resume).toBeVisible();
  await resume.focus();
  await page.keyboard.press('Enter');
  await resume.evaluate(element => {element.click(); element.click();});
  assert.deepEqual(await page.evaluate(() => resumeCalls), [
    {kind: 'checkpoint', runId: 'checkpoint-run', threadId: 'a'}
  ]);
  await expect(resume).toBeDisabled();
  await page.evaluate(() => finishResume({ok: false, error: {message: 'checkpoint bridge refused'}}));
  await expect(page.getByTestId('assistant-errors')).toContainText('checkpoint bridge refused');
  await expect(resume).toBeEnabled();
  await resume.click();
  await page.waitForFunction(() => resumeCalls.length === 2);
  await page.evaluate(() => {
    window.historyItems = [];
    setPanelThread('b');
  });
  await expect(resume).toHaveCount(0);
  await page.evaluate(() => finishResume({ok: false, error: {message: 'late checkpoint reply'}}));
  await expect(page.getByTestId('assistant-errors')).toHaveCount(0);
  await expect(page.getByTestId('assistant-composer-input')).toBeEnabled();
});

for (const approval of [
  {kind: 'tool', name: 'shell_command', args: {command: 'pwd'}, testId: 'assistant-approval'},
  {kind: 'task', name: 'update_background_task', args: {taskId: 'task-42', reason: '更新目标', patch: {goal: '更新本地任务'}}, testId: 'assistant-task-approval'},
   {kind: 'gate', name: 'research.gate.review', args: {projectId: 'fixture-project', stage: 'reading', artifactLinks: [{
     projectId: 'fixture-project', artifactId: 'reading-a', expectedVersion: 'a'.repeat(64),
     title: '阅读笔记', kind: 'reading_notes'
   }]}, testId: 'assistant-gate'}
]) {
test(`actual assistant ${approval.kind} approval retains focus and shows pending until its decision settles`, async () => {
  await page.evaluate(approval => {
    window.mount('a');
    emitRunEvent({type: 'run_started', runId: 'approval-run', threadId: 'a',
      providerId: 'p', modelId: 'm', mode: 'run', createdAt: 'now'});
    emitRunEvent({type: 'run_interrupted', runId: 'approval-run', threadId: 'a', interruptId: 'approval-a',
      payload: {kind: 'approval', request: {toolProtocolVersion: 2,
        operation: approval.kind === 'gate' ? 'research.gate.review' : approval.kind === 'task' ? 'background.task.update' : 'tool.review',
        actionRequests: [{name: approval.name, args: approval.args}],
        reviewConfigs: [{actionName: approval.name, allowedDecisions: ['approve', 'reject']}]}}});
  }, approval);
  await expect(page.getByTestId('assistant-composer-input')).toBeDisabled();
  await expect(page.getByTestId('assistant-composer-mode-steer')).toHaveCount(0);
  assert.equal(await page.evaluate(() => correctCalls.length), 0);
  if (approval.kind !== 'gate') {
    const card = page.getByTestId(approval.kind === 'tool' ? 'assistant-approval-card' : 'assistant-task-approval-card');
    await expect(card.locator('pre')).toBeHidden();
    await expect(card).toContainText(approval.kind === 'tool' ? 'pwd' : '更新本地任务');
    if (approval.kind === 'task') await expect(card).toContainText('确认修改任务');
  }
  const approve = page.getByTestId(`${approval.testId}-approve`);
  const inspect = approval.kind === 'gate' ? page.getByTestId('assistant-gate-refresh') :
    page.getByTestId(approval.kind === 'tool' ? 'assistant-approval-card' : 'assistant-task-approval-card').locator('summary').first();
  await inspect.focus();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => resumeCalls.length), 0, 'navigating away must not reject a request');
  // Exercise the old bulk-approval shortcut on a non-action element for the gate.
  if (approval.kind === 'gate') {
    const card = page.getByTestId('assistant-hitl-dock').locator('[data-approval-id]');
    await card.evaluate(element => { element.tabIndex = -1; element.focus(); });
    await page.keyboard.press('Meta+Enter');
    assert.equal(await page.evaluate(() => resumeCalls.length), 0, 'only the approval button can submit a gate decision');
  }
  await approve.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => resumeCalls.length === 1);
  const pending = await approve.getAttribute('aria-disabled');
  const focused = await approve.evaluate(element => element === document.activeElement);
  const statusVisible = await page.getByTestId('assistant-approval-pending').count();
  await page.getByTestId(`${approval.testId}-reject`).evaluate(element => element.click());
  if (approval.kind === 'gate') {
    await expect(page.getByTestId('assistant-gate-refresh')).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('assistant-gate-refresh').evaluate(element => element.click());
  }
  assert.equal(await page.evaluate(() => resumeCalls.length), 1);
  await page.evaluate(() => finishResume({ok: false, error: {message: 'approval bridge refused'}}));
  await page.getByTestId('assistant-errors').waitFor();
  await expect(approve).toBeEnabled();
  await expect(approve).toHaveAttribute('aria-disabled', 'false');
  assert.equal(pending, 'true');
  assert.equal(focused, true);
  assert.equal(statusVisible, 1);
});
}


test('UX-12 edits, withdrawal lost response and a concurrent claim keep the composer independent', async () => {
  await mountRunning();
  await page.evaluate(() => {
    window.inputItems=[1,2].map(sequence=>({runId:'input-run',submissionId:'input-'+sequence,sequence,
      content:'原指令 '+sequence,kind:'steer',status:'queued',revision:0}));
    window.notifyInputs({runId:'input-run',threadId:'a'});
  });
  await page.getByTestId('assistant-run-inputs').locator('summary').click();
  const rows=page.getByTestId('assistant-run-input'), first=rows.first(), second=rows.last();
  const composer=page.getByTestId('assistant-composer-input');
  await composer.fill('已有草稿');
  await first.getByText('编辑',{exact:true}).click();
  await first.getByRole('textbox').fill('替换同一行');
  await first.getByText('保存修改').click();
  await expect(first).toContainText('替换同一行');
  await page.evaluate(()=>window.loseChange=true);
  await first.getByText('撤回',{exact:true}).evaluate(button=>{button.click();button.click();});
  await expect(first).toHaveAttribute('data-status','withdrawn');
  assert.deepEqual(await page.evaluate(()=>changes.map(item=>item.expectedRevision)),[0,1]);
  await second.getByText('编辑',{exact:true}).click();
  await second.getByRole('textbox').fill('保留我刚写的纠正');
  await page.evaluate(()=>{inputItems[1].status='claimed';notifyInputs({runId:'input-run',threadId:'a'});});
  await expect(second.getByRole('textbox')).toHaveValue('保留我刚写的纠正');
  await expect(second.getByText('补充纠正',{exact:true})).toBeVisible();
  await expect(second.getByText('撤回',{exact:true})).toHaveCount(0);
  await expect(composer).toHaveValue('已有草稿');
  assert.deepEqual(await page.evaluate(()=>correctCalls),[]);
  await second.getByText('补充纠正',{exact:true}).click();
  await page.waitForFunction(()=>correctCalls.length===1);
  assert.equal(await page.evaluate(()=>correctCalls[0].content),'保留我刚写的纠正');
  await page.evaluate(()=>finishCorrect({ok:true,data:{sequence:3}}));
  await expect(composer).toHaveValue('已有草稿');
});
