import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-desktop-interactions-'));
  await buildViteRenderer({directory, style: '', script: `
    import React, {useCallback, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {AssistantComposer} from './src/renderer/assistant/composer';
    import {useAssistantComposerDraft, updateAssistantComposerDraft, clearProjectAssistantComposerDrafts,
      assistantComposerDraftLimits} from './src/renderer/assistant/composer-draft';
    import {ResizableDivider} from './src/renderer/shell/ResizableDivider';
    import {ModalShell} from './src/renderer/shell/ModalShell';
    import {focusDialogInitialElement} from './src/renderer/shell/focus-trap';
    import {ModelPicker} from './src/renderer/assistant/model-picker';
    import {RemoteModelPicker} from './src/renderer/settings/RemoteModelPicker';

    import {SearchPaletteModal} from './src/renderer/shell/SearchPaletteModal';
    import {WorkspaceCanvas} from './src/renderer/canvas/WorkspaceCanvas';
    import {ProjectFormDialog} from './src/renderer/project/ProjectFormDialog';
    import {ToolCallBlock} from './src/renderer/assistant/blocks/tool-call-block';
    import {LazyMotion, domMax, MotionConfig} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    function Harness() {
      const [composerThread, setComposerThread] = useState('test');
      const {draft, updateDraft} = useAssistantComposerDraft('test-project', composerThread);
      const setDraft = useCallback(update => updateDraft(typeof update === 'function' ? update : () => update), [updateDraft]);
      const [mode, setMode] = useState('chat');
      const [running, setRunning] = useState(false);
      const [sending, setSending] = useState(false);
      const [replyMode, setReplyMode] = useState(false);
      const [imageInputSupported, setImageInputSupported] = useState(true);
      const [seed, setSeed] = useState(null);
      const [modelChoices, setModelChoices] = useState([]);
      const [modelKey, setModelKey] = useState(null);
      const [modelPending, setModelPending] = useState(false);
      const [modelError, setModelError] = useState(null);
      const [skills, setSkills] = useState([]);
      const [width, setWidth] = useState(240);
      const [divider, setDivider] = useState(true);
      const [drawerOpen, setDrawerOpen] = useState(false);
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [remoteOpen, setRemoteOpen] = useState(false);
      const [focusDialogOpen, setFocusDialogOpen] = useState(false);
      const [searchOpen, setSearchOpen] = useState(false);
      const [query, setQuery] = useState('');
      const [canvasTab, setCanvasTab] = useState('library');
      const [projectOpen, setProjectOpen] = useState(false);
      const [projectPending, setProjectPending] = useState(false);
      const searchItems = Array.from({length: 24}, (_, index) => ({
        id: 'result-' + (index + 1), title: 'result-' + (index + 1),
        subtitle: '研究项目',
        onOpen: () => window.searchOpened.push(index + 1)
      })).filter(item => !query.trim() || item.title.includes(query.trim()));
      const remoteClient = {api: {settings: {listRemoteModels: async () => {
        window.remoteFetches++;
        return {ok: true, data: {models: [{id: 'test-model', ownedBy: null}]}};
      }}}};
      window.setDrawerOpen = setDrawerOpen;
      window.setRunning = setRunning;
      window.setSending = setSending;
      window.setReplyMode = setReplyMode;
      window.setImageInputSupported = setImageInputSupported;
      window.setComposerDraft = setDraft;
      window.fillDraftCapacity = () => {
        for (let index = 1; index < assistantComposerDraftLimits.count; index++) {
          updateAssistantComposerDraft('capacity-test', 'thread-' + index, () => ({text: '保留未发送内容', attachments: []}));
        }
      };
      window.releaseDraftCapacity = () => clearProjectAssistantComposerDrafts('capacity-test');
      window.setComposerThread = setComposerThread;
      window.setComposerSeed = setSeed;
      window.composerDraft = draft;
      window.setModelChoices = setModelChoices;
      window.setModelKey = setModelKey;
      window.setModelPending = setModelPending;
      window.setModelError = setModelError;
      window.setSkills = setSkills;
      window.setDivider = setDivider;
      window.setSettingsOpen = setSettingsOpen;
      window.setFocusDialogOpen = open => flushSync(() => setFocusDialogOpen(open));
      window.focusDialogInitialElement = focusDialogInitialElement;
      window.setSearchOpen = setSearchOpen;
      window.setSearchQuery = setQuery;
      window.setProjectOpen = setProjectOpen;
      window.setProjectPending = setProjectPending;
      return <main style={{padding: 32}}>
        <h2 data-testid="heading" className="text-[length:var(--font-h2-size)] font-semibold">研究项目</h2>
        <p data-testid="meta" className="text-[length:var(--font-micro-size)] font-medium">项目概览</p>
        <div style={{display: 'flex', height: 72}}>
          <div style={{width}} />
          {divider && <ResizableDivider ariaLabel="调整侧栏" testId="divider" value={width} min={180} max={360}
            onResize={next => {window.resizeCalls++; setWidth(Math.min(360, Math.max(180, next)));}}
            onReset={() => setWidth(240)} onDragChange={active => {window.dragging = active;}} />}
        </div>
        <div style={{width: 360, marginTop: 180}}>
          <AssistantComposer mode={mode} onModeChange={setMode} draft={draft} onDraftChange={updateDraft}
            skills={skills} imageInputSupported={imageInputSupported} sending={sending} running={running} replyMode={replyMode}
            seed={seed} onSeedConsumed={() => setSeed(null)}
            onSend={async payload => {
              window.sent.push(payload);
              if (window.sendFailure) throw new Error(window.sendFailure);
              if (window.deferSend) return await new Promise(resolve => {window.finishSend = resolve;});
              return true;
            }} onStop={() => setRunning(false)}
            model={{choices: modelChoices, currentKey: modelKey, label: '选择模型', pending: modelPending, error: modelError,
              onSelect: key => {window.modelSelectCalls.push(key); setModelPending(true);},
              onOpenSettings: () => {}}} />
        </div>
        <ModalShell open={drawerOpen} onClose={() => setDrawerOpen(false)} kind="drawer" title="助手" testId="interaction-drawer">
          <ModelPicker choices={[]} currentKey={null} label="模型未配置" pending={false} error={null}
            onSelect={() => {}} onOpenSettings={() => {}} />
        </ModalShell>
        <ModalShell open={settingsOpen} onClose={() => setSettingsOpen(false)} title="设置" testId="nested-settings"
          widthClassName="w-[760px] h-[600px]" closeOnBackdrop={false}>
          <input data-testid="parent-draft" aria-label="设置草稿" defaultValue="保留草稿" />
          <button data-testid="open-remote" onClick={() => setRemoteOpen(true)}>拉取模型</button>
          <RemoteModelPicker open={remoteOpen} client={remoteClient} endpoint="http://localhost/v1" testId="nested-remote"
            onClose={() => setRemoteOpen(false)} onConfirm={() => setRemoteOpen(false)} />
        </ModalShell>
        <div data-testid="opener-scroll" style={{height: 80, overflowY: 'auto', marginTop: 12}}>
          <div style={{height: 160}} />
          <button data-testid="open-focus-dialog" onClick={() => {window.focusOpenCalls++; setFocusDialogOpen(true);}}>打开高级编辑</button>
        </div>
        <ModalShell open={focusDialogOpen} onClose={() => {window.focusCloseCalls++; setFocusDialogOpen(false);}} title="高级编辑" testId="focus-dialog">
          <button data-testid="focus-first" onClick={() => window.focusActionCalls++}>编辑内容</button>
          <details>
            <summary data-testid="focus-summary">高级选项</summary>
            <button>折叠内容</button>
          </details>
          <div contentEditable suppressContentEditableWarning role="textbox" aria-label="编辑草稿" data-testid="focus-editor">草稿</div>
          <div inert><button>不可交互的内容</button></div>
          <div style={{visibility: 'hidden'}}><button>隐藏内容</button></div>
          <fieldset disabled><button>停用内容</button></fieldset>
        </ModalShell>
        <SearchPaletteModal open={searchOpen} query={query} onQueryChange={setQuery}
          onClose={() => setSearchOpen(false)}
          groups={[{id: 'projects', label: '项目', status: 'ready', items: searchItems}]} />
        <div style={{height: 100, marginTop: 12}}>
          <WorkspaceCanvas activeTab={canvasTab} subview={null} onTabChange={setCanvasTab}
            selectionBar={<button data-testid="canvas-action">工作模式</button>}>
            <p>画布内容</p>
          </WorkspaceCanvas>
        </div>
        <ProjectFormDialog open={projectOpen} mode="create" pending={projectPending} submitError={null}
          onCancel={() => {window.projectCancels++; setProjectOpen(false);}}
          onSubmit={values => {window.projectSubmissions.push(values); setProjectPending(true);}}
          onPickWorkspace={async () => {
            if (window.deferWorkspacePick) {
              return await new Promise(resolve => {window.finishWorkspacePick = resolve;});
            }
            return {status: 'picked', path: '/research/workspace'};
          }} />
      </main>;
    }
    const root = createRoot(document.getElementById('root'));
    window.toolSerializations = 0;
    window.renderTool = value => {
      if (value !== undefined) {
        window.toolInput = {toJSON() {window.toolSerializations++; return {path: value};}};
      }
      flushSync(() => root.render(<main style={{width: 360, padding: 16}}>
        <ToolCallBlock active={false} block={{id: 'tool-1', kind: 'tool_call', name: 'read_file', status: 'end',
          input: window.toolInput, output: null, error: null}} />
      </main>));
    };
    window.mount = (reducedMotion = 'always') => {
      window.sent = []; window.resizeCalls = 0; window.dragging = false; window.remoteFetches = 0;
      window.searchOpened = []; window.projectSubmissions = []; window.projectCancels = 0; window.deferWorkspacePick = false;
      window.deferSend = false; window.sendFailure = null; window.modelSelectCalls = [];
      window.focusCloseCalls = 0; window.focusActionCalls = 0;
      window.focusOpenCalls = 0;
      flushSync(() => root.render(<MotionConfig reducedMotion={reducedMotion}><MotionPreferenceProvider><LazyMotion features={domMax} strict><Harness /></LazyMotion></MotionPreferenceProvider></MotionConfig>));
    };
    window.mount();
  `});
  await writeFile(join(directory, 'main.cjs'), `
    const {app, BrowserWindow} = require('electron');
    app.setPath('userData', ${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(() => {
      const window = new BrowserWindow({show: false, width: 900, height: 900});
      window.loadFile(${JSON.stringify(join(directory, 'index.html'))});
    });
  `);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('assistant-composer-input').waitFor();
});
after(async () => {
  try {await app?.close();} finally {
    if (directory) await rm(directory, {recursive: true, force: true});
  }
  assert.deepEqual(errors, []);
});

