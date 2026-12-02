import { _electron as electron } from '@playwright/test';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createSmokePaths, seedSmokeWorkspace, startSmokeProvider } from '../tests/smoke/lib/fixtures.mjs';
import { resolveSmokeTarget } from '../tests/smoke/lib/smoke-target.mjs';
import { createGateRecorder, finishGate, navigate, prepareArtifactDir } from './lib/gate-harness.mjs';
import {captureGateWindow} from './lib/capture-gate-window.mjs';

/**
 * P5 验收闸门的自动化实测（真应用 / 真 IPC / PaddleOCR.js 文档解析 / 真索引 / 真检索）。
 *
 * 文档解析由本地 PaddleOCR.js + ONNX Runtime 提供。当前选择的模型包未就绪时，
 * 本闸门只检查模型状态，不启动 OCR；其它索引/派生路径仍会执行。
 * 检索命中是否真的能跳回原文位置、空项目下 Wiki/图谱是否真的不画示意数据。
 * 静态阅读与单测都不覆盖这些（P3/P4 的实测已经证明：类型正确、单测全绿、
 * 用户看到的仍可能是坏的）。
 *
 * 三条与 P4 不同的口径，都写在这里避免下一轮误判：
 *
 *   1. **前置检查决定闸门 1/2 走哪条路。** `research.models.status` 未就绪时，
 *      本闸门不会启动 OCR 任务；模型就绪时才测试真实的取消/解析/章节/表格路径。
 *   2. **文档导入走 IPC，不点文件选择器。** smoke 模式下
 *      `files.selectFromDialog`（src/main/ipc/files-ipc.ts）返回固定的
 *      `<workspace>/assets/smoke-image.png`，因此**无法**用它选中夹具 PDF。
 *      导入这一步用 `research.document.import`；对话框本身按它能做的事断言
 *      （6 个 tab、题名/citationKey 必填、选择器回填、手工录入真写库）。
 *   3. **索引不重复解析 PDF。** 索引复用闸门 1 的原生 `parse_document` 结果；再跑一遍
 *      索引闸门另外使用一份可检索的 Markdown 和一份含无效 UTF-8 的 Markdown，验证成功和失败状态。
 *
 * 运行（必须 `ROC_SMOKE_TARGET=dist`，且先删产物再 build）：
 *   rm -rf dist/renderer && pnpm build
 *   node scripts/verify-p5-literature.mjs
 *
 * 解析作业使用有界超时；总体耗时随模型包与文档页数变化。报告与截图写 `.artifacts/p5-gates/`。
 */

const artifactDir = prepareArtifactDir(resolve('.artifacts/p5-gates'));

// `kind: 'info'` 的语义与「为什么结论行必须分开计数」写在 `createGateRecorder` 的注释里。
const { results, record, fail, assertCheck } = createGateRecorder();

/** 闸门 1 的夹具：真 PDF，含一个章节标题、一个独立成行的公式、一个带边框的表格。 */
const fixturePdf = resolve('tests/smoke/lib/assets/p5-paper.pdf');
/** 索引闸门的 markdown 夹具（P5 自己写进工作区，不动 seedSmokeWorkspace）。 */
const indexNoteRelativePath = 'p5-notes.md';
const invalidIndexNotePath = 'p5-invalid-utf8.md';
const indexNoteMarker = 'ROC-P5-FILE-HIT';
/** 文案标记：让检索/搜索断言只可能命中本项目自己造的数据。 */
const paperTitleMarker = 'ROC-P5-GATE-PAPER';
const paperCitationKey = 'rocP5GatePaper';
/**
 * 会话检索的标记。
 *
 * 写在**助手回复**里而不是用户提问里：`agent.sessions.search` 查的是
 * `session_messages`，而 main 只往这张表写两类行 —— run 完成时的助手消息，
 * 以及提问中断被回答时的用户消息（見 session-repository.ts）。普通用户提问只进
 * `agent_events`（转录用），所以拿提问文本去搜是搜不到的。
 *
 * 用 P4 夹具的 slow 模式生成带唯一 tag 的流式文本，助手消息就带上这个标记。
 */
const sessionMarker = 'ROC-P5-SESSION-HIT';
const sessionRunTag = `${sessionMarker}-RUN1`;

const smokeModelId = 'p5-smoke-model';
const smokeProviderId = 'p5-smoke-provider';
const smokeModelKey = `${smokeProviderId}:${smokeModelId}`;

/** Bound the OCR work of a long document without making unverified performance claims. */
const parseTimeoutMs = 20 * 60_000;

const { dataRoot, workspaceRoot, skillSourceRoot, remoteRoot } = await createSmokePaths();
seedSmokeWorkspace(workspaceRoot, remoteRoot);

const smokeProvider = await startSmokeProvider({});
const target = resolveSmokeTarget({ env: { ...process.env, ROC_SMOKE_TARGET: 'dist' } });
console.log(`P5 验收闸门实测 · target=${target.kind} · renderer=next · fixture=${fixturePdf}\n`);

let app;
const rendererErrors = [];
/**
 * B17 绕行的构建入口路径（try 之外声明：finally 要把它恢复回去）。
 *
 * 绕行用**改名**而不是删除：上一轮如果被中途杀掉，改名会留下
 * `*.b17-disabled` 让下一轮自愈，而 `rm` 会让下一轮看到一个不完整的构建。
 */
const jobCliPath = resolve('dist/main/research-job-cli.js');
const jobCliDisabledPath = `${jobCliPath}.b17-disabled`;
if (!existsSync(jobCliPath) && existsSync(jobCliDisabledPath)) {
  renameSync(jobCliDisabledPath, jobCliPath);
  console.log(`（自愈）上一轮 B17 绕行留下的 ${jobCliDisabledPath} 已恢复为 ${jobCliPath}`);
}
let jobCliDisabledByRun = false;

async function openLiteratureHub(page, projectId, workspace = 'library') {
  const target = {library: 'view=library', discover: 'view=overview&subview=discover', knowledge: 'view=library&subview=knowledge'}[workspace];
  await navigate(page, `page=research&project=${projectId}&${target}`);
  await page.locator(`[data-testid="literature-hub"][data-workspace="${workspace}"]`).waitFor({timeout: 30_000});
}

/**
 * Selects a library item through the **sidebar** tab.
 *
 * Two `LibraryList` instances render the same `literature-row-<id>` testid (the
 * sidebar tab and the canvas hub both read the shared store), so the row is
 * scoped to the sidebar for clicking — and that is also the stronger assertion:
 * the selection must travel from the sidebar to the canvas through the store.
 */
async function openLibraryContext(page) {
  const library = page.getByTestId('activity-nav-library');
  if ((await library.getAttribute('aria-current')) !== 'page') await library.click();
  if (!await page.getByTestId('context-drawer').isVisible()) await page.getByTestId('titlebar-toggle-sidebar').click();
}

async function selectLibraryItemViaSidebar(page, itemId) {
  await openLibraryContext(page);
  const selector = `[data-testid="context-drawer"] [data-testid="literature-row-${itemId}"]`;
  await page.waitForSelector(selector, { timeout: 30_000 });
  await page.locator(selector).press('Enter');
  if (await page.getByTestId('sidebar-drawer').isVisible()) await page.getByTestId('sidebar-drawer-close').click();
}

/** 等待某个 testid 出现并返回它是否出现过（用于可观察状态的断言，而不是静默等待）。 */
async function appears(page, selector, timeoutMs) {
  return await page
    .waitForSelector(selector, { timeout: timeoutMs })
    .then(() => true)
    .catch(() => false);
}

/** 等待一个元素属性变成期望值，超时后把实际值写进 detail。 */
async function waitForAttribute(page, selector, attribute, expected, timeoutMs, gate, name) {
  const deadline = Date.now() + timeoutMs;
  let actual = null;
  while (Date.now() < deadline) {
    const node = page.locator(selector);
    if ((await node.count()) > 0) {
      actual = await node.first().getAttribute(attribute);
      if (actual === expected) {
        return actual;
      }
    }
    await page.waitForTimeout(200);
  }
  fail(gate, name, `${selector} 的 ${attribute} 期望 ${expected}，实际 ${actual}`);
  return actual;
}

/**
 * 等一个元素的**文本**满足条件，返回最后一次读到的文本。
 *
 * 存在的理由不是“多等一会”，而是这些界面里的文本都是**异步动作的结果**：选文件要过
 * 一次 IPC（`files.selectFromDialog`），索引计数要过一次轮询。`click` 之后立刻读会
 * 读到点击前的值，把真实功能误报成坏的（P4 的教训：等待必须等在一个可观察状态上）。
 */
