# 开发与检查

所有命令从仓库根目录执行。安装和启动见[根 README](../README.md)，Node 版本见 [.node-version](../.node-version)，pnpm、依赖及脚本以 [package.json](../package.json) 和锁文件为准。本页维护检查方法；通过结论必须来自对应代码版本的新运行。

[原生依赖准备脚本](../scripts/prepare-native.mjs)由 `postinstall` 调用，提前完成 Electron 安装器下载与校验、node-pty 准备及 arm64 ONNX Runtime 检查。安装、原生验证及打包共用环境配置：默认下载缓存位于 `.runtime/electron-cache/`（指定 `ROC_PACKAGING_RUNTIME_DIR` 时随之迁移），可用 `electron_config_cache` 指定位置；子进程保留现有环境，未显式配置时设置 `NODE_USE_ENV_PROXY=1` 和 `ELECTRON_GET_USE_PROXY=1`，使 Node 与 Electron 下载器使用已有 HTTP(S) 代理。缺少 Electron 运行时时，打包验证会通过官方安装器下载并校验。

`pnpm typecheck` 调用项目锁定的 `tsc`；构建和测试分别按现有入口转译。编译器与依赖版本从锁文件核对，开发指南不另存升级版本快照。

Python 开发脚本使用 `pnpm python <脚本.py> [参数]`，解释器检查用 `pnpm python --version`。入口只接受本地 `.py` 脚本或 Python 参数（如 `-c`、`-m`），通过 uv 运行；统一 Python 与 uv 版本读取 [运行时清单](../resources/research-runtime/python-tools.lock.json)，不接受其他版本或解释器路径覆盖，需先安装清单指定的 uv。解释器、脚本依赖缓存与工具目录均放在仓库 `.runtime/python/`，不写用户全局 uv 目录；PEP 723 脚本依赖由 uv 解析，不兼容统一版本的脚本会明确失败。`pnpm audit:design` 和 Python 测试使用同一入口。需要普通项目依赖时使用 `uv add` / `uv lock` / `uv sync --locked`，已冻结 requirements 的评测环境由 `pnpm evaluate environment` 调用 `uv pip sync --require-hashes`；不要再用全局 `pip install`。应用内项目环境的准备限制与用法见 [Python 环境](research-python-environment.md)。

[tsconfig.json](../tsconfig.json) 覆盖应用、评测、构建脚本、Electron 构建配置和随包 TypeScript 实验运行器。纯类型依赖使用 `import type` / `export type`；类型检查范围、目标与库配置以该文件为准，实际产物由各构建入口控制。

## 按变更选择检查