async function resetComposer() {
  await page.evaluate(() => {
    window.sent = []; window.deferSend = false; window.sendFailure = null;
    setRunning(false); setSending(false); setReplyMode(false); setImageInputSupported(true); setSkills([]);
    setComposerDraft({text: '', attachments: []});
    setModelChoices([]); setModelKey(null); setModelPending(false); setModelError(null);
    window.modelSelectCalls = [];
  });
}

test('composer attachment button opens a file chooser and adds the selected image', async () => {
  await resetComposer();
  const picker = page.waitForEvent('filechooser');
  await page.getByTestId('assistant-composer-attach').click();
  const chooser = await picker;
  assert.equal(chooser.isMultiple(), true);
  await chooser.setFiles({name: 'selected.png', mimeType: 'image/png', buffer: Buffer.from('png')});
  await expect(page.getByTestId('assistant-composer-attachments')).toContainText('selected.png');
  assert.equal(await page.evaluate(() => composerDraft.attachments.length), 1);
});

test('composer attachment button accepts images before choosing a model with image support', async () => {
  await resetComposer();
  await page.evaluate(() => setImageInputSupported(false));
  try {
    const attach = page.getByTestId('assistant-composer-attach');
    await expect(attach).toBeEnabled();
    await expect(attach).toHaveAttribute('title', /发送图片前.*图片输入/);
    const picker = page.waitForEvent('filechooser');
    await attach.click();
    const chooser = await picker;
    await chooser.setFiles({name: 'draft.png', mimeType: 'image/png', buffer: Buffer.from('png')});
    await expect(page.getByTestId('assistant-composer-attachments')).toContainText('draft.png');

    const input = page.getByTestId('assistant-composer-input');
    await input.fill('分析这张图片');
    await input.press('Enter');
    await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('切换到支持图片的模型');
    await expect(input).toHaveValue('分析这张图片');
    assert.equal(await page.evaluate(() => composerDraft.attachments.length), 1);
    assert.equal(await page.evaluate(() => sent.length), 0);

    await page.evaluate(() => setImageInputSupported(true));
    await expect(attach).toHaveAttribute('title', '添加图片或文档，也可拖入或粘贴');
    await input.press('Enter');
    await page.waitForFunction(() => sent.length === 1);
    assert.equal(await page.evaluate(() => sent[0].attachments[0].name), 'draft.png');
    await expect(input).toHaveValue('');
    await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
  } finally {
    await resetComposer();
  }
});

test('composer file chooser sends MD, TXT, DOC and DOCX to a model without image support', async () => {
  await resetComposer();
  await page.evaluate(() => setImageInputSupported(false));
  const files = [
    {name: '研究笔记.MD', mimeType: '', buffer: Buffer.from('# 研究笔记\n\n保留 Markdown 正文。\n')},
    {name: '资料.txt', mimeType: 'text/plain', buffer: Buffer.from('纯文本资料。\n')},
    ...['doc', 'docx'].map(format => {
      const converted = spawnSync('/usr/bin/textutil', ['-convert', format, '-format', 'txt',
        '-inputencoding', 'UTF-8', '-stdin', '-stdout'], {
        input: Buffer.from('Word 正文。\n'), timeout: 10000, maxBuffer: 5 * 1024 * 1024
      });
      assert.equal(converted.error, undefined);
      assert.equal(converted.status, 0);
      assert.equal(converted.stderr.toString(), '');
      return {name: `资料.${format}`, mimeType: '', buffer: converted.stdout};
    })
  ];
  try {
    const picker = page.waitForEvent('filechooser');
    await page.getByRole('button', {name: '添加附件', exact: true}).click();
    const chooser = await picker;
    await chooser.setFiles(files);
    const chips = page.getByTestId('assistant-composer-attachments');
    for (const file of files) await expect(chips).toContainText(file.name);
    assert.equal(await chips.locator('img').count(), 0, 'document chips must use a file icon');
    await expect(page.getByTestId('assistant-composer-send')).toBeDisabled();
    await page.getByTestId('assistant-composer-input').fill('比较四份资料');
    await page.getByTestId('assistant-composer-send').click();
    await page.waitForFunction(() => sent.length === 1 && composerDraft.text === '');
    assert.deepEqual(await page.evaluate(() => sent[0]), {
      text: '比较四份资料', explicitSkillIds: [],
      attachments: files.map((file, index) => ({
        kind: 'document', source: 'file', name: file.name,
        mediaType: ['text/markdown', 'text/plain', 'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document'][index],
        sizeBytes: file.buffer.length, data: file.buffer.toString('base64')
      }))
    });
    await expect(chips).toHaveCount(0);
  } finally { await resetComposer(); }
});

test('mixed uploads keep documents and text when an unsupported image is removed', async () => {
  await resetComposer();
  await page.evaluate(() => setImageInputSupported(false));
  try {
    const picker = page.waitForEvent('filechooser');
    await page.getByTestId('assistant-composer-attach').click();
    await (await picker).setFiles([
      {name: '图表.png', mimeType: 'image/png', buffer: Buffer.from('png')},
      {name: '说明.md', mimeType: '', buffer: Buffer.from('# 图表说明\n指标为 42。\n')}
    ]);
    const input = page.getByTestId('assistant-composer-input');
    await expect(page.getByTestId('assistant-composer-attachments')).toContainText('说明.md');
    await input.fill('结合图表说明分析');
    await input.press('Enter');
    await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('切换到支持图片的模型');
    assert.equal(await page.evaluate(() => sent.length), 0);
    assert.equal(await page.evaluate(() => composerDraft.attachments.length), 2);
    await page.getByRole('button', {name: '移除附件 图表.png', exact: true}).click();
    await expect(input).toHaveValue('结合图表说明分析');
    await input.press('Enter');
    await page.waitForFunction(() => sent.length === 1 && composerDraft.text === '');
    assert.deepEqual(await page.evaluate(() => sent[0].attachments.map(item => [item.kind, item.name])),
      [['document', '说明.md']]);
  } finally { await resetComposer(); }
});