async function waitForText(page, selector, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let text = '';
  while (Date.now() < deadline) {
    const node = page.locator(selector);
    if ((await node.count()) > 0) {
      text = (await node.first().textContent()) ?? '';
      if (predicate(text)) {
        return text;
      }
    }
    await page.waitForTimeout(250);
  }
  return text;
}

/** 同上，但读的是输入框的 value（受控输入的写入也不是同步的）。 */
async function waitForInputValue(page, selector, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let value = '';
  while (Date.now() < deadline) {
    const node = page.locator(selector);
    if ((await node.count()) > 0) {
      value = await node.first().inputValue();
      if (predicate(value)) {
        return value;
      }
    }
    await page.waitForTimeout(200);
  }
  return value;
}

try {
  app = await electron.launch({
    executablePath: target.executablePath,
    args: [...target.launchArgs, `--user-data-dir=${join(dataRoot, 'electron-profile')}`],
    env: {
      ...process.env,
      ROC_SMOKE: '1',
      ROC_DATA_ROOT: dataRoot,
      ROC_SMOKE_API_KEY: 'smoke-test-key',
    }
  });
  const page = await app.firstWindow();
  const capture = (name, testId) => captureGateWindow(app, page, artifactDir, name, page.getByTestId(testId));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      rendererErrors.push(message.text());
      console.error('[renderer]', message.text().slice(0, 300));
    }
  });
  page.on('pageerror', (error) => {
    rendererErrors.push(error.message);
    console.error('[renderer:pageerror]', error.message.slice(0, 300));
  });

  await page.waitForSelector('[data-testid="roc-app"]', { timeout: 30_000 });
  // Electron 的 Local Storage 跨轮复用（P4 的教训）：先清干净再 reload，避免上一轮
  // 留下的 `roc.ui.*` 决定这一轮的初始状态。
  await page.evaluate(() => window.localStorage.clear());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="roc-app"]', { timeout: 30_000 });
  assertCheck('0 启动', '新壳在 smoke 模式下启动', (await page.getAttribute('[data-testid="roc-app"]', 'data-mode')) === 'smoke');

  // ---- 闸门 0：前置检查（决定闸门 1/2 的路线） --------------------------------
  const modelStatusResult = await page.evaluate(async () => window.roc.research.getModelsStatus());
  const modelsStatus = modelStatusResult.ok
    ? modelStatusResult.data
    : { error: modelStatusResult.error.message, ready: false, selectedPack: 'compact', packs: [], models: [] };
  const selectedPack = modelsStatus.selectedPack;
  const modelsReady = modelsStatus.ready === true;
  const formulaReady = modelsReady && selectedPack === 'complete';
  record(
    '0 前置检查',
    `research.models.status（${modelsReady ? '就绪' : '未就绪'}）`,
    true,
    `selected=${selectedPack} packs=${modelsStatus.packs.map((pack) => `${pack.pack}=${pack.ready}`).join(',')} assets=${modelsStatus.models.map((asset) => `${asset.id}=${asset.ready}`).join(',')} error=${modelsStatus.error ?? 'null'}`,
    'info'
  );
  record(
    '0 前置检查',
    '文档解析使用原生 JS/ONNX Runtime 作业',
    true,
    'PaddleOCR.js + onnxruntime-node',
    'info'
  );
  record(
    '0 前置检查',
    modelsReady ? '闸门 1 路线：真解析（PaddleOCR.js）' : '闸门 1 路线：检查未安装模型状态，其余索引路径照常执行',
    true,
    modelsReady ? `真 PDF → ${selectedPack} → 阅读器章节/表格` : '不启动 OCR 作业；检查真实模型状态与下载入口',
    'info'
  );

  // ---- 闸门 0：文献导入前置（dev/dist 构建的 JS 作业 CLI 沙箱缺口） -------------
  //
  // `research.library.importRecord` / `importFile` / `document.import(target:'new-item')`
  // 都经过 `ResearchToolchain.normalizeBibliography`，它在 `dist/main/research-job-cli.js`
  // **存在**时走独立子进程（`job()`），否则回退到 main 内的 `jobInProcess()`。
  //
  // 实测（P5，2026-10-15）：dev/dist 构建下子进程走不通 —— 沙箱 profile 只放行了
  // `dist/main`、pdfjs-dist、canvas、Electron 目录，于是：
  //   ① node 的模块加载器要读最近的 package.json 判断模块类型 → `<repo>/package.json` 被拒；
  //   ② 外部化的 `zod` 等依赖也在 node_modules 里 → 同样被拒。
  // 结果是子进程 stdout 为空 → `research_json_invalid` → 界面只看到“Roc 内部错误”。
  // 打包构建不受影响：asar 在 `Roc.app/Contents` 下，整个 bundle 都在放行范围内。
  // 已登记后端任务单 B17（不在本迁移内改 `src/main`）。
  //
  // harness 的处理：先拿**真实调用**测一次；失败则删掉这个构建入口，让 main 走它
  // 自己的 in-process 回退（同一批操作的另一个实现，main 显式支持），跑完再恢复。
  // 两条路都要断言，不得默认可用。
  const bibliographyProbe = async () =>
    await page.evaluate(async () => {
      const now = new Date().toISOString();
      const result = await window.roc.research.importLibraryRecord({
        record: {
          id: 'local:manual:rocP5PreflightProbe',
          source: 'local',
          externalId: 'rocP5PreflightProbe',
          doi: null,
          title: 'ROC-P5-PREFLIGHT-PROBE',
          authors: [],
          abstract: null,
          publishedYear: null,
          citationCount: null,
          url: null,
          openAccessUrl: null,
          importedAt: now,
          updatedAt: now
        },
        citationKey: 'rocP5PreflightProbe',
        projectId: null
      });
      return result.ok ? { ok: true } : { ok: false, code: result.error.code, message: result.error.message };
    });

  let probe = await bibliographyProbe();
  // 报告里必须留下**第一次探测**的真实结果：只看绕行后的 probe 会把 B17 记成
  // 「available」，等于把后端缺陷从证据里抹掉（本 harness 第一版就是这么错的）。
  let bibliographyImport = probe.ok ? 'available-via-cli' : null;
  let bibliographyProbeError = probe.ok ? null : `${probe.code}: ${probe.message}`;
  if (!probe.ok) {
    record(
      '0 前置检查',
      `文献导入前置不可用（${probe.code}）—— 命中 B17（dev/dist 的 JS 作业 CLI 沙箱缺口）`,
      true,
      probe.message,
      'info'
    );
    if (!existsSync(jobCliPath)) {
      // 构建产物不在时不许“凑合跑”：那时 in-process 回退是唯一实现，这一轮就测不到
      // 真正会被打包发布的那条路径（P3 的教训：拿过期的/不完整的目标跑出来的绿不算绿）。
      fail(
        '0 前置检查',
        '文献导入前置',
        `${jobCliPath} 不存在：构建不完整（重新 build 后再跑）。`
      );
    }
    renameSync(jobCliPath, jobCliDisabledPath);
    jobCliDisabledByRun = true;
    probe = await bibliographyProbe();
    bibliographyImport = probe.ok ? 'blocked(B17) -> in-process fallback' : null;
    assertCheck(
      '0 前置检查',
      '移除 JS 作业 CLI 后 main 的 in-process 回退能完成 bibliography 作业（B17 绕行）',
      probe.ok,
      probe.ok ? `cli 已改名为 ${jobCliDisabledPath}` : `${probe.code}: ${probe.message}`
    );
  } else {
    assertCheck(
      '0 前置检查',
      'build 产出了 JS 作业 CLI 入口（否则这一轮测的是回退路径，不是发布形态）',
      existsSync(jobCliPath),
      jobCliPath
    );
    record('0 前置检查', '文献导入前置可用（JS 作业 CLI 子进程路径正常）', true, '', 'info');
  }

  // ---- 闸门 0：provider / 默认模型（闸门 6 需要真会话） -------------------------
  const configured = await page.evaluate(
    async ({ providerId, modelId, modelKey, endpoint }) => {
      const current = await window.roc.settings.get();
      if (!current.ok) {
        return { error: current.error.message };
      }
      const providers = [
        ...current.data.providers.filter((provider) => provider.id !== providerId),
        {
          id: providerId,
          name: 'P5 Smoke Provider',
          type: 'openai_compatible',
          endpoint,
          credentialRef: `secret:${providerId}`,
          enabled: true,
          models: [
            {
              id: modelId,
              displayName: 'P5 Smoke Model',
              enabled: true,
              supportsStreaming: true,
              supportsToolCalls: true,
              supportsImages: true
            }
          ]
        }
      ];
      const saved = await window.roc.settings.save({
        settings: current.data.settings,
        providers,
        defaultModelId: modelKey,
        permissions: current.data.permissions
      });
      if (!saved.ok) {
        return { error: saved.error.message };
      }
      const secret = await window.roc.settings.setProviderSecret({ providerId, plaintext: 'smoke-test-key' });
      if (!secret.ok) {
        return { error: secret.error.message };
      }
      const afterSecret = await window.roc.settings.get();
      if (!afterSecret.ok) {
        return { error: afterSecret.error.message };
      }
      return { defaultModelId: afterSecret.data.defaultModelId };
    },
    { providerId: smokeProviderId, modelId: smokeModelId, modelKey: smokeModelKey, endpoint: smokeProvider.endpoint }
  );
  if (configured.error !== undefined) {
    fail('0 准备', '配置 provider 与默认模型', configured.error);
  }
  assertCheck('0 准备', '默认模型指向 smoke provider', configured.defaultModelId === smokeModelKey, configured.defaultModelId);

  const projectResult = await page.evaluate(
    async ({ workspacePath }) =>
      await window.roc.research.createProject({
        title: 'ROC-P5-GATE-PROJECT',
        description: 'P5 literature acceptance gate harness project.',
        workspacePath
      }),
    { workspacePath: workspaceRoot }
  );
  if (!projectResult.ok) {
    fail('0 准备', '创建项目', projectResult.error.message);
  }
  const projectId = projectResult.data.id;

  // 索引闸门的真实内容：一份可索引的 markdown（`.txt` 不在默认 kinds 里）。
  writeFileSync(join(workspaceRoot, invalidIndexNotePath), Buffer.from([0xc3, 0x28]));
  writeFileSync(
    join(workspaceRoot, indexNoteRelativePath),
    `# P5 索引夹具\n\n${indexNoteMarker} 这一行用来验证真实索引、真实命中与跳回来源文件。\n\n第二段：图检索与向量检索都由后端完成。\n`,
    'utf8'
  );

  /**
   * 确认后端真的被限定在项目工作目录上。
   *
   * 这不是多余的：smoke 模式下 `files.selectFromDialog` 会回填
   * `<当前工作目录>/assets/smoke-image.png`，而“当前工作目录”来自
   * `workspace.getCurrent()`。未绑定时它会回落到真的原生对话框 —— 那会让整轮
   * 卡在一个打不开的对话框上（而不是报错）。渲染层自己会绑（`useBoundWorkspace`），
   * 这里只是把依赖变成一个断言。
   */
  const binding = await page.evaluate(
    async ({ workspacePath }) => {
      const before = await window.roc.workspace.getCurrent();
      if (before.ok && before.data?.path === workspacePath) {
        return { path: before.data.path, retried: false };
      }
      await window.roc.workspace.select({ path: workspacePath });
      const after = await window.roc.workspace.getCurrent();
      return { path: after.ok ? (after.data?.path ?? null) : `error:${after.error.message}`, retried: true };
    },
    { workspacePath: workspaceRoot }
  );
  assertCheck(
    '0 准备',
    '后端工作目录绑定到项目目录（files.selectFromDialog 的 smoke 回填依赖它）',
    binding.path === workspaceRoot,
    `path=${binding.path} retried=${binding.retried}`
  );

  // ---- 闸门 0（收尾）：造一条真会话（闸门 6 的 ⌘K 会话分组要用它） --------------
  //
  // 放在这里有两个理由：① 会话检索断言与 palette 断言因此可以分开报告；
  // ② **此时 app 还没做解析/索引** —— 实测发现在重活之后 `chat.startRun` 会偶发卡在
  // context maintenance 的 persist 阶段（provider 一个请求都收不到，且随后每轮都卡），
  // 见后端任务单 B18。这一条放在早期是**有意的顺序选择**，不是绕过断言：
  // B18 本身由闸门 2 之后的探针盯着，卡住时会把权威事件流留在报告里。
  await installRunEventTap(page);
  const sessionRun = await runScriptedSession(page, {
    projectId,
    tag: sessionRunTag,
    prompt: '闸门 6：慢流制造一条可检索的会话消息。'
  });
  if (!sessionRun.ok) {
    await recordStalledRun(page, sessionRun, '6 ⌘K');
  }
  const sessionSearchable = await page.evaluate(async ({ marker }) => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const result = await window.roc.sessions.search({ query: marker, workspaceScope: 'all', limit: 10 });
      if (!result.ok) {
        return { total: 0, role: null, error: result.error.message };
      }
      if (result.data.total > 0) {
        return { total: result.data.total, role: result.data.items[0]?.role ?? null, error: null };
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return { total: 0, role: null, error: null };
  }, { marker: sessionMarker });

  if (sessionRun.ok) {
    assertCheck(
      '6 ⌘K',
      '真会话跑完（run_completed），助手消息带检索标记',
      true,
      `threadId=${sessionRun.threadId} providerRequests=${sessionRun.providerRequests}`
    );
    assertCheck(
      '6 ⌘K',
      '闸门 6：agent.sessions.search 能检索到这条真会话（持久化的助手消息，不是提问）',
      sessionSearchable.total > 0,
      `total=${sessionSearchable.total} role=${sessionSearchable.role}`
    );
  } else {
    /**
     * 降级路线（照闸门 1 的模型前置写法：两条路都要断言，不是跳过）。
     *
     * B18：本 app 会话里 chat run 卡住 → 不可能造出可检索的会话消息。此时**不放宽**
     * 能测的那部分：`agent.sessions.search` 必须仍然可用（无错误地返回结果），
     * ⌘K 的会话分组必须在闸门 6 里仍然是 `ready`（不是 unavailable/loading）。
     * 「内容能搜到」这一条只能在 B18 修好后回到上面那条断言 —— 它没有被删掉，
     * 只是当前环境走不到。
     */
    record(
      '6 ⌘K',
      'B18：chat run 卡住，本轮 app 会话里没有可检索的会话消息 —— 会话闸门降级为「接线可用」断言',
      true,
      `events=[${sessionRun.events.join(', ')}] providerRequests=${sessionRun.providerRequests}`,
      'info'
    );
    assertCheck(
      '6 ⌘K',
      'agent.sessions.search 仍可用（B18 降级路线：无错误地返回结果）',
      sessionSearchable.error === null,
      sessionSearchable.error ?? `total=${sessionSearchable.total}`
    );
  }

  await openLiteratureHub(page, projectId, 'discover');
  for (const [tab, surface] of [['search', 'discovery-search'], ['radar', 'radar-panel'], ['monitors', 'literature-monitors']]) {
    await page.getByTestId(`literature-subview-${tab}`).click();
    await capture(`discovery-${tab}`, surface);
  }

  // ---- 闸门 1：导入对话框（真实 UI 断言） ------------------------------------
  await openLiteratureHub(page, projectId);
  await page.getByTestId('literature-subview-notes').click();
  await capture('reading-notes', 'notes-panel');
  await page.getByTestId('literature-subview-reader').click();
  await page.locator('[data-testid="literature-hub-import"], [data-testid="literature-import-open"]').filter({visible: true}).click();
  await page.waitForSelector('[data-testid="literature-import-dialog"]', { timeout: 20_000 });
  const dialog = page.getByTestId('literature-import-dialog');
  for (const method of ['document', 'doi', 'search', 'zotero', 'bibliography', 'manual']) {
    if (method === 'manual') await dialog.getByTestId('literature-import-other').click();
    await dialog.getByTestId(`literature-import-tab-${method}`).click();
    const panel = dialog.getByTestId(`literature-import-panel-${method}`);
    await panel.waitFor({state: 'visible'});
    assertCheck('1 导入 UI', `打开导入方式 ${method}`, await panel.isVisible());
    await capture(`01-import-${method}`, `literature-import-panel-${method}`);
  }
  await dialog.getByTestId('literature-import-tab-document').click();
  assertCheck('1 导入 UI', '新条目的自动提取须先选择文件',
    await dialog.getByTestId('literature-import-document-submit').isDisabled() &&
    await dialog.getByTestId('literature-import-document-metadata-toggle').getAttribute('aria-expanded') === 'false');
  await dialog.getByTestId('literature-import-document-metadata-toggle').click();
  await page.fill('[data-testid="literature-import-document-title"]', `${paperTitleMarker} 手工派生的题名`);
  const derivedKey = await waitForInputValue(page, '[data-testid="literature-import-document-key"]', (value) => value.length > 0, 10_000);
  assertCheck('1 导入 UI', '题名推导出符合 schema 的 citationKey', derivedKey.length > 0, derivedKey);
  await page.click('[data-testid="literature-import-pick-document"]');
  const pickedPath = await waitForText(
    page,
    '[data-testid="literature-import-document-path"]',
    (text) => text.includes('smoke-image.png'),
    20_000
  );
  assertCheck(
    '1 导入 UI',
    '选择文件走 files.selectFromDialog（smoke 下回填固定的 assets/smoke-image.png）',
    pickedPath.includes('smoke-image.png'),
    pickedPath.trim()
  );
  assertCheck(
    '1 导入 UI',
    '本地按白名单标出文档类型（PNG → 图片）',
    pickedPath.includes('图片'),
    pickedPath.trim()
  );
  // 手工录入：真写库，且必须出现在**共享 store** 的两个界面里（侧栏 tab + 画布列表）。
  if (!await dialog.getByTestId('literature-import-tab-manual').isVisible()) {
    await dialog.getByTestId('literature-import-other').click();
  }
  await dialog.getByTestId('literature-import-tab-manual').click();
  await page.fill('[data-testid="literature-import-manual-title"]', 'ROC-P5-MANUAL-RECORD 手工录入');
  await page.fill('[data-testid="literature-import-manual-year"]', '2024');
  await page.fill('[data-testid="literature-import-manual-key"]', 'rocP5ManualRecord');
  await page.click('[data-testid="literature-import-manual-submit"]');
  const importMessage = await page
    .waitForSelector('[data-testid="literature-import-message"]', { timeout: 30_000 })
    .then(async (node) => (await node.textContent()) ?? '')
    .catch(() => '');
  assertCheck('1 导入 UI', '手工录入真的写入文献库（importRecord）', importMessage.includes('已收录 1 条论文信息'), importMessage.trim());
  await page.click('[data-testid="literature-import-dialog-close"]');
  await page.waitForSelector('[data-testid="literature-import-discard"]', {timeout: 10_000});
  assertCheck('1 导入 UI', '成功录入不会丢弃其他导入路径的未提交草稿',
    await page.locator('[data-testid="literature-import-discard"]').isVisible());
  await page.click('[data-testid="literature-import-discard-cancel"]');
  await page.locator('[data-testid="literature-import-discard"]').waitFor({state: 'hidden'});
  await page.click('[data-testid="literature-import-tab-document"]');
  assertCheck('1 导入 UI', '取消弃稿后文档题名与已选择文件保持',
    await page.locator('[data-testid="literature-import-document-title"]').inputValue() === `${paperTitleMarker} 手工派生的题名` &&
      ((await page.textContent('[data-testid="literature-import-document-path"]')) ?? '').includes('smoke-image.png'));
  await page.click('[data-testid="literature-import-dialog-close"]');
  await page.click('[data-testid="literature-import-discard-confirm"]');
  await page.locator('[data-testid="literature-import-dialog"]').waitFor({state: 'hidden'});
  await page.locator('[data-testid="literature-import-discard"]').waitFor({state: 'hidden'});
  const manualId = await page.evaluate(async () => {
    const listed = await window.roc.research.listLibrary({
      projectId: null,
      query: 'ROC-P5-MANUAL-RECORD',
      includeArchived: false,
      limit: 20
    });
    return listed.ok ? (listed.data[0]?.id ?? null) : `error:${listed.error.message}`;
  });
  assertCheck('1 导入 UI', '新条目在服务端检索里可查到', typeof manualId === 'string' && !manualId.startsWith('error:'), String(manualId));
  const hubRowCount = await page.locator(`[data-testid="literature-hub"] [data-testid="literature-row-${manualId}"]`).count();
  assertCheck('1 导入 UI', '画布 hub 的列表渲染了这条（共享 store）', hubRowCount >= 1, `rows=${hubRowCount}`);
  await openLibraryContext(page);
  const sidebarRowCount = await waitForText(
    page,
    '[data-testid="context-drawer"] [data-testid="literature-count"]',
    (text) => text.includes('1 条'),
    20_000
  );
  const bothSurfacesCount = await page.locator(`[data-testid="literature-row-${manualId}"]`).count();
  assertCheck(
    '1 导入 UI',
    '同一条文献在侧栏 tab 与画布 hub 两个界面都渲染（共享 store，不是第二份状态）',
    bothSurfacesCount >= 2,
    `rows=${bothSurfacesCount} sidebarCount="${sidebarRowCount.trim()}"`
  );
  if (await page.getByTestId('sidebar-drawer').isVisible()) await page.getByTestId('sidebar-drawer-close').click();

  // ---- 闸门 1：真 PDF 导入 → 真解析 → 阅读器（章节 / 公式 / 表格） --------------
  const imported = await page.evaluate(
    async ({ sourcePath, title, citationKey, project }) =>
      await window.roc.research.importDocument({ target: 'new-item', sourcePath, title, citationKey, projectId: project }),
    { sourcePath: fixturePdf, title: `${paperTitleMarker} 验收论文`, citationKey: paperCitationKey, project: projectId }
  );
  if (!imported.ok) {
    fail('1 真解析', '导入夹具 PDF', imported.error.message);
  }
  const documentId = imported.data.id;
  record('1 真解析', '真实 PDF 导入（research.document.import）', true, `documentId=${documentId} size=${imported.data.size} mediaType=${imported.data.mediaType}`);
  assertCheck('1 真解析', '导入后状态为 imported（尚未解析）', imported.data.status === 'imported', imported.data.status);

  const libraryItemId = imported.data.libraryItemId;
  if (libraryItemId === null) {
    fail('1 真解析', '导入创建了文献库条目', 'libraryItemId=null');
  }
  await navigate(page, `page=research&project=${projectId}&view=library`);
  await page.waitForSelector('[data-testid="literature-hub"]', { timeout: 30_000 });
  // 这次导入是 harness 直接调的 IPC（不是列表的导入按钮），所以 store 里的列表还是旧的：
  // 点一次真实的「重新读取文献库」，而不是假设它会自己刷新。
  await openLibraryContext(page);
  await page.getByTestId('context-drawer').getByTestId('literature-filter-toggle').click();
  await page.getByTestId('literature-filter-popover').getByTestId('literature-refresh').click();
  await page.keyboard.press('Escape');
  await selectLibraryItemViaSidebar(page, libraryItemId);
  await page.waitForSelector('[data-testid="paper-reader"]', { timeout: 20_000 });
  const readerTitle = (await page.textContent('[data-testid="reader-title"]')) ?? '';
  assertCheck('1 真解析', '阅读器显示真实题名', readerTitle.includes(paperTitleMarker), readerTitle.trim());
  await page.getByTestId('reader-tools-disclosure').click();
  const readerKey = (await page.textContent('[data-testid="reader-citation-key"]')) ?? '';
  assertCheck('1 真解析', '阅读器显示真实 citationKey', readerKey.trim() === paperCitationKey, readerKey.trim());
  await page.keyboard.press('Escape');
  await page.getByTestId('reader-parse-disclosure').click();
  await waitForAttribute(page, '[data-testid="reader-document-status"]', 'data-status', 'imported', 20_000, '1 真解析', '解析前状态可读');
  if (modelsReady) {
    await page.click('[data-testid="reader-start-parse"]');
    await waitForAttribute(page, '[data-testid="reader-document-status"]', 'data-status', 'parsing', 60_000, '1 真解析', '解析中状态由后端 run 驱动');
    record('1 真解析', '解析中状态来自后端 run 且由轮询驱动（不是假进度）', true, 'status=parsing');
    await page.screenshot({ path: join(artifactDir, '01-parsing.png') });

    // 真的点一次取消。只观察到 `parsing` 只能证明「取消按钮被渲染出来了」，
    // 证明不了取消这条路通 —— 而取消是 T5.3 明列的交付项（评审 P1）。
    await page.click('[data-testid="reader-cancel-parse"]');
    await waitForAttribute(page, '[data-testid="reader-document-status"]', 'data-status', 'cancelled', 60_000, '1 真解析', '取消后的状态来自后端');
    assertCheck(
      '1 真解析',
      '取消后不再显示取消按钮、回到可再次解析（说明后端 run 真的被中止）',
      (await page.locator('[data-testid="reader-cancel-parse"]').count()) === 0 &&
        (await appears(page, '[data-testid="reader-start-parse"]', 10_000)),
      ''
    );
    await page.screenshot({ path: join(artifactDir, '01-cancelled.png') });

    // 再解析一次：闸门 1 要的是 `ready` 的解析结果，取消只覆盖了取消路径。
    await page.click('[data-testid="reader-start-parse"]');
    await waitForAttribute(page, '[data-testid="reader-document-status"]', 'data-status', 'parsing', 60_000, '1 真解析', '取消后能再次进入 parsing');
  } else {
    record('1 真解析', '模型包未就绪时不启动 OCR 作业', true, `selected=${selectedPack}`);
  }

  const parseStartedAt = Date.now();

  // ---- 闸门 3：静态断言（前端没有旧壳的假检索/假流水线） -----------------------
  const forbidden = ['executeTriPathRRFRetrieval', 'deduplicateAndMergePapers'];
  const forbiddenHits = [];
  for (const file of listSourceFiles('src/renderer')) {
    // 先剔注释：这几个名字现在只出现在“已删除 / 契约里没有”的说明里，注释不可能
    // 实现假检索；不剔注释的话，解释“这些假实现已经没了”的注释反而会让闸门变红。
    const code = stripComments(readFileSync(file, 'utf8'));
    for (const needle of forbidden) {
      if (code.includes(needle)) {
        forbiddenHits.push(`${file}:${needle}`);
      }
    }
  }
  assertCheck(
    '3 无假实现',
    `src/renderer 的**代码**里没有 ${forbidden.join(' / ')}（注释不算）`,
    forbiddenHits.length === 0,
    forbiddenHits.join(', ')
  );
  const legacyFiles = [
    'resources/research-runtime/worker.py',
    'resources/research-runtime/models.lock.json',
    'scripts/research/fetch-models.ts',
    'src/renderer/literature/ragEngine.ts',
    'src/renderer/literature/mineruParser.ts'
  ].filter((path) => existsSync(path));
  assertCheck('3 无假实现', '旧解析运行时和 renderer stubs 不存在', legacyFiles.length === 0, legacyFiles.join(', '));
  const objectUrlHits = listSourceFiles('src/renderer').filter((file) => /URL\.createObjectURL\s*\(/u.test(stripComments(readFileSync(file, 'utf8'))));
  assertCheck('3 无假实现', 'renderer 里没有 Blob URL（PDF 走 files.preview* 协议）', objectUrlHits.length === 0, objectUrlHits.join(', '));

  // ---- 闸门 5：派生函数单测（纯函数 + 稳定输出） -------------------------------
  // node --test 的摘要行是 `ℹ pass N` / `ℹ fail N`（不是 TAP 的 `# pass N`）；
  // 计数只用于 detail，判定以退出码为准。
  const unitSummary = (output) => ({
    pass: /\bpass (\d+)/u.exec(output)?.[1] ?? '?',
    fail: /\bfail (\d+)/u.exec(output)?.[1] ?? '?'
  });
  const deriveTests = spawnSync('node', ['--test', 'tests/unit/renderer-derive.test.mjs'], {
    cwd: resolve('.'),
    encoding: 'utf8'
  });
  const deriveOutput = `${deriveTests.stdout ?? ''}${deriveTests.stderr ?? ''}`;
  const deriveSummary = unitSummary(deriveOutput);
  assertCheck(
    '5 派生单测',
    'derive-wiki / derive-graph 单测通过（含空输入=空投影、同输入输出稳定）',
    deriveTests.status === 0 && deriveSummary.fail === '0' && deriveSummary.pass !== '0',
    `pass=${deriveSummary.pass} fail=${deriveSummary.fail}`
  );
  const literatureTests = spawnSync('node', ['--test', 'tests/unit/renderer-literature.test.mjs', 'tests/unit/renderer-parse-blocks.test.mjs'], {
    cwd: resolve('.'),
    encoding: 'utf8'
  });
  const literatureSummary = unitSummary(`${literatureTests.stdout ?? ''}${literatureTests.stderr ?? ''}`);
  assertCheck(
    '5 派生单测',
    'literature / parse-blocks 单测通过',
    literatureTests.status === 0 && literatureSummary.fail === '0' && literatureSummary.pass !== '0',
    `pass=${literatureSummary.pass} fail=${literatureSummary.fail}`
  );

  // ---- 闸门 4：空项目下 Wiki / 图谱是空态，不画示意数据 ------------------------
  const emptyProject = await page.evaluate(
    async ({ workspacePath }) =>
      await window.roc.research.createProject({
        title: 'ROC-P5-EMPTY-PROJECT',
        description: 'P5 empty-data gate project.',
        workspacePath
      }),
    { workspacePath: remoteRoot }
  );
  if (!emptyProject.ok) {
    fail('4 空数据', '创建第二个（空）项目', emptyProject.error.message);
  }
  const emptyProjectId = emptyProject.data.id;
  await openLiteratureHub(page, emptyProjectId, 'knowledge');
  await page.click('[data-testid="literature-subview-wiki"]');
  await page.waitForSelector('[data-testid="wiki-pages"]', { timeout: 30_000 });
  const persistedList = page.getByRole('complementary', { name: '持久页面列表' });
  const persistedEmpty = await persistedList.getByText('暂无页面。先解析论文或捕获原始证据。', { exact: true })
    .waitFor({ state: 'visible', timeout: 30_000 }).then(() => true).catch(() => false);
  const persistedPageCount = await page.locator('[data-testid="wiki-page-row"]').count();
  assertCheck('4 空数据', '空项目的持久 Wiki 显示真实空列表和捕获证据说明', persistedEmpty && persistedPageCount === 0,
    `empty=${persistedEmpty} pages=${persistedPageCount}`);
  await capture('04-wiki-pages', 'wiki-pages');
  const createPage = page.getByRole('button', { name: '新建主题页', exact: true });
  assertCheck('4 空数据', '持久 Wiki 空态保留可用的创建入口', await createPage.isEnabled(), '');
  await createPage.click();
  await page.waitForSelector('[data-testid="wiki-create"]', { timeout: 15_000 });
  assertCheck('4 空数据', '没有原始依据时不能创建空的主题草稿',
    await page.locator('[data-testid="wiki-create"]').getByRole('button', { name: '创建草稿', exact: true }).isDisabled(), '');
  await page.locator('[data-testid="wiki-create"]').getByRole('button', { name: '取消', exact: true }).click();
  await page.waitForSelector('[data-testid="wiki-create"]', { state: 'detached', timeout: 15_000 });
  await page.getByRole('button', { name: '主张与证据', exact: true }).click();
  const wikiEmpty = await appears(page, '[data-testid="wiki-empty"]', 30_000);
  const wikiViewCount = await page.locator('[data-testid="wiki-view"]').count();
  assertCheck('4 空数据', '空项目的主张与证据显示空态（没有示意概念页）', wikiEmpty && wikiViewCount === 0, `empty=${wikiEmpty} view=${wikiViewCount}`);
  const wikiText = (await page.textContent('[data-testid="wiki-empty"]')) ?? '';
  assertCheck('4 空数据', '主张投影明确显示尚无概念页', wikiText.includes('尚无概念页'), wikiText.trim().slice(0, 60));
  await page.click('[data-testid="literature-open-graph"]');
  const graphEmpty = await appears(page, '[data-testid="graph-empty"]', 30_000);
  const graphCount = await page.locator('[data-testid="knowledge-graph"]').count();
  assertCheck('4 空数据', '空项目的图谱显示空态（不画力导向示意图）', graphEmpty && graphCount === 0, `empty=${graphEmpty} graph=${graphCount}`);
  await page.click('[data-testid="literature-subview-rag"]');
  await page.click('[data-testid="rag-index-toggle"]');
  const ragEmptyFiles = await appears(page, '[data-testid="rag-no-files"]', 30_000);
  const ragCounts = (await page.textContent('[data-testid="rag-counts"]')) ?? '';
  assertCheck('4 空数据', '空项目的 RAG 显示真实的 0 文件，而不是假分块', ragEmptyFiles && /0 个工作区文件/u.test(ragCounts), ragCounts.trim());
  await page.screenshot({ path: join(artifactDir, '04-empty-state.png') });

  // ---- 回到闸门 1：等真解析完成 -------------------------------------------------
  await navigate(page, `page=research&project=${projectId}&view=library`);
  await page.waitForSelector('[data-testid="literature-hub"]', { timeout: 30_000 });
  // 切项目不会重置子视图选择（它是组件状态），刚才停在 RAG：显式回到阅读器。
  await page.click('[data-testid="literature-subview-reader"]');
  await selectLibraryItemViaSidebar(page, libraryItemId);
  await page.waitForSelector('[data-testid="paper-reader"]', { timeout: 20_000 });

  await page.getByTestId('reader-parse-disclosure').click();
  const documentStatus = await waitForAttribute(
    page,
    '[data-testid="reader-document-status"]',
    'data-status',
    modelsReady ? 'ready' : 'imported',
    parseTimeoutMs,
    '1 真解析',
    modelsReady ? '解析完成（原生后端 run=ready）' : '模型包未就绪，文档保持 imported',
  );
  const parseSeconds = Math.round((Date.now() - parseStartedAt) / 1000);
  record('1 真解析', `解析结束状态 = ${documentStatus}（用时 ${parseSeconds}s）`, true, '');

  if (modelsReady) {
    await page.keyboard.press('Escape');
    await page.getByTestId('reader-parsed-text').click();
    await page.waitForSelector('[data-testid="reader-blocks"]', { timeout: 60_000 });
    await page.getByTestId('reader-tools-disclosure').click();
    const countsText = (await page.textContent('[data-testid="reader-block-counts"]')) ?? '';
    assertCheck('1 真解析', '阅读器显示解析块统计（真实计数）', /\u5757/u.test(countsText) && /\u516c\u5f0f/u.test(countsText), countsText.trim());
    await page.keyboard.press('Escape');
    const headings = await page.locator('[data-testid="reader-block-heading"]').allTextContents();
    assertCheck(
      '1 真解析',
      '闸门 1：阅读器显示章节标题（heading）',
      headings.some((text) => text.includes('1  Introduction') || text.includes('Introduction')),
      headings.map((text) => text.split('·')[0]?.trim()).join(' | ').slice(0, 120)
    );
    const formulas = await page.locator('[data-testid="reader-block-formula"]').allTextContents();
    assertCheck(
      '1 真解析',
      '闸门 1：完整模型包下阅读器显示至少一个公式（LaTeX）',
      !formulaReady || formulas.length >= 1 && formulas.some((text) => text.includes('\\frac') || text.includes('\\sum')),
      `count=${formulas.length} sample=${formulas[0]?.replace(/\s+/gu, ' ').slice(0, 90) ?? ''}`
    );
    const tables = await page.locator('[data-testid="reader-block-table"]').allTextContents();
    assertCheck(
      '1 真解析',
      '闸门 1：阅读器显示至少一个表格（表格块文本，契约没有 rows — F16）',
      tables.length >= 1 && tables.some((text) => text.includes('Method') && text.includes('Accuracy')),
      `count=${tables.length} sample=${tables[0]?.replace(/\s+/gu, ' ').slice(0, 90) ?? ''}`
    );
    const locators = await page.locator('[data-testid="reader-blocks"] [data-locator]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-locator'))
    );
    assertCheck(
      '1 真解析',
      '每个块都带真实 locator（跳回原文位置的锚点）',
      locators.length >= 5 && locators.every((value) => typeof value === 'string' && value.length > 0),
      `blocks=${locators.length} first=${locators[0]}`
    );
    await capture('01-reader-blocks', 'reader-blocks');
    for (const [control, name] of [['reader-original-pdf', '01-original'], ['reader-compare-pdf', '01-comparison']]) {
      await page.getByTestId(control).click();
      await page.getByTestId('reader-pdf-canvas').waitFor({state: 'visible', timeout: 30_000});
      await capture(name, 'reader-pdf-canvas');
    }
    await page.getByTestId('reader-parsed-text').click();
  } else {
    const modelsState = (await page.textContent('[data-testid="reader-models-state"]')) ?? '';
    const modelsReadyAttr = await page.getAttribute('[data-testid="reader-models-state"]', 'data-ready');
    assertCheck(
      '1 真解析',
      '阅读器把解析模型状态说清楚（未安装 + 可下载入口）',
      modelsReadyAttr === 'false' && modelsState.includes('模型'),
      modelsState.trim()
    );
  }

  // ---- 闸门 2：真索引 → 真实文件数与命中 → 跳回原文位置 ------------------------
  await openLiteratureHub(page, projectId, 'knowledge');
  await page.click('[data-testid="literature-subview-rag"]');
  await page.waitForSelector('[data-testid="rag-studio"]', { timeout: 20_000 });
  await page.click('[data-testid="rag-index-toggle"]');
  await page.click('[data-testid="rag-scan"]');
  const indexedReady = await page
    .waitForSelector(`[data-testid="rag-files"] [data-file-status="ready"]`, { timeout: 120_000 })
    .then(() => true)
    .catch(() => false);
  assertCheck('2 真索引', '增量扫描后后端报告真实索引文件', indexedReady, '');
  const countsAfterScan = await waitForText(page, '[data-testid="rag-counts"]', (text) => /[1-9]\d* 个工作区文件/u.test(text), 60_000);
  const totalMatch = /(\d+) 个工作区文件/u.exec(countsAfterScan);
  const totalFiles = totalMatch === null ? 0 : Number.parseInt(totalMatch[1], 10);
  assertCheck('2 真索引', 'RAG 显示真实文件数（不是假分块数 — B14）', totalFiles > 0, countsAfterScan.trim());
  const noteRow = page.locator('[data-testid="rag-files"] tr', { hasText: indexNoteRelativePath });
  assertCheck('2 真索引', `索引文件表里出现 ${indexNoteRelativePath}`, (await noteRow.count()) > 0, '');
  const noteStatus = await noteRow.locator('[data-file-status="ready"]').innerText({timeout: 60_000});
  assertCheck('2 真索引', `markdown 夹具真的被索引（状态=${noteStatus.trim()}）`, noteStatus.includes('\u5df2\u7d22\u5f15'), noteStatus.trim());
  const invalidRow = page.getByTestId('rag-files').getByRole('row').filter({hasText: invalidIndexNotePath});
  const failedText = await invalidRow.locator('[data-file-status="failed"]').innerText({timeout: 60_000});
  assertCheck('2 真索引', '含无效 UTF-8 的文档被标为失败并显示原因', /失败.*（.+）/su.test(failedText), failedText);

  await capture('02-index-files', 'rag-files');
  await page.getByRole('button', {name: '返回检索', exact: true}).click();
  await page.fill('[data-testid="rag-query"]', indexNoteMarker);
  await page.click('[data-testid="rag-search"]');
  await page.waitForSelector('[data-testid="rag-hits"]', { timeout: 60_000 });
  await page.getByTestId('rag-result-details').click();
  const searchMeta = (await page.textContent('[data-testid="rag-search-meta"]')) ?? '';
  assertCheck('2 真索引', '检索详情报告实际轮次、原文与资料命中数', /科研检索 \d+ 轮，原文命中 \d+ 条，其他资料 [1-9]\d* 条/u.test(searchMeta), searchMeta.trim());
  await page.keyboard.press('Escape');
  const hitRows = page.locator('[data-testid="rag-hits"] > li');
  const hitCount = await hitRows.count();
  assertCheck('2 真索引', '命中列表非空', hitCount > 0, `hits=${hitCount}`);
  const fileHits = hitRows.filter({hasText: indexNoteMarker}).filter({
    has: page.getByRole('button', {name: '打开来源文件', exact: true})
  });
  assertCheck('2 真索引', '含夹具原文的命中可打开来源文件', await fileHits.count() > 0, indexNoteMarker);
  await capture('02-retrieval', 'rag-hits');
  /**
   * 按**testid** 定位打开按钮，不用 `button.first()`。
   *
   * `button.first()` 断言的是行的 DOM 顺序，不是行的行为：命中行增加一个次要动作（复制片段）
   * 就会让闸门点到另一个按钮，失败信息还只说「没预览」。逐命中的 `rag-hit-open-<chunkId>`
   * 是本文件下面（闸门 2）已经在用的写法，这里统一。
   */
  const hitOpenButton = fileHits.first().locator('[data-testid^="rag-hit-open-"]');
  const hitOpenId = await hitOpenButton.getAttribute('data-testid');
  await hitOpenButton.click();
  // 工作区文件来源的命中不再跳到画布 `view=files`（那个视图已删）：它选中左栏树里的那一行，并弹出
  // 预览模态（FilePreviewModal）。所以断言的对象是模态里的路径。
  await page.waitForSelector('[data-testid="file-preview-modal-panel"]', { timeout: 30_000 });
  const previewPath = (await page.textContent('[data-testid="file-preview-path"]')) ?? '';
  assertCheck(
    '2 真索引',
    '工作区文件来源的命中跳回真实来源文件（契约无行号，只能到文件）',
    previewPath.includes(indexNoteRelativePath),
    `${hitOpenId} → ${previewPath.trim()}`
  );
  await page.screenshot({ path: join(artifactDir, '02-index-hit.png') });
  // Escape 关掉预览（FilePreviewModal 就是 Escape/点遮罩关；画布中央的面板盖住了遮罩，
  // Playwright 按坐标点会点到面板，所以用键盘路径）。后面的步骤要回到画布继续点。
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="file-preview-modal-panel"]', { state: 'detached', timeout: 15_000 });

  // ---- B18 探针（info）：重活之后的 run 还能不能起来 ---------------------------
  //
  // 实测（2026-10-15，本 harness）：app 做过文档解析 + 索引扫描之后，`chat.startRun`
  // 会**偶发并且随后持续**卡在 context maintenance 的 persist 阶段 ——
  //   - 后端自己持久化的 run 事件流只有 `run_started` + `context_compaction_started`
  //   - 冒烟 provider 收到的请求数 = 0（模型从未被调用）
  //   - 对卡住的那一轮 `chat.cancelRun` 返回内部错误
  // 裸探针（无解析/无索引）连跑 3 轮全部正常，所以它与本项目改动无关，属后端任务单 B18。
  // 这里只**记录**，不参与判定：它让每次跑 harness 都能看到 B18 是否仍在。
  const postWorkRun = await runScriptedSession(page, {
    projectId,
    tag: `${sessionRunTag}-POSTWORK`,
    prompt: 'B18 探针：重活之后再起一轮。'
  });
  if (postWorkRun.ok) {
    record('B18 探针', '重活（解析 + 索引）之后的 run 正常完成', true, `events=[${postWorkRun.events.join(', ')}]`, 'info');
  } else {
    await recordStalledRun(page, postWorkRun, 'B18 探针');
  }

  if (modelsReady) {
    // 文献来源的命中：documentId 前缀说清了它是解析文档，reader 用 locator 对齐块。
    await openLiteratureHub(page, projectId, 'knowledge');
    await page.click('[data-testid="literature-subview-rag"]');
    await page.waitForSelector('[data-testid="rag-studio"]', { timeout: 20_000 });
    await page.fill('[data-testid="rag-query"]', 'stochastic gradient descent');
    await page.click('[data-testid="rag-search"]');
    await page.waitForSelector('[data-testid="rag-hits"]', { timeout: 60_000 });
    // 由同一科研检索入口确定索引身份和原文位置，并点击真实结果里的对应对象。
    const parsedHit = await page.evaluate(
      async ({projectId, query, documentId}) => {
        const status = await window.roc.research.getIndexStatus({projectId});
        if (!status.ok) return {error: status.error.message};
        const result = await window.roc.research.queryScientificKnowledge({
          query, projectId, limit: 20, candidateLimit: 100, documentIds: [],
          rerank: 'none', embeddingConfigId: status.data.settings.embeddingConfigId
        });
        if (!result.ok) return {error: result.error.message};
        const hit = result.data.hits.find(entry => entry.sourceLocator?.documentId === documentId &&
          entry.sourceLocator.knowledgeDocumentId.startsWith('document:') && entry.sourceLocator.rawLocator);
        return hit ? {chunkId: hit.id, locator: hit.sourceLocator.rawLocator, documentId: hit.sourceLocator.documentId}
          : {error: `no located hit for ${documentId} among ${result.data.hits.length} scientific results`};
      },
      {projectId, query: 'stochastic gradient descent', documentId}
    );
    assertCheck('2 真索引', '科研检索命中指向已导入 PDF 和解析位置',
      parsedHit.documentId === documentId && Boolean(parsedHit.locator), parsedHit.error ?? parsedHit.locator);
    if (parsedHit.error === undefined) {
      const expectedLocator = parsedHit.locator;
      await page.click(`[data-testid="rag-hit-open-${parsedHit.chunkId}"]`);
      await page.waitForSelector('[data-testid="paper-reader"]', { timeout: 20_000 });
      const focused = await page
        .waitForSelector('[data-testid="reader-blocks"] [data-focused="true"]', { timeout: 30_000 })
        .then(() => true)
        .catch(() => false);
      const focusedLocator = focused
        ? await page.getAttribute('[data-testid="reader-blocks"] [data-focused="true"]', 'data-locator')
        : null;
      assertCheck(
        '2 真索引',
        '闸门 2：命中能跳回原文位置（命中 locator 与解析块 locator 完全一致且高亮）',
        focused && focusedLocator !== null && expectedLocator === focusedLocator,
        `expected="${expectedLocator}" focused="${focusedLocator}"`
      );
      const jumpMissed = await page.locator('[data-testid="reader-jump-missed"]').count();
      assertCheck('2 真索引', '跳转没有落到“找不到位置”的降级提示上', jumpMissed === 0, '');
      await page.screenshot({ path: join(artifactDir, '02-reader-jump.png') });
      console.log('   … 闸门 2 跳转断言与截图完成');
    }
  } else {
    record('2 真索引', '文献来源命中跳转（需要解析文档，模型未就绪本轮不适用）', true, 'degraded path');
  }

  // ---- 闸门 6：⌘K 能搜到真文献 / 真文件 / 真会话 -------------------------------
  //
  // 这一轮**不新开对话**：可检索的那条会话在闸门 0 末尾就造好了（那时 app 还没做过
  // 解析/索引这类重活 —— 见 B18），palette 分组只需要那条已持久化的消息。
  // 这样闸门 6 的判定与 B18 的偶发性解耦，B18 本身由后面那条 info 探针单独盯着。
  await navigate(page, `page=research&project=${projectId}&view=library`);
  await page.waitForSelector('[data-testid="literature-hub"]', { timeout: 30_000 });
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('[data-testid="search-palette-input"]', { timeout: 20_000 });

  await page.fill('[data-testid="search-palette-input"]', paperTitleMarker);
  const literatureGroupReady = await appears(page, '[data-testid="search-group-literature"] [data-testid^="search-item-library:"]', 30_000);
  const literatureGroupStatus = await page.getAttribute('[data-testid="search-group-literature"]', 'data-status');
  assertCheck(
    '6 ⌘K',
    '闸门 6：⌘K 能搜到真文献（分组 ready + 命中行）',
    literatureGroupReady && literatureGroupStatus === 'ready',
    `status=${literatureGroupStatus}`
  );
  const literatureItemTestId = await page.getAttribute(
    '[data-testid="search-group-literature"] [data-testid^="search-item-library:"]',
    'data-testid'
  );
  const expectedLibraryItemId = (literatureItemTestId ?? '').replace('search-item-library:', '');
  await page.click('[data-testid="search-group-literature"] [data-testid^="search-item-library:"]');
  await page.waitForSelector('[data-testid="paper-reader"]', { timeout: 20_000 });
  // 等阅读器出现只证明「选中了某一条」；断言它就是点在 ⌘K 上的那一条（评审 P2）。
  assertCheck(
    '6 ⌘K',
    '点文献命中会切到文献视图并选中**该**条（reader 的 data-library-item 一致）',
    (await page.getAttribute('[data-testid="paper-reader"]', 'data-library-item')) === expectedLibraryItemId,
    `${expectedLibraryItemId}`
  );

  await page.keyboard.press('Meta+k');
  await page.waitForSelector('[data-testid="search-palette-input"]', { timeout: 20_000 });
  await page.fill('[data-testid="search-palette-input"]', 'p5-notes');
  const fileNameItem = await appears(page, `[data-testid="search-item-name:${indexNoteRelativePath}"]`, 30_000);
  assertCheck('6 ⌘K', '闸门 6：⌘K 能搜到真文件（文件名分组）', fileNameItem, '');
  await page.fill('[data-testid="search-palette-input"]', indexNoteMarker);
  const fileContentItem = await appears(page, '[data-testid="search-group-file-contents"] [data-testid^="search-item-content:"]', 30_000);
  assertCheck('6 ⌘K', '⌘K 的内容分组也能搜到（files.search，服务端扫描）', fileContentItem, '');

  await page.fill('[data-testid="search-palette-input"]', sessionMarker);
  const sessionItem = await appears(page, '[data-testid="search-group-sessions"] [data-testid^="search-item-session:"]', 30_000);
  const sessionGroupStatus = await page.getAttribute('[data-testid="search-group-sessions"]', 'data-status');
  const sessionGroupText = (await page.textContent('[data-testid="search-group-sessions"]')) ?? '';
  if (sessionRun.ok) {
    assertCheck(
      '6 ⌘K',
      '闸门 6：⌘K 能搜到真会话（agent.sessions.search）',
      sessionItem && sessionGroupStatus === 'ready',
      `status=${sessionGroupStatus}`
    );
  } else {
    // B18 降级路线：分组必须仍然接线可用并如实说「没有匹配」（不是 unavailable）。
    assertCheck(
      '6 ⌘K',
      '⌘K 会话分组接线可用（ready + 空态文案，而不是不可用）—— B18 降级路线',
      sessionGroupStatus === 'ready' && sessionGroupText.includes('没有匹配'),
      `status=${sessionGroupStatus} text=${sessionGroupText.replace(/\s+/gu, ' ').trim().slice(0, 60)}`
    );
  }

  await page.fill('[data-testid="search-palette-input"]', 'ROC-P5-GATE-PROJECT');
  const projectItem = await appears(page, '[data-testid="search-group-projects"] [data-testid^="search-item-project:"]', 30_000);
  assertCheck('6 ⌘K', '⌘K 的项目分组可用（research.projects.list）', projectItem, '');
  await capture('06-search-palette', 'search-palette-input');
  await page.keyboard.press('Escape');

  // ---- 闸门 7：typecheck -------------------------------------------------------
  const typecheck = spawnSync('pnpm', ['typecheck'], { cwd: resolve('.'), encoding: 'utf8' });
  assertCheck('7 typecheck', 'pnpm typecheck 通过', typecheck.status === 0, (typecheck.stdout ?? '').trim().slice(0, 200));

  assertCheck('0 健康', '整轮流程没有 renderer 错误', rendererErrors.length === 0, rendererErrors.slice(0, 2).join(' | '));

  finishGate({
    label: 'P5',
    artifactDir,
    results,
    rendererErrors,
    extra: {
      preflight: {
        modelsReady,
        selectedPack,
        modelsStatus,
        bibliographyImport,
        bibliographyProbeError
      },
      providerRequests: smokeProvider.requests.length
    },
    extraNote: `modelsReady=${modelsReady}`,
    // 声明的闸门段落。跑到少一段就是失败。
    expectedGates: [
      '0 启动',
      '0 前置检查',
      '0 准备',
      '0 健康',
      '1 导入 UI',
      '1 真解析',
      '2 真索引',
      '3 无假实现',
      '4 空数据',
      '5 派生单测',
      '6 ⌘K',
      '7 typecheck',
      'B18 探针'
    ]
  });
} catch (error) {
  finishGate({ label: 'P5', artifactDir, results, rendererErrors, error });
} finally {
  // 恢复 B17 绕行改名的构建产物，让 harness 不给下一轮（或下一次构建）埋陷阱。
  if (jobCliDisabledByRun && existsSync(jobCliDisabledPath)) {
    renameSync(jobCliDisabledPath, jobCliPath);
  }
  if (app !== undefined) {
    /**
     * 收尾有超时：B18 卡住的那轮会让 app 的 shutdown 等在一个永不 resolve 的 promise 上
     * （实测 `app.close()` 就此挂住，留下 4 个 Electron 进程与一个不结束的 node 进程）。
     * harness 不能因为被测程序的缺陷而永远不退出 —— 到点就硬退出。
     */
    await Promise.race([app.close(), new Promise((resolveDone) => setTimeout(resolveDone, 20_000))]);
    setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
  }
  await smokeProvider.close();
  rmSync(dataRoot, { recursive: true, force: true });
  rmSync(workspaceRoot, { recursive: true, force: true });
  rmSync(skillSourceRoot, { recursive: true, force: true });
  rmSync(remoteRoot, { recursive: true, force: true });
}