| 变更 | 命令与范围 |
| --- | --- |
| 文档 | 核对源码、命令参数、本地链接和锚点，运行 `git diff --check` 与 `pnpm verify:paths` |
| 类型与构建 | `pnpm typecheck`；`pnpm build` 依次执行 `check:skills`、`check:renderer-boundaries`、`typecheck`、`electron-vite build` 和 `check:renderer-chunks` |
| 阶段 Skill | `pnpm check:skills`；正文、manifest 与 catalog 必须一致，见[内置技能](builtin-skills.md) |
| IPC | `pnpm check:ipc`；合同改变后执行 `pnpm generate:ipc` 并检查调用方 |
| 领域逻辑 | `pnpm test:unit`，或选择相关 `tests/unit/*.test.mjs` |
| 属性回归 | `pnpm test:property`；生成输入、历史覆盖清单与失败复跑见[属性测试](property-tests.md) |
| Renderer | `pnpm test:renderer`；构建后执行 `pnpm check:renderer-chunks`，界面变更检查实际尺寸、键盘和主题 |
| UI 审计 | `pnpm audit:design`、`pnpm audit:motion`、`pnpm audit:layout`。布局审计会准备隔离夹具。 |
| Kernel 与插件关停 | `node --test tests/unit/kernel-rollback.test.mjs tests/unit/main-kernel-startup.test.mjs tests/unit/event-bus.test.mjs`；契约见 [ADR 0031](adr/0031-owned-runtime-drain.md)。 |
| Agent 与 MCP 生命周期 | `node --test tests/unit/chat-run-event-queue.test.mjs tests/unit/agent-active-run-lifecycle.test.mjs tests/unit/mcp-session-lifetime.test.mjs` |
| 工具目录、发现与角色 | [Agent harness 回归入口](agent-harness.md#回归与评测)；`node scripts/generate-tool-inventory.mjs --check` 核对实际工具清单 |
| 文献获取 | `pnpm test:literature-acquisition`；端到端验证见[受控工程检查](literature-evaluation.md#受控工程检查) |
| 科研生产链 | `pnpm test:research-p0`，包含构建，要求真实[科研工具链](../resources/research-runtime/README.md) |
| 系统性综述 | `pnpm test:review-workflow`，配合相关 renderer 测试 |
| 计算资源与原生边界 | `pnpm test:research-resources`、`pnpm test:research-environment-boundaries`、`pnpm test:research-native-code` |
| 评测框架 | `pnpm evaluation:check`；各套件见[评测指南](../evaluation/README.md)，离线工具菜单对照见[工具暴露评测](../evaluation/tasks/tool-exposure/README.md) |
| 原生打包 | `pnpm verify:arm64-only`、`pnpm verify:native-packaging`；打包流程见[发布指南](github-releases.md) |
| 完整本地测试 | `pnpm test`：unit、renderer 与 Electron smoke |

先完成构建，再执行依赖 `dist/` 的测试，避免构建替换文件造成读取失败。界面专项检查按下表选择。

`pnpm build` 自动执行 `check:renderer-chunks`：检查首屏静态依赖、所有 JS chunk 的 500,000 字节上限，以及已裁剪图表依赖是否重新进入产物；预算由[脚本](../scripts/check-renderer-chunks.mjs)维护。编辑器按入口拆分，Vite 的体积警告阈值保留。

私有图表 worker 按[现有格式策略](../src/shared/research-diagram-policy.ts)保留 Mermaid 的流程图（含 `graph`）、时序图、状态图、类图和 ER 图。[构建插件](../scripts/mermaid-diagram-build.ts)在 tree shaking 前裁剪其他图表及 `cose-bilkent` 布局注册项，移除未使用的 Langium 解析器；保留原有默认 ELK 布局，将上游预压缩引擎作为本地 Worker 资源独立输出，renderer chunk 仅包含轻量 API。Worker 资源单独校验字节数和内容哈希，不计入 JS chunk 预算。Mermaid 的渲染专用函数在发送给 ELK 前从 JSON 图数据中剥离。插件校验 Mermaid 版本和注册结构；升级 Mermaid 或扩展格式策略时，须同步审查插件、核对产物，并执行 `node --test tests/integration/research-diagram-runtime.test.mjs`。该测试验证全部支持格式的 SVG、PNG 和 PDF，并与同一环境的未裁剪 Mermaid 比较 PNG，覆盖子图、循环边和嵌套状态。

## 原生界面验收入口

以下命令覆盖不同的 macOS Electron 流程；先完成构建，使用隔离资料根，串行运行所选检查。命令存在不表示当前版本已通过。页面与组件约束见[设计契约](design-system.md)，动效检查与人工输入缺口见[连续性验收矩阵](ux-motion/continuity-verification.md)。

| 正常入口 | 检查的页面和浮层 | 可复跑入口 |
| --- | --- | --- |
| 项目入口与工作台 | 空项目、列表与搜索、新建编辑、近期成果、项目切换与布局、首次引导 | `pnpm audit:layout`、`pnpm smoke:electron` |
| 写作与文件 | 文稿、编译和导出、同步、文件树、各种文件预览、Git、终端 | `pnpm verify:p3-workspace` |
| 助手与会话 | 输入、模型、工具执行与审批、恢复、会话、命令面板 | `pnpm verify:p4-assistant`、`pnpm smoke:electron` |
| 发现、文献与知识 | 搜索、雷达的四个来源、追踪、资料库列表与阅读、笔记、问答、Wiki、图谱、六种导入、索引与解析 | `pnpm verify:p5-literature` |
| 设置 | 五组设置的全部面板、模型与环境选择、保存、放弃和确认 | `pnpm verify:p8-settings` |
| 任务、管理与科研成果 | 会话与任务画布、管理抽屉各分区、任务细节、审稿、综述、实验与提交成果检视器 | `pnpm verify:p9-management`、相关 `tests/renderer/` 回归 |

## 运行时、验证工具与升级边界

`src/` 是应用及已打包 CLI/Worker 的运行代码。只供测试、独立回放和评测使用的编排分别放在 `tests/`、`scripts/` 和 `evaluation/`；保留实际 CLI 和测试入口，不因移动辅助实现而移除检验能力。删代码前除静态 import 外，还要检查打包入口、动态加载、预加载、Worker、脚本和夹具。

SQLite 迁移、IPC 合同、冻结 manifest、已持久化副作用回执、证据版本与原生资源租约不按“是否新调用”决定删除。历史工具只在对应旧清单中绑定，并不保证跨 revision 恢复；见 [Agent harness](agent-harness.md#角色与兼容入口)和[数据库维护](database-storage.md)。Linux 可以运行可移植检查，不能充当 Apple Silicon、Gatekeeper、原生 OCR 或 macOS 沙箱验收。

## 测试替代行为

Electron smoke 用隔离 `ROC_DATA_ROOT` 启动，夹具入口是 [tests/smoke/lib/fixtures.mjs](../tests/smoke/lib/fixtures.mjs)。`ROC_SMOKE=1` 启用以下替代行为：

| 位置 | 行为 |
| --- | --- |
| [files-ipc.ts](../src/main/ipc/files-ipc.ts) | 文件选择返回测试工作区的 `assets/smoke-image.png` |
| [shell-ipc.ts](../src/main/ipc/shell-ipc.ts) | 原生确认框自动同意并记录请求 |
| [runtime-tools/index.ts](../src/main/plugins/runtime-tools/index.ts) | 拒绝 trusted-host 授权，返回 `trusted_host_approval_unavailable_in_smoke` |
| [chromium-runtime-flags.ts](../src/main/chromium-runtime-flags.ts) | 提供远程调试端口 |
| [macos-environment.ts](../src/main/macos-environment.ts) | 跳过登录 shell 的 PATH 采集 |
| [main-kernel-bootstrap.ts](../src/main/main-kernel-bootstrap.ts) | 标记 smoke 启动态 |

这类测试证明受控路径，真实原生对话框和外部客户端互操作需要单独运行。科研生产链的真实工具与模拟响应范围见[集成测试](../tests/integration/README.md)。

需要无人值守运行助手 smoke 时，可显式设置 `ROC_SMOKE_EPHEMERAL_STORAGE=1`。仅 [smoke 存储 fixture](../tests/smoke/lib/storage-fixture.mjs) 通过 Playwright 主进程求值替换该测试进程的加密接口，使用 AES-GCM；控制器保留临时密钥以支持同一轮 P4 重启，密钥不写盘、不进入 Renderer。fixture 检查 `ROC_SMOKE=1` 与当前隔离 `ROC_DATA_ROOT`，默认仍使用系统 Keychain。重启时仅暂存临时 profile 中已有的加密凭据文件，接口安装成功后原样恢复，避免启动后台任务先访问系统 Keychain；启动失败也恢复原文件，冲突则明确报错。smoke 与 P4 报告的 `storage` 字段区分这两种模式；临时加密模式不构成系统 Keychain 授权、密钥轮转或分发验收证据。

## 性能、科学质量与外部服务

日常回归保留行为和资源计数断言，性能重复采样按需开启：`config-snapshot` 与 `embedding-batch` 默认各跑两轮，`paper-reader` 的同页选区默认执行十次。分别设置 `ROC_PERF_CONFIG_REPORT`、`ROC_PERF_EMBEDDING_REPORT`、`ROC_PERF_PDF_REPORT` 为新的 JSON 输出路径，再运行对应测试文件，即恢复二十轮采样（PDF 共一百次选区）并生成报告。Embedding 的纯归一化计时也仅在报告模式执行。

性能方法集中在[性能测量](research-performance.md)。文献抓取和离线相关性评估见[文献评测方法](literature-evaluation.md)；Scientific RAG 的数据资格和对照方法见[专题索引](scientific-rag/README.md)。工程 fixture、执行成功和来源校验分别提供不同证据，不能代替独立科学评价。

| 范围 | 额外准备与证据 |
| --- | --- |
| 真实模型及完整科研质量 | 冻结资料、问题、模型、工具、预算和评分合同，独立人工参考与原始运行证据；要求见[评测指南](../evaluation/README.md) |
| Python | 对应真实解释器、环境与锁文件；受控探针只证明其覆盖的执行边界 |
| Zotero | 真实客户端、原生文件选择和附件互操作 |
| Provider / Hugging Face / OpenReview | 目标服务与具体资源的访问条件、真实请求/响应；服务合同 fixture 不证明公网可用性 |
| Zenodo | 官方 sandbox 的隔离账号及目标授权；公开发布需要具体包和远端目标的独立批准 |
| 外部 Trace | 接收目标、允许字段与传输授权；本地导出不能证明远端接收 |
| 性能代表性 | 扫描 OCR、真实用户库、缓存状态与真实服务负载；小样本工程测量不能外推全部工作负载 |

## 应用日志查询

主进程和插件共用 `<数据根目录>/logs/app.jsonl`，新记录采用 `LogRecordV1`。插件事件可用
`pluginId` 或稳定的 `eventName` 过滤。队列达到上限时优先保留高等级日志。诊断检查里的「日志写入」
显示本次启动累计写入、排队、丢弃和写入或轮转失败计数。

```sh
pnpm logs:query --runId <run-id>
pnpm logs:query --traceId <trace-id>
pnpm logs:query --eventName sqlite.query.slow --since 2026-12-04
pnpm logs:query --data-root /path/to/isolated-data --service ipc
```

查询读取 `logs/` 下的当前文件和普通、gzip 归档，并使用 `LogRecordV1` 的顶层字段匹配。独立数据目录也可通过
`ROC_DATA_ROOT` 指定。Agent 每个执行阶段沿用同一个 `runId`，IPC 请求和后台操作通过
`traceId` 和 `requestId` 关联。SQLite 日志记录语句指纹和耗时。模型、工具和 Python 进程用
状态、错误码、耗时与计数描述运行过程。完整的执行事件与回执仍通过原有任务诊断读取。

## 运行产物

生成目录按需创建，不要求保留空目录；`pnpm verify:paths` 只检查仓库必需输入。清理前先退出占用目标的开发、测试、打包进程，逐项核对路径和用途。

| 路径 | 用途与清理边界 |
| --- | --- |
| `dist/`、`release/` | 编译和打包输出；无需保留该构建时可删除。分别用 `pnpm build`、`pnpm package:mac` 重建，依赖产物的检查须先构建。 |
| `.artifacts/` | 测试截图、日志与专项输出；可删除已结束且不再用于验收、对照或独立重评分的批次，测试会重建各自输出。科研审核材料的 `sourcePins` 若引用某批次，按评测输入保留，见[评测保留规则](../evaluation/README.md#保留与验证)。 |
| `.runtime/pnpm-cache/`、`.runtime/pnpm-store/` | 包元数据缓存与依赖内容存储；缓存可重新获取，store 优先用 `pnpm store prune` 回收。清理后再次安装可能需要网络；`node_modules/` 是当前开发依赖。 |
| `.runtime/python/` | uv 管理的开发解释器、缓存与脚本依赖。退出占用进程并确认评测环境不再引用其中解释器后可清理；删除整个 checkout 时一并移除。再次运行 `pnpm python` 会按清单重建。 |
| `.runtime/research-toolchain/`、`.runtime/research-models/` | 构建、解析与原生 smoke 的实际输入，不能当临时文件整目录清空；准备方法见[科研运行时](../resources/research-runtime/README.md)。 |
| `.runtime/` 下其他子目录 | 按所属命令判断；已结束的临时工作区、废弃工具副本和空目录可清理。数据库迁移目录若含快照或备份，按[数据库维护合同](database-storage.md)保留。 |
| `evaluation/` | 定义与源码保留；下载来源、语料、审核材料、有效运行证据分别按[评测保留规则](../evaluation/README.md#保留与验证)处理，不能整目录删除。 |
| 根目录 | 保留源码入口、构建配置、锁文件、维护文档和本机工具配置；`.DS_Store` 与本次工作产生的临时文件可清理。 |

完成普通构建并准备好科研工具链后，可以在新的验证根生成候选包：

```sh
ROC_VERIFY_ROOT="$(mktemp -d "$PWD/.runtime/mac-verify-XXXXXX")"
ROC_VERIFY_ROOT="$ROC_VERIFY_ROOT" \
  ROC_PACKAGING_RUNTIME_DIR="$ROC_VERIFY_ROOT/build-runtime" \
  node --input-type=module <<'NODE'
import {createPackagingEnvironment, runCommand} from './scripts/lib/native-packaging.mjs';
process.exit(runCommand('pnpm', [
  'exec', 'electron-builder', '--mac', '--dir', '--arm64', '--publish', 'never',
  '--config', 'electron-builder.yml',
  '--config.directories.output=' + process.env.ROC_VERIFY_ROOT + '/package'
], {cwd: process.cwd(), env: createPackagingEnvironment()}));
NODE
ROC_SMOKE_ARTIFACT_DIR="$ROC_VERIFY_ROOT/smoke" \
  ROC_SMOKE_RUNTIME_DIR="$ROC_VERIFY_ROOT/smoke-runtime" \
  node scripts/smoke-mac.mjs "$ROC_VERIFY_ROOT/package/mac-arm64/Roc.app"
```

`ROC_PACKAGING_RUNTIME_DIR` 重定向打包缓存和临时目录，源工具链仍读取
`.runtime/research-toolchain/`；默认继续使用 `.runtime/`。直接调用 electron-builder
时也要传入 `createPackagingEnvironment()`，使主命令与 hooks 使用同一临时根。两个 smoke 参数分别
重定向报告和隔离资料根，默认目录行为保持。核验后只清理本次验证根，
既有 `release/` 与资料根保留。全量测试的 `TMPDIR` 应放仓库外，语料物化器
会拒绝仓库内输出；源码 bundle 则使用仓库内 `.runtime/tmp/` 以解析本地依赖。

重跑使用新的输出路径，并检查参数及全部输入。固定结果 JSON 不能代替原始输入或当次执行；缺少原始资料时不能续跑、比较或独立重评分。清理输出后不再据旧报告声明当前验收通过。