test('invalid selections preserve documents already in the draft and explain recovery', async () => {
  await resetComposer();
  try {
    const select = async files => {
      const picker = page.waitForEvent('filechooser');
      await page.getByTestId('assistant-composer-attach').click();
      await (await picker).setFiles(files);
    };
    await select({name: 'notes.md', mimeType: '', buffer: Buffer.from('# 笔记')});
    await expect(page.getByTestId('assistant-composer-attachments')).toContainText('notes.md');
    const input = page.getByTestId('assistant-composer-input');
    await input.fill('保留这份草稿');
    for (const [files, message] of [
      [[{name: 'empty.txt', mimeType: '', buffer: Buffer.alloc(0)}], '文档为空'],
      [[{name: 'archive.zip', mimeType: 'application/zip', buffer: Buffer.from('zip')}], 'MD、TXT、DOC 和 DOCX'],
      [[{name: 'large.docx', mimeType: '', buffer: Buffer.alloc(5 * 1024 * 1024 + 1)}], '每个文档不能超过 5 MB'],
      [Array.from({length: 4}, (_, index) => ({name: `extra-${index}.txt`, mimeType: '', buffer: Buffer.from('txt')})),
        '最多添加 4 个附件']
    ]) {
      await select(files);
      await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText(message);
      await expect(input).toHaveValue('保留这份草稿');
      assert.deepEqual(await page.evaluate(() => composerDraft.attachments.map(item => item.name)), ['notes.md']);
      assert.equal(await page.evaluate(() => sent.length), 0);
    }
  } finally { await resetComposer(); }
});

test('composer shows draft capacity rejection and preserves other unsent input', async () => {
  await resetComposer();
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('原会话的未发送内容');
  await page.evaluate(() => {fillDraftCapacity(); setComposerThread('capacity-overflow');});
  try {
    await input.fill('本次新增');
    await expect(input).toHaveValue('');
    await expect(page.getByText('草稿容量已满，本次输入未添加。已有内容已保留，请先发送或清空其他会话的草稿。')).toBeVisible();
    await page.evaluate(() => setComposerThread('test'));
    await expect(input).toHaveValue('原会话的未发送内容');
    await page.evaluate(() => releaseDraftCapacity());
    await page.evaluate(() => setComposerThread('capacity-overflow'));
    await input.fill('释放容量后可输入');
    await expect(input).toHaveValue('释放容量后可输入');
  } finally {
    await page.evaluate(() => {
      releaseDraftCapacity();
      setComposerDraft({text: '', attachments: []});
      setComposerThread('test');
    });
  }
});

test('composer waits for an attachment read before sending its complete draft', async () => {
  await resetComposer();
  await page.getByTestId('assistant-composer-input').fill('查看这张图');
  const beforeRead = await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    window.finishImageRead = null;
    Blob.prototype.arrayBuffer = () => new Promise(resolve => {
      window.finishImageRead = () => resolve(new Uint8Array([1, 2, 3]).buffer);
    });
    const transfer = new DataTransfer();
    transfer.items.add(new File(['png'], 'figure.png', {type: 'image/png'}));
    const input = document.querySelector('[data-testid="assistant-composer-input"]');
    input.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: transfer}));
    document.querySelector('[data-testid="assistant-composer-send"]').click();
    Blob.prototype.arrayBuffer = original;
    return sent.length;
  });
  await page.evaluate(() => finishImageRead());
  await page.waitForFunction(() => composerDraft.attachments.length === 1);
  await page.getByTestId('assistant-composer-send').click();
  await page.waitForFunction(() => composerDraft.text === '');
  assert.equal(beforeRead, 0, 'reading an image must synchronously block submission');
  assert.equal(await page.evaluate(() => sent.at(-1).attachments.length), 1);
  await resetComposer();
});

test('composer requires text for an image attachment, matching the run contract', async () => {
  await resetComposer();
  await page.evaluate(() => setComposerDraft({text: '', attachments: [{
    kind: 'image', source: 'drop', name: 'figure.png', mediaType: 'image/png', sizeBytes: 3, data: 'cG5n', previewUrl: null
  }]}));
  await expect(page.getByTestId('assistant-composer-send')).toBeDisabled();
  await resetComposer();
});

test('composer cancels an attachment transition and honors reduced motion after an image read', async () => {
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.evaluate(() => window.mount('never'));
  await resetComposer();
  await page.getByTestId('assistant-composer-input').fill('保留附件草稿');
  await page.evaluate(() => {
    setComposerDraft(current => ({...current, attachments: [{
      kind: 'image', source: 'drop', name: 'figure.png', mediaType: 'image/png', sizeBytes: 3, data: 'cG5n', previewUrl: null
    }]}));
  });
  await expect(page.getByRole('button', {name: '移除附件 figure.png'})).toBeVisible();
  await expect(page.locator('.assistant-attachment-strip')).not.toHaveAttribute('data-list-motion', 'active');
  await page.evaluate(() => {
    const strip = document.querySelector('.assistant-attachment-strip');
    window.attachmentMotionStarts = 0;
    window.attachmentMotionSkips = 0;
    // Hold the scoped API's update callback to cover cancellation before its snapshot is ready.
    strip.startViewTransition = update => {
      window.attachmentMotionStarts++;
      let finish, completeUpdate;
      const finished = new Promise(resolve => {finish = resolve;});
      const updateCallbackDone = new Promise(resolve => {completeUpdate = resolve;});
      return {ready: new Promise(() => {}), finished, updateCallbackDone, skipTransition() {
        window.attachmentMotionSkips++;
        queueMicrotask(() => {update(); completeUpdate(); finish();});
      }};
    };
  });
  try {
    await page.getByRole('button', {name: '移除附件 figure.png'}).click();
    await page.waitForFunction(() => window.attachmentMotionStarts === 1);
    await page.evaluate(() => document.documentElement.setAttribute('data-reduce-motion', 'true'));
    await expect(page.locator('html')).toHaveAttribute('data-motion-reduced', 'true');
    await expect(page.getByTestId('assistant-composer-attachments')).toHaveCount(0);
    assert.equal(await page.evaluate(() => window.attachmentMotionSkips), 1);
    await expect(page.getByTestId('assistant-composer-input')).toHaveValue('保留附件草稿');

    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-reduce-motion');
      const strip = document.querySelector('.assistant-attachment-strip');
      strip.startViewTransition = update => {
        const transition = Element.prototype.startViewTransition.call(strip, update);
        window.reducedAttachmentTransition = transition;
        void transition.ready.then(async () => {
          // The component installs its keyframes in its own ready handler.
          await Promise.resolve();
          window.reducedAttachmentAnimations = strip.getAnimations({subtree: true});
          for (const animation of window.reducedAttachmentAnimations) animation.pause();
        });
        return transition;
      };
    });
    await expect(page.locator('html')).toHaveAttribute('data-motion-reduced', 'false');
    await page.evaluate(() => {
      const original = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = () => new Promise(resolve => {
        window.finishImageRead = () => resolve(new Uint8Array([1, 2, 3]).buffer);
      });
      const transfer = new DataTransfer();
      transfer.items.add(new File(['png'], 'new-figure.png', {type: 'image/png'}));
      document.querySelector('[data-testid="assistant-composer-input"]')
        .dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: transfer}));
      Blob.prototype.arrayBuffer = original;
    });
    await page.emulateMedia({reducedMotion: 'reduce'});
    await expect(page.locator('html')).toHaveAttribute('data-motion-reduced', 'true');
    await page.evaluate(() => window.finishImageRead());
    await expect(page.getByTestId('assistant-composer-attachments')).toContainText('new-figure.png');
    await page.evaluate(async () => {await window.reducedAttachmentTransition.ready;});
    const animations = await page.evaluate(() => window.reducedAttachmentAnimations.map(animation => ({
      duration: animation.effect.getTiming().duration, frames: animation.effect.getKeyframes()
    })));
    assert.ok(animations.length > 0);
    assert.ok(animations.every(animation => animation.duration === 150 && animation.frames.every(frame => frame.transform === undefined)),
      'a file read started before the preference changed must use opacity only');
    await page.evaluate(() => {for (const animation of window.reducedAttachmentAnimations) animation.finish();});
    await expect(page.getByTestId('assistant-composer-input')).toHaveValue('保留附件草稿');
  } finally {
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-reduce-motion');
      delete document.querySelector('.assistant-attachment-strip').startViewTransition;
      window.mount();
    });
    await page.emulateMedia({reducedMotion: 'no-preference'});
    await resetComposer();
  }
});