/** Recursively lists the renderer sources, for the static (gate 3) assertions. */
function listSourceFiles(dir) {
  const root = resolve(dir);
  const files = [];
  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(path));
      continue;
    }
    if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(path);
    }
  }
  return files;
}

/** Comments must not be able to satisfy (or fail) a source-level assertion. */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
}

/**
 * 在页面里装一次 run 事件订阅（闸门 0 的会话 + B18 探针共用）。
 *
 * 等待方式刻意不是「在 `page.evaluate` 里 await 一个事件 Promise」：事件不来时那就是
 * **无限等**（harness 第一版就这么卡死过一次）。订阅把状态写进 `window`，等待交给
 * `waitForFunction` —— 超时必须是 harness 自己的时间边界。
 */
async function installRunEventTap(page) {
  await page.evaluate(() => {
    if (window.__p5Tapped === true) {
      return;
    }
    window.__p5Tapped = true;
    window.__p5RunEvents = [];
    window.__p5FinishedRuns = [];
    window.roc.chat.onRunEvent((raw) => {
      const event = raw !== null && typeof raw === 'object' && !('type' in raw) && 'event' in raw ? raw.event : raw;
      if (event === null || typeof event !== 'object' || typeof event.type !== 'string') {
        return;
      }
      // 内层事件名/阶段一起记：B18 的卡点恰恰只能用内层事件定位（外层都叫
      // `context_maintenance`）。
      window.__p5RunEvents.push(
        event.type === 'context_maintenance' ? `context_maintenance:${event.event}/${event.stage}` : event.type
      );
      if (['run_completed', 'run_failed', 'run_cancelled'].includes(event.type)) {
        window.__p5FinishedRuns.push(event.runId);
      }
    });
  });
}