test('composer serializes overlapping image reads', async () => {
  await resetComposer();
  await page.evaluate(() => {
    window.imageReads = [];
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = () => new Promise(resolve => imageReads.push(() => resolve(new Uint8Array([1]).buffer)));
    const drop = count => {
      const transfer = new DataTransfer();
      for (let i = 0; i < count; i++) transfer.items.add(new File(['png'], 'image-' + i + '.png', {type: 'image/png'}));
      document.querySelector('[data-testid="assistant-composer-input"]').dispatchEvent(
        new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: transfer})
      );
    };
    drop(3); drop(2);
    window.initialReadCount = imageReads.length;
    Blob.prototype.arrayBuffer = original;
    // The first read was deferred. Later files use the restored real reader.
    for (const finish of imageReads) finish();
  });
  await page.waitForFunction(() => composerDraft.attachments.length >= 3);
  assert.equal(await page.evaluate(() => initialReadCount), 1);
  assert.equal(await page.evaluate(() => composerDraft.attachments.length), 3);
  await resetComposer();
});

test('composer checks the current attachment limit after the file read', async () => {
  await resetComposer();
  await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = () => new Promise(resolve => {
      window.finishImageRead = () => resolve(new Uint8Array([1]).buffer);
    });
    const transfer = new DataTransfer();
    transfer.items.add(new File(['png'], 'new-1.png', {type: 'image/png'}));
    transfer.items.add(new File(['png'], 'new-2.png', {type: 'image/png'}));
    document.querySelector('[data-testid="assistant-composer-input"]').dispatchEvent(
      new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: transfer})
    );
    Blob.prototype.arrayBuffer = original;
    setComposerDraft({text: '读取期间的新文字', attachments: Array.from({length: 3}, (_, i) => ({
      kind: 'image', source: 'drop', name: 'existing-' + i + '.png', mediaType: 'image/png',
      sizeBytes: 3, data: 'cG5n', previewUrl: null
    }))});
    finishImageRead();
  });
  await page.waitForFunction(() => composerDraft.attachments.length === 5 ||
    document.querySelector('[data-testid="assistant-composer"] [role="alert"]'));
  assert.equal(await page.evaluate(() => composerDraft.attachments.length), 3);
  assert.equal(await page.getByTestId('assistant-composer-input').inputValue(), '读取期间的新文字');
  await resetComposer();
});

test('composer sends once per event before the parent pending state updates', async () => {
  await resetComposer();
  await page.getByTestId('assistant-composer-input').fill('第一份草稿');
  await page.evaluate(() => {
    window.deferSend = true;
    const send = document.querySelector('[data-testid="assistant-composer-send"]');
    send.click(); send.click();
  });
  const submittedCount = await page.evaluate(() => sent.length);
  await page.evaluate(() => finishSend(true));
  await page.waitForFunction(() => !document.querySelector('[data-testid="assistant-composer-input"]').disabled);
  assert.equal(submittedCount, 1);
  await resetComposer();
});

test('idle composer exposes only Chat and Task', async () => {
  await resetComposer();
  const modes = page.getByTestId('assistant-composer-mode');
  await expect(modes.getByRole('radio')).toHaveText(['对话', '任务']);
  await modes.getByRole('radio', {name:'任务'}).click();
  await expect(modes.getByRole('radio', {name:'任务'})).toHaveAttribute('aria-checked', 'true');
  await modes.getByRole('radio', {name:'对话'}).click();
  await expect(modes.getByRole('radio', {name:'对话'})).toHaveAttribute('aria-checked', 'true');
});

test('composer keeps the submitted action pending across mode changes and preserves a rejected draft', async () => {
  await resetComposer();
  await page.evaluate(() => setRunning(true));
  const input = page.getByTestId('assistant-composer-input');
  const send = page.getByTestId('assistant-composer-send');
  const status = page.getByTestId('assistant-composer-send-status');
  await input.fill('纠正当前任务的草稿');
  const bounds = await send.boundingBox();
  await page.evaluate(() => {
    window.deferSend = true;
    const button = document.querySelector('[data-testid="assistant-composer-send"]');
    button.click(); button.click();
  });
  await expect(send).toHaveText('正在提交纠正…');
  assert.deepEqual(await send.boundingBox(), bounds);
  await expect(send).toHaveAttribute('aria-busy', 'true');
  await expect(send).toBeDisabled();
  await page.evaluate(() => {setRunning(false); setReplyMode(true); setSending(true);});
  await expect(send).toHaveText('正在提交纠正…');
  await expect(status).toHaveText('正在提交纠正…');
  await page.evaluate(() => document.querySelector('[data-testid="assistant-composer-send"]').click());
  assert.equal(await page.evaluate(() => sent.length), 1);
  assert.equal(await page.evaluate(() => sent[0].runInputKind), 'steer');
  await page.evaluate(async () => {
    finishSend(false);
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
  await expect(send).toHaveText('正在提交纠正…');
  await page.evaluate(() => setSending(false));
  await expect(send).toHaveText('回复');
  await expect(input).toBeEnabled();
  await expect(input).toHaveValue('纠正当前任务的草稿');
  await expect(status).toHaveCount(0);
  await resetComposer();
});

test('composer preserves a new handoff while the send is pending', async () => {
  await resetComposer();
  await page.getByTestId('assistant-composer-input').fill('第一份草稿');
  await page.evaluate(() => {window.deferSend = true;});
  await page.getByTestId('assistant-composer-send').click();
  await page.evaluate(() => setComposerSeed({text: '下一份待整理内容', nonce: 1001}));
  await expect(page.getByTestId('assistant-composer-input')).toHaveValue('下一份待整理内容');
  await page.evaluate(() => finishSend(true));
  await page.waitForFunction(() => !document.querySelector('[data-testid="assistant-composer-input"]').disabled);
  assert.equal(await page.getByTestId('assistant-composer-input').inputValue(), '下一份待整理内容');
  await resetComposer();
});

test('composer catches a thrown send and preserves the draft for retry', async () => {
  await resetComposer();
  await page.getByTestId('assistant-composer-input').fill('可重试的草稿');
  await page.evaluate(() => {window.sendFailure = '发送连接失败';});
  await page.getByTestId('assistant-composer-send').click();
  await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('发送连接失败');
  await expect(page.getByTestId('assistant-composer-input')).toHaveValue('可重试的草稿');
  await page.evaluate(() => {window.sendFailure = null;});
  await page.getByTestId('assistant-composer-send').click();
  await page.waitForFunction(() => composerDraft.text === '');
  assert.equal(await page.evaluate(() => sent.length), 2);
  await resetComposer();
});

test('composer discards a late attachment read after switching draft scopes', async () => {
  await resetComposer();
  await page.evaluate(() => {
    const original = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = () => new Promise(resolve => {
      window.finishImageRead = () => resolve(new Uint8Array([1]).buffer);
    });
    const transfer = new DataTransfer();
    transfer.items.add(new File(['png'], 'old-thread.png', {type: 'image/png'}));
    document.querySelector('[data-testid="assistant-composer-input"]').dispatchEvent(
      new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: transfer}));
    Blob.prototype.arrayBuffer = original;
    setComposerThread('different-thread');
  });
  await page.getByTestId('assistant-composer-input').fill('新线程内容');
  await page.evaluate(async () => {
    finishImageRead();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  assert.deepEqual(await page.evaluate(() => ({text: composerDraft.text, attachments: composerDraft.attachments})), {
    text: '新线程内容', attachments: []
  });
  await page.evaluate(() => setComposerThread('composer-thread'));
  await resetComposer();
});

test('model picker focuses an enabled choice when the current model is disabled', async () => {
  await resetComposer();
  await page.evaluate(() => {
    const make = (key, enabled) => ({key, label: key, providerId: 'p', providerLabel: '端点', enabled});
    setModelChoices([make('p:disabled', false), make('p:a', true), make('p:b', true)]);
    setModelKey('p:disabled');
  });
  const composer = page.getByTestId('assistant-composer-input').locator('xpath=ancestor::div[@data-testid="assistant-composer"]');
  await composer.getByTestId('assistant-model-settings').click();
  const enabledChoice = page.getByTestId('assistant-model-picker-option-p:a');
  const initiallyFocused = await enabledChoice.evaluate(element => element === document.activeElement);
  await enabledChoice.press('Escape');
  assert.equal(initiallyFocused, true);
  await resetComposer();
});

test('model picker permits one pending change with retry', async () => {
  await resetComposer();
  await page.evaluate(() => {
    const make = key => ({key, label: key, providerId: 'p', providerLabel: '端点', enabled: true});
    setModelChoices([make('p:a'), make('p:b')]);
  });
  const composer = page.getByTestId('assistant-composer');
  await composer.getByTestId('assistant-model-settings').click();
  const enabledChoice = page.getByTestId('assistant-model-picker-option-p:a');
  await page.evaluate(() => {
    document.querySelector('[data-testid="assistant-model-picker-option-p:a"]').click();
    document.querySelector('[data-testid="assistant-model-picker-option-p:b"]').click();
  });
  const pendingCount = await page.evaluate(() => modelSelectCalls.length);
  await expect(enabledChoice).toHaveAttribute('aria-disabled', 'true');
  await enabledChoice.focus();
  await page.evaluate(() => {setModelError('切换失败'); setModelPending(false);});
  await page.getByTestId('assistant-model-picker-error').waitFor();
  await enabledChoice.click();
  const retryCount = await page.evaluate(() => modelSelectCalls.length);
  await page.evaluate(() => {setModelKey('p:a'); setModelError(null); setModelPending(false);});
  await page.getByTestId('assistant-model-picker').waitFor({state: 'detached'});
  assert.equal(pendingCount, 1);
  assert.equal(retryCount, 2);
  await resetComposer();
});

test('built typography keeps the desktop size and weight roles in both appearances', async () => {
  const metrics = () => page.evaluate(() => ['heading', 'meta', 'assistant-composer-input'].map(id => {
    const style = getComputedStyle(document.querySelector('[data-testid="' + id + '"]'));
    return {size: style.fontSize, weight: style.fontWeight};
  }));
  assert.deepEqual(await metrics(), [
    {size: '18px', weight: '600'}, {size: '12px', weight: '500'}, {size: '14px', weight: '400'}
  ]);
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  assert.deepEqual(await metrics(), [
    {size: '18px', weight: '600'}, {size: '12px', weight: '500'}, {size: '14px', weight: '400'}
  ]);
  await page.evaluate(() => document.documentElement.dataset.theme = 'light');
});

test('IME confirmation never sends; next Enter sends, Shift+Enter retains a newline', async () => {
  const input = page.getByTestId('assistant-composer-input');
  await input.fill('中文候选词');
  await input.evaluate(element => {
    element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true}));
    element.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true, data: '词'}));
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
  });
  assert.deepEqual(await page.evaluate(() => window.sent), []);
  assert.equal(await input.inputValue(), '中文候选词');
  await input.press('Enter');
  await page.waitForFunction(() => window.sent.length === 1);
  assert.equal(await page.evaluate(() => window.sent[0].text), '中文候选词');
  await input.fill('第一行');
  await input.press('Shift+Enter');
  await input.press('a');
  assert.equal(await input.inputValue(), '第一行\na');
  assert.equal(await page.evaluate(() => window.sent.length), 1);
  await input.fill(Array.from({length: 30}, (_, i) => '长内容第 ' + i + ' 行').join('\n'));
  const dimensions = await input.evaluate(element => ({height: element.clientHeight, scroll: element.scrollHeight}));
  assert.ok(dimensions.height <= 200 && dimensions.scroll > dimensions.height, JSON.stringify(dimensions));
  await input.fill('');
});

test('running offers text corrections and keeps stop; sending disables draft mutations', async () => {
  await page.evaluate(() => window.setRunning(true));
  await expect(page.getByTestId('assistant-composer-input')).toBeEnabled();
  await expect(page.getByRole('button', {name: '添加附件', exact: true})).toBeDisabled();
  await expect(page.getByTestId('assistant-composer-mode-steer')).toBeEnabled();
  await expect(page.getByTestId('assistant-composer-mode-task')).toHaveCount(0);
  await page.getByTestId('assistant-composer-stop').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('assistant-composer-mode-task')).toBeVisible();
  await page.evaluate(() => {window.setRunning(false); window.setSending(true);});
  await expect(page.getByTestId('assistant-composer-input')).toBeDisabled();
  await expect(page.getByTestId('assistant-composer-mode-task')).toBeDisabled();
  await page.evaluate(() => window.setSending(false));
  await expect(page.getByTestId('assistant-composer-mode-chat')).toBeEnabled();
  await page.getByTestId('assistant-composer-mode-chat').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.getByTestId('assistant-composer-mode-task').getAttribute('aria-checked'), 'true');
  assert.equal(await page.getByTestId('assistant-composer-mode-task').evaluate(el => el === document.activeElement), true);
});

test('running rejects attachments and skill commands without silently dropping either', async () => {
  const input = page.getByTestId('assistant-composer-input');
  const before = await page.evaluate(() => sent.length);
  await page.evaluate(() => {
    setSkills([{id: 'review', name: 'Review'}]);
    setRunning(true);
  });
  try {
    await input.fill('/review 核对引用');
    await expect(page.getByTestId('assistant-composer-suggestions')).toHaveCount(0);
    await input.press('Enter');
    await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('请移除附件和技能命令');
    await expect(input).toHaveValue('/review 核对引用');
    await input.fill('核对引用');
    await input.evaluate(element => {
      const data = new DataTransfer();
      data.items.add(new File(['test'], 'running.png', {type: 'image/png'}));
      element.dispatchEvent(new ClipboardEvent('paste', {bubbles: true, cancelable: true, clipboardData: data}));
    });
    await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('运行中仅接受文本补充');
    assert.equal(await page.evaluate(() => composerDraft.attachments.length), 0);
    await page.evaluate(() => setComposerDraft({text: '核对引用', attachments: [{
      kind: 'image', source: 'drop', name: 'pending.png', mediaType: 'image/png', sizeBytes: 3, data: 'cG5n', previewUrl: null
    }]}));
    await input.press('Enter');
    await expect(page.getByTestId('assistant-composer').getByRole('alert')).toContainText('请移除附件和技能命令');
    assert.equal(await page.evaluate(() => composerDraft.attachments.length), 1);
    assert.equal(await page.evaluate(() => sent.length), before);
  } finally {
    await page.evaluate(() => {setRunning(false); setSkills([]); setComposerDraft({text: '', attachments: []});});
    await input.fill('');
  }
});