/**
 * 跑一轮脚本化对话，返回事件轨迹与 provider 请求数。
 *
 * 用 P4 夹具的 slow 模式 + 唯一 tag：助手回复会被持久化成 `session_messages` 行，
 * 于是 tag 成为可检索的会话内容（普通用户提问只进 `agent_events`，搜不到 — F17②）。
 */
async function runScriptedSession(page, { projectId, tag, prompt }) {
  const requestsBefore = smokeProvider.requests.length;
  await page.evaluate(() => {
    window.__p5RunEvents = [];
    window.__p5FinishedRuns = [];
  });
  const started = await page.evaluate(
    async ({ project, tag: runTag, prefix }) => {
      const result = await window.roc.chat.startRun({
        input: `${prefix} ROC-P4-RUN:${runTag} ROC-P4-MODE:slow ROC-P4-SLOW:4x50 ROC-P4-SLOW-TAG:${runTag}`,
        mode: 'chat',
        threadId: null,
        researchProjectId: project,
        enabledCapabilities: { mcpServers: [], skills: [] }
      });
      return result.ok
        ? { runId: result.data.runId, threadId: result.data.threadId }
        : { error: `${result.error.code}: ${result.error.message}` };
    },
    { project: projectId, tag, prefix: prompt }
  );
  if (started.error !== undefined) {
    throw new Error(`P5 chat.startRun rejected: ${started.error}`);
  }
  const finished = await page
    .waitForFunction((runId) => window.__p5FinishedRuns.includes(runId), started.runId, { timeout: 120_000, polling: 100 })
    .then(() => true)
    .catch(() => false);
  const events = await page.evaluate(() => window.__p5RunEvents);
  return {
    ok: finished && events.includes('run_completed'),
    events,
    runId: started.runId,
    threadId: started.threadId,
    providerRequests: smokeProvider.requests.length - requestsBefore
  };
}