test('slash skill navigation reaches and reveals every result beyond the first six', async () => {
  const skills = Array.from({length: 12}, (_, index) => ({id: `review-${index + 1}`, name: `Review ${index + 1}`}));
  const input = page.getByTestId('assistant-composer-input');
  const list = page.getByRole('listbox', {name: '可用技能'});
  const selected = list.getByRole('option', {selected: true});
  const expectSelectedVisible = async id => {
    await expect(selected).toHaveAttribute('data-testid', `assistant-skill-suggestion-${id}`);
    const bounds = await selected.evaluate(element => {
      const row = element.getBoundingClientRect();
      const list = element.closest('[role="listbox"]');
      const box = list.getBoundingClientRect();
      return {rowTop: row.top, rowBottom: row.bottom, listTop: box.top, listBottom: box.bottom,
        scrollTop: list.scrollTop, clientHeight: list.clientHeight, clientTop: list.clientTop};
    });
    assert.ok(bounds.rowTop >= bounds.listTop && bounds.rowBottom <= bounds.listBottom,
      `${id} must scroll fully into the skill list viewport: ${JSON.stringify(bounds)}`);
    await expect(input).toBeFocused();
  };
  try {
    await page.evaluate(skills => window.setSkills(skills), skills);
    await input.fill('/');
    await expectSelectedVisible('review-1');
    for (let index = 0; index < 6; index++) await input.press('ArrowDown');
    await expectSelectedVisible('review-7');
    await expect(list.getByRole('option')).toHaveCount(12);
    assert.ok(await list.evaluate(element => element.scrollHeight > element.clientHeight), 'list must scroll without growing to fit every skill');
    assert.ok(await list.evaluate(element => element.scrollTop > 0), 'keyboard selection must scroll the list');
    for (let index = 0; index < 5; index++) await input.press('ArrowDown');
    await expectSelectedVisible('review-12');
    await input.press('ArrowDown');
    await expectSelectedVisible('review-1');
    await input.press('ArrowUp');
    await expectSelectedVisible('review-12');
    await input.press('ArrowUp');
    await expectSelectedVisible('review-11');
    await input.press('ArrowDown');
    await input.press('Enter');
    await expect(input).toHaveValue('/review-12 ');
    await expect(list).toHaveCount(0);
    const sentBefore = await page.evaluate(() => window.sent.length);
    await input.pressSequentially('Check this draft');
    await input.press('Enter');
    await expect.poll(() => page.evaluate(() => window.sent.length)).toBe(sentBefore + 1);
    assert.deepEqual(await page.evaluate(() => window.sent.at(-1)), {
      text: 'Check this draft', attachments: [], explicitSkillIds: ['review-12']
    });
  } finally {
    await page.evaluate(() => window.setSkills([]));
    await input.fill('');
  }
});

test('slash skill filtering resets selection and scrolling, with dismissal and mouse access', async () => {
  const skills = Array.from({length: 12}, (_, index) => ({id: `review-${index + 1}`, name: `Review ${index + 1}`}));
  const input = page.getByTestId('assistant-composer-input');
  const list = page.getByRole('listbox', {name: '可用技能'});
  try {
    await page.evaluate(skills => window.setSkills(skills), skills);
    await input.fill('/');
    await input.press('ArrowUp');
    await expect(list.getByRole('option', {selected: true})).toContainText('/review-12');
    await input.pressSequentially('review-1');
    await expect(list.getByRole('option')).toHaveCount(4);
    await expect(list.getByRole('option', {selected: true})).toHaveAttribute('data-testid', 'assistant-skill-suggestion-review-1');
    assert.equal(await list.evaluate(element => element.scrollTop), 0);
    await input.fill('/missing');
    await expect(list).toHaveCount(0);
    assert.equal(await input.getAttribute('aria-activedescendant'), null);
    await input.fill('/');
    await expect(list.getByRole('option')).toHaveCount(12);
    await input.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(input).toHaveValue('/');
    await input.pressSequentially('review-');
    await expect(list.getByRole('option')).toHaveCount(12);
    await list.hover();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await page.getByTestId('assistant-skill-suggestion-review-12').click();
    await expect(input).toHaveValue('/review-12 ');
    await expect(input).toBeFocused();
  } finally {
    await page.evaluate(() => window.setSkills([]));
    await input.fill('');
  }
});

test('resize coalesces pointer bursts and flushes the final width on release', async () => {
  const divider = page.getByTestId('divider');
  const box = await divider.boundingBox();
  const startX = box.x + box.width / 2;
  await page.mouse.move(startX, box.y + box.height / 2);
  await page.mouse.down();
  const burst = await page.evaluate(async startX => {
    const before = window.resizeCalls;
    for (let offset = 1; offset <= 40; offset++) {
      window.dispatchEvent(new PointerEvent('pointermove', {pointerId: 1, clientX: startX + offset}));
    }
    const immediate = window.resizeCalls - before;
    await new Promise(requestAnimationFrame);
    return {immediate, afterFrame: window.resizeCalls - before};
  }, startX);
  assert.deepEqual(burst, {immediate: 0, afterFrame: 1});
  await expect(divider).toHaveAttribute('aria-valuenow', '280');
  const release = await page.evaluate(async startX => {
    const before = window.resizeCalls;
    window.dispatchEvent(new PointerEvent('pointermove', {pointerId: 1, clientX: startX + 73}));
    window.dispatchEvent(new PointerEvent('pointerup', {pointerId: 1}));
    const immediate = window.resizeCalls - before;
    await new Promise(requestAnimationFrame);
    return {immediate, afterFrame: window.resizeCalls - before};
  }, startX);
  await page.mouse.up();
  assert.deepEqual(release, {immediate: 1, afterFrame: 1});
  await expect(divider).toHaveAttribute('aria-valuenow', '313');
  await divider.press('Home');
});

test('resize cancels clamped overshoot, handles pointer cancellation, keyboard and unmount', async () => {
  const divider = page.getByTestId('divider');
  const drag = async () => {
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 350, box.y + box.height / 2);
    await page.waitForFunction(() => window.dragging === true);
  };
  await drag();
  await expect(divider).toHaveAttribute('aria-valuenow', '360');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.equal(await divider.getAttribute('aria-valuenow'), '240', 'cancel restores original width, not clamped delta');
  await drag();
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', {pointerId: 1})));
  await page.mouse.up();
  assert.equal(await divider.getAttribute('aria-valuenow'), '240');
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await divider.getAttribute('aria-valuenow'), '248');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.equal(await divider.getAttribute('aria-valuenow'), '216');
  await page.keyboard.press('Home');
  assert.equal(await divider.getAttribute('aria-valuenow'), '240');
  await drag();
  await page.evaluate(() => window.setDivider(false));
  await divider.waitFor({state: 'detached'});
  const calls = await page.evaluate(() => window.resizeCalls);
  await page.mouse.move(700, 120);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.resizeCalls), calls, 'unmounted divider removes global listeners');
  assert.equal(await page.evaluate(() => window.dragging), false);
});

test('Escape closes the model popover before its enclosing drawer, including an empty list', async () => {
  await page.evaluate(() => window.setDrawerOpen(true));
  const drawer = page.getByTestId('interaction-drawer-panel');
  await drawer.waitFor();
  const trigger = drawer.getByTestId('assistant-model-settings');
  await trigger.click();
  await drawer.getByTestId('assistant-model-picker').waitFor();
  await page.keyboard.press('Escape');
  await drawer.getByTestId('assistant-model-picker').waitFor({state: 'detached'});
  await expect(drawer).toBeVisible();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Escape');
  await drawer.waitFor({state: 'detached'});
});

for (const reducedMotion of ['always', 'never']) {
test(`remote model dialog above settings receives pointer, focus and Escape without losing the parent draft (${reducedMotion})`, async () => {
  await page.evaluate(mode => window.mount(mode), reducedMotion);
  await page.evaluate(() => window.setSettingsOpen(true));
  const settings = page.getByTestId('nested-settings-panel');
  await settings.waitFor();
  await page.getByTestId('open-remote').click();
  const remote = page.getByTestId('nested-remote-panel');
  await remote.waitFor();
  await page.getByTestId('nested-remote-fetch').click();
  await page.getByTestId('nested-remote-option-test-model').waitFor();
  assert.equal(await page.evaluate(() => window.remoteFetches), 1);
  await page.getByTestId('nested-remote-option-test-model').click();
  await expect(page.getByTestId('nested-remote-confirm')).toBeEnabled();
  await page.getByTestId('nested-remote-confirm').focus();
  await page.keyboard.press('Tab');
  assert.equal(await remote.evaluate(el => el.contains(document.activeElement)), true);
  await page.keyboard.press('Escape');
  const discard = page.getByTestId('nested-remote-discard-panel');
  await discard.waitFor();
  await page.getByTestId('nested-remote-discard-cancel').click();
  await discard.waitFor({state: 'detached'});
  await expect(page.getByTestId('nested-remote-option-test-model')).toBeChecked();
  await page.keyboard.press('Escape');
  await page.getByTestId('nested-remote-discard-confirm').click();
  await remote.waitFor({state: 'detached'});
  await expect(settings).toBeVisible();
  await expect(page.getByTestId('open-remote')).toBeFocused();
  assert.equal(await page.getByTestId('parent-draft').inputValue(), '保留草稿');
  await page.keyboard.press('Escape');
  await settings.waitFor({state: 'detached'});
  await page.evaluate(() => window.mount());
});
}

test('model popover stays inside the minimum assistant column', async () => {
  const composer = page.getByTestId('assistant-composer');
  await composer.evaluate(element => {element.parentElement.style.width = '280px';});
  try {
    await composer.getByTestId('assistant-model-settings').click();
    const menu = page.getByTestId('assistant-model-picker');
    await menu.waitFor();
    const columnBounds = await composer.boundingBox();
    const menuBounds = await menu.boundingBox();
    assert.ok(menuBounds.x >= columnBounds.x && menuBounds.x + menuBounds.width <= columnBounds.x + columnBounds.width,
      `model menu ${JSON.stringify(menuBounds)} exceeds assistant column ${JSON.stringify(columnBounds)}`);
  } finally {
    await page.keyboard.press('Escape');
    await composer.evaluate(element => {element.parentElement.style.width = '360px';});
  }
});

test('model popover preserves its shadow gutter at the right window edge in both themes', async () => {
  const composer = page.getByTestId('assistant-composer');
  const original = await composer.evaluate(element => ({
    parent: element.parentElement.getAttribute('style'), theme: document.documentElement.dataset.theme
  }));
  try {
    await composer.evaluate(element => {
      Object.assign(element.parentElement.style, {position: 'fixed', right: '0', bottom: '20px', width: '280px'});
    });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => {document.documentElement.dataset.theme = theme;}, theme);
      await composer.getByTestId('assistant-model-settings').click();
      const menu = page.getByTestId('assistant-model-picker');
      await menu.waitFor();
      const bounds = await menu.boundingBox();
      const column = await composer.boundingBox();
      const gutter = await menu.evaluate(element => Number.parseFloat(getComputedStyle(element).getPropertyValue('--shadow-popover-gutter')));
      const viewport = await page.evaluate(() => innerWidth);
      assert.ok(bounds.x >= column.x && bounds.x + bounds.width <= column.x + column.width,
        `${theme}: menu ${JSON.stringify(bounds)} outside column ${JSON.stringify(column)}`);
      assert.ok(bounds.x + bounds.width <= viewport - gutter + 1, `${theme}: shadow gutter ${gutter}, bounds ${JSON.stringify(bounds)}, viewport ${viewport}`);
      await page.keyboard.press('Escape');
    }
  } finally {
    await page.keyboard.press('Escape');
    await composer.evaluate((element, original) => {
      element.parentElement.setAttribute('style', original.parent ?? '');
      if (original.theme) document.documentElement.dataset.theme = original.theme;
      else delete document.documentElement.dataset.theme;
    }, original);
  }
});

test('modal keyboard navigation includes native disclosure and editing controls and skips unavailable controls', async () => {
  await page.getByTestId('open-focus-dialog').click();
  const panel = page.getByTestId('focus-dialog-panel');
  const close = page.getByTestId('focus-dialog-close');
  try {
    await panel.waitFor();
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('focus-first')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('focus-summary')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('focus-editor')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('focus-editor')).toBeFocused();
  } finally {
    await page.keyboard.press('Escape');
    await panel.waitFor({state: 'detached'});
  }
});

test('modal initial focus stays in its panel when the preferred element belongs to the background', async () => {
  const opener = page.getByTestId('open-focus-dialog');
  await opener.click();
  const panel = page.getByTestId('focus-dialog-panel');
  try {
    await panel.waitFor();
    await panel.evaluate(element => window.focusDialogInitialElement(element, document.querySelector('[data-testid="open-focus-dialog"]')));
    assert.equal(await panel.evaluate(element => element.contains(document.activeElement)), true,
      'an out-of-panel preferred element cannot take initial focus');
  } finally {
    await page.keyboard.press('Escape');
    await panel.waitFor({state: 'detached'});
  }
});

test('modal closing preserves the opener list scroll position', async () => {
  const opener = page.getByTestId('open-focus-dialog');
  await opener.click();
  const panel = page.getByTestId('focus-dialog-panel');
  await panel.waitFor();
  await page.getByTestId('opener-scroll').evaluate(element => {element.scrollTop = 0;});
  await page.keyboard.press('Escape');
  await panel.waitFor({state: 'detached'});
  await expect(opener).toBeFocused();
  assert.equal(await page.getByTestId('opener-scroll').evaluate(element => element.scrollTop), 0,
    'returning focus does not scroll the underlying list');
});

test('modal exit isolates its retained subtree and reopening cancels late focus restoration', async () => {
  await page.emulateMedia({reducedMotion: 'no-preference'});
  await page.evaluate(() => window.mount('never'));
  const opener = page.getByTestId('open-focus-dialog');
  const overlay = page.getByTestId('focus-dialog');
  await opener.click();
  await page.getByTestId('focus-first').focus();
  const closing = await overlay.evaluate(async element => {
    window.retainedOverlay = element;
    window.setFocusDialogOpen(false);
    await new Promise(requestAnimationFrame);
    return {present: element.dataset.present, inert: element.inert, hidden: element.getAttribute('aria-hidden'),
      pointerEvents: getComputedStyle(element).pointerEvents, connected: element.isConnected,
      rootHidden: document.getElementById('root')?.getAttribute('aria-hidden') ?? null};
  });
  assert.deepEqual(closing, {present: 'false', inert: true, hidden: 'true', pointerEvents: 'none', connected: true, rootHidden: null});
  await expect(opener).toBeFocused();
  await page.waitForTimeout(50);
  await opener.click();
  await expect(overlay).toHaveAttribute('data-present', 'true');
  assert.equal(await page.evaluate(() => window.focusOpenCalls), 2,
    'the opener remains interactive while the previous overlay animates out');
  assert.equal(await overlay.evaluate(element => !element.inert), true);
  await page.getByTestId('focus-first').focus();
  await page.waitForTimeout(210);
  await expect(page.getByTestId('focus-first')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
  await overlay.waitFor({state: 'detached'});
  assert.equal(await page.evaluate(() => window.focusCloseCalls), 1);
  assert.equal(await page.evaluate(() => window.focusActionCalls), 0);
  await page.evaluate(() => window.mount());
});

test('search clear button keeps native Enter behavior without opening a result', async () => {
  await page.evaluate(() => {window.searchOpened = []; window.setSearchQuery('result'); window.setSearchOpen(true);});
  const panel = page.getByTestId('search-palette-panel');
  try {
    await panel.getByRole('button', {name: '清空', exact: true}).focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('search-palette-input')).toHaveValue('');
    assert.deepEqual(await page.evaluate(() => window.searchOpened), []);
  } finally {
    await page.evaluate(() => window.setSearchOpen(false));
    await panel.waitFor({state: 'detached'});
  }
});

test('search ignores CJK confirmation and never activates hidden results for an empty query', async () => {
  await page.evaluate(() => {window.searchOpened = []; window.setSearchQuery('result'); window.setSearchOpen(true);});
  const panel = page.getByTestId('search-palette-panel');
  const input = page.getByTestId('search-palette-input');
  try {
    await input.evaluate(element => {
      element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true}));
      element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', isComposing: true, bubbles: true}));
      element.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true, data: '词'}));
      element.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
    });
    assert.deepEqual(await page.evaluate(() => window.searchOpened), []);
    await expect(panel).toBeVisible();
    await input.fill('  ');
    await input.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.searchOpened), []);
    await expect(panel).toBeVisible();
    await input.fill('result');
    await input.press('Enter');
    await expect.poll(() => page.evaluate(() => window.searchOpened)).toEqual([1]);
    await panel.waitFor({state: 'detached'});
  } finally {
    await page.evaluate(() => window.setSearchOpen(false));
    await panel.waitFor({state: 'detached'});
  }
});

test('search keyboard selection scrolls into view, resets after filtering and retains input focus', async () => {
  await page.evaluate(() => {window.searchOpened = []; window.setSearchQuery('result'); window.setSearchOpen(true);});
  const panel = page.getByTestId('search-palette-panel');
  const input = page.getByTestId('search-palette-input');
  try {
    for (let index = 0; index < 16; index++) await input.press('ArrowDown');
    const selected = panel.getByRole('option', {selected: true});
    await expect(selected).toHaveAttribute('data-testid', 'search-item-result-17');
    const bounds = await selected.evaluate(element => {
      const row = element.getBoundingClientRect();
      const list = element.closest('[role="listbox"]').getBoundingClientRect();
      return {top: row.top, bottom: row.bottom, listTop: list.top, listBottom: list.bottom};
    });
    assert.ok(bounds.top >= bounds.listTop && bounds.bottom <= bounds.listBottom, JSON.stringify(bounds));
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('aria-activedescendant', await selected.getAttribute('id'));
    await input.fill('result-2');
    await expect(selected).toHaveAttribute('data-testid', 'search-item-result-2');
    await input.press('ArrowUp');
    await expect(selected).toHaveAttribute('data-testid', 'search-item-result-24');
    await input.press('ArrowDown');
    await expect(selected).toHaveAttribute('data-testid', 'search-item-result-2');
  } finally {
    await page.evaluate(() => window.setSearchOpen(false));
    await panel.waitFor({state: 'detached'});
  }
});