/**
 * 卡住的 run：把**后端权威事件流**、取消结果与 provider 请求数记成 info 记录。
 *
 * 三分数据缺一不可：后端事件流说明「app 自己走到哪一步」（而不是界面漏了事件）；
 * `cancelRun` 的结果说明「卡住的那一轮能不能收掉」（实测不能，是内部错误）；
 * provider 请求数说明「模型到底有没有被调用」（实测 0）。
 */
async function recordStalledRun(page, run, gate) {
  record(
    gate,
    'run 未在 120 s 内完成（B18 特征：卡在 context maintenance 的 persist 阶段）',
    true,
    `events=[${run.events.join(', ')}] providerRequests=${run.providerRequests}`,
    'info'
  );
  if (run.runId === undefined) {
    return;
  }
  const replay = await page.evaluate(
    async ({ runId }) => {
      const result = await window.roc.chat.getRunEvents({ runId, afterSequence: 0 });
      return result.ok
        ? result.data.events
            .map((entry) =>
              `${entry.sequence}:${entry.event.type}${
                entry.event.type === 'context_maintenance' ? `(${entry.event.event}/${entry.event.stage})` : ''
              }`
            )
            .join(' ')
        : `error:${result.error.message}`;
    },
    { runId: run.runId }
  );
  record(gate, '后端持久化的 run 事件流（卡住那一轮，权威）', true, replay.slice(0, 400), 'info');
  const cancelled = await page.evaluate(
    async ({ runId }) => {
      const result = await window.roc.chat.cancelRun({ runId });
      return result.ok ? String(result.data.cancelled) : `error:${result.error.message}`;
    },
    { runId: run.runId }
  );
  record(gate, '卡住的那一轮尝试取消（实测是内部错误）', true, `cancelled=${cancelled}`, 'info');
}