test('canvas view buttons retain native focus and do not intercept action-button keys', async () => {
  const library = page.getByTestId('canvas-view-library');
  const knowledge = page.getByTestId('canvas-view-knowledge');
  await library.focus();
  await page.keyboard.press('ArrowRight');
  await expect(library).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('End');
  await expect(library).toBeFocused();
  await expect(library).toHaveAttribute('aria-current', 'page');
  await knowledge.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(knowledge).toBeFocused();
  await expect(knowledge).not.toHaveAttribute('aria-current', 'page');
  await page.getByTestId('canvas-action').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('canvas-action')).toBeFocused();
  await expect(library).toHaveAttribute('aria-current', 'page');
});

test('selected workspace suggests an editable project name and still requires a research goal', async () => {
  await page.evaluate(() => {
    window.projectSubmissions = []; window.setProjectPending(false); window.setProjectOpen(true);
  });
  const panel = page.getByTestId('portal-create-dialog-panel');
  try {
    await expect(page.getByTestId('project-form-title')).toHaveValue('');
    await page.getByTestId('project-form-pick-workspace').click();
    await expect(page.getByTestId('project-form-workspace')).toHaveAttribute('title', '/research/workspace');
    await expect(page.getByTestId('project-form-title')).toHaveValue('workspace');
    await page.getByTestId('project-form-submit').click();
    await expect(page.getByTestId('project-form-description-error')).toBeVisible();
    assert.equal(await page.evaluate(() => window.projectSubmissions.length), 0);

    await page.getByTestId('project-form-title').fill('我的研究项目');
    await page.evaluate(() => {window.deferWorkspacePick = true;});
    await page.getByTestId('project-form-pick-workspace').click();
    await expect.poll(() => page.evaluate(() => typeof window.finishWorkspacePick)).toBe('function');
    await page.evaluate(() => window.finishWorkspacePick({status: 'picked', path: '/research/another-workspace'}));
    await expect(page.getByTestId('project-form-workspace')).toHaveAttribute('title', '/research/another-workspace');
    await expect(page.getByTestId('project-form-title')).toHaveValue('我的研究项目');
  } finally {
    await page.evaluate(() => {window.deferWorkspacePick = false; window.setProjectOpen(false);});
    await panel.waitFor({state: 'detached'});
  }
});

test('project save freezes submitted fields and closing until the request settles', async () => {
  await page.evaluate(() => {
    window.projectSubmissions = []; window.projectCancels = 0;
    window.setProjectPending(false); window.setProjectOpen(true);
  });
  const panel = page.getByTestId('portal-create-dialog-panel');
  try {
    await page.getByTestId('project-form-title').fill('研究项目');
    await page.getByTestId('project-form-description').fill('研究目标');
    await page.getByTestId('project-form-pick-workspace').click();
    await expect(page.getByTestId('project-form-workspace')).toHaveAttribute('title', '/research/workspace');
    await expect(page.getByTestId('project-form-title')).toHaveValue('研究项目');
    await page.getByTestId('project-form-submit').click();
    await expect(page.getByTestId('project-form-title')).toBeDisabled();
    await expect(page.getByTestId('project-form-description')).toBeDisabled();
    await expect(page.getByTestId('project-form-language-en')).toBeDisabled();
    await expect(page.getByTestId('project-form-pick-workspace')).toBeDisabled();
    await expect(page.getByTestId('project-form-cancel')).toBeDisabled();
    await expect(page.getByTestId('portal-create-dialog-close')).toBeDisabled();
    await expect(page.getByTestId('project-form-submit')).toHaveAttribute('aria-busy', 'true');
    await panel.locator('form').evaluate(form => form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})));
    assert.equal(await page.evaluate(() => window.projectSubmissions.length), 1);
    await page.keyboard.press('Escape');
    await expect(panel).toBeVisible();
    assert.equal(await page.evaluate(() => window.projectCancels), 0);
    await page.evaluate(() => window.setProjectPending(false));
    await expect(page.getByTestId('project-form-title')).toBeEnabled();
    await page.getByTestId('portal-create-dialog-scrim').click({ position: { x: 4, y: 4 } });
    await expect(page.getByTestId('project-form-discard-panel')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('project-form-discard-cancel')).toBeFocused();
    await page.getByTestId('project-form-discard-cancel').click();
    await expect(page.getByTestId('project-form-title')).toHaveValue('研究项目');
    await page.getByTestId('project-form-cancel').click();
    await page.getByTestId('project-form-discard-confirm').click();
    await panel.waitFor({state: 'detached'});
    assert.equal(await page.evaluate(() => window.projectCancels), 1);
  } finally {
    await page.evaluate(() => {window.setProjectPending(false); window.setProjectOpen(false);});
    await panel.waitFor({state: 'detached'});
  }
});

test('project language uses radio keyboard navigation and a stale native selection cannot enter a new draft', async () => {
  await page.evaluate(() => {window.setProjectPending(false); window.setProjectOpen(true); window.deferWorkspacePick = true;});
  const panel = page.getByTestId('portal-create-dialog-panel');
  try {
    await page.getByTestId('project-form-language-zh').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('project-form-language-en')).toBeFocused();
    await expect(page.getByTestId('project-form-language-en')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('project-form-pick-workspace').click();
    await expect.poll(() => page.evaluate(() => typeof window.finishWorkspacePick)).toBe('function');
    // A project navigation can unmount/close the owner even while a native panel is pending.
    await page.evaluate(() => window.setProjectOpen(false));
    await panel.waitFor({state: 'detached'});
    await page.evaluate(() => window.setProjectOpen(true));
    await panel.waitFor();
    await page.evaluate(() => {window.finishWorkspacePick({status: 'picked', path: '/stale/workspace'});});
    await expect(page.getByTestId('project-form-workspace')).toHaveAttribute('title', '');
    await expect(page.getByTestId('project-form-title')).toHaveValue('');
    await expect(page.getByTestId('project-form-pick-workspace')).toBeEnabled();
  } finally {
    await page.evaluate(() => {window.deferWorkspacePick = false; window.setProjectOpen(false);});
    await panel.waitFor({state: 'detached'});
  }
});

test('tool details defer payload work until keyboard expansion and reuse unchanged data', async () => {
  await page.evaluate(() => window.renderTool('paper.pdf'));
  const details = page.getByTestId('assistant-activity-tool');
  const summary = page.getByTestId('assistant-activity-tool-summary');
  const body = page.getByTestId('assistant-tool-body');
  await expect(body).toHaveCount(0);
  await page.evaluate(() => window.renderTool());
  assert.equal(await page.evaluate(() => window.toolSerializations), 0);

  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('open', '');
  await expect(body).toContainText('paper.pdf');
  await page.evaluate(() => window.renderTool());
  assert.equal(await page.evaluate(() => window.toolSerializations), 1);

  await page.keyboard.press('Enter');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(body).toHaveCount(1);
  await page.evaluate(() => window.renderTool('updated.pdf'));
  await page.keyboard.press('Enter');
  await expect(body).toContainText('updated.pdf');
  assert.equal(await page.evaluate(() => window.toolSerializations), 2);
  await expect(summary).toBeFocused();

  await page.emulateMedia({reducedMotion: 'reduce'});
  const reducedTransition = await details.evaluate(element => {
    const style = getComputedStyle(element, '::details-content');
    return {duration: style.transitionDuration, properties: style.transitionProperty};
  });
  assert.ok(reducedTransition.duration.split(',').every(value => parseFloat(value) === 0.15), JSON.stringify(reducedTransition));
  assert.deepEqual(reducedTransition.properties.split(',').map(value => value.trim()), ['opacity', 'display', 'overlay']);
});
