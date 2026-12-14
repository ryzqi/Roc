# 依赖升级实施记录

## 阶段 7：最终本地工程验收

工程状态：**Verified passing**。发布资格：**Blocked, not run**。本阶段完成本地实现、ARM64 打包、隔离安装／升级／回滚和证据整理；科学质量与人工／分发验收缺口继续保留，未推送或发布。完整 36 条命令、工作目录、耗时、退出码、源码及日志 SHA256 见 [`final-verification.json`](final-verification.json)，面向使用者的变化见 [`release-notes.md`](release-notes.md)。

最终回归修复了完整 LangGraph 任务快照重复投影旧回答的问题：按子任务命名空间与消息 ID 识别已完成消息，并排除任务输入中的历史。真实图覆盖流式、非流式、多轮及连续相同回答；公开工具回执与序列化子任务错误正确投影。明确的编辑预检／研究路径校验在登记未知副作用前拒绝，实际外部派发仍保留未知效果屏障。脱敏同时覆盖认证头并保留普通科学正文。

长会话的旧页包含高度相差很大的行时，Virtuoso 的初始估算会把视口甩向底部。按可见消息和亚像素偏移恢复锚点，并在后续 Markdown 高度测量中继续保持，直到原生输入或显式返回最新接管；尾部已裁剪的历史窗口始终保留“回到最新”。确定性回归覆盖 0／100／250ms 返回时序。500 条消息真实 Renderer 检查两端可见内容和 DOM 行数；打包应用另外验证原生滚轮确实推进分页。

所有命令在仓库根 `/Users/Apple_501/Desktop/Roc/Roc` 执行，旧版性能命令的 cwd 为 `.runtime/dependency-upgrade/performance-baseline`。Python／评测 PATH 前置哈希校验的项目本地 uv 0.13.14。最终结果：

- `pnpm test:unit`：**4,747 通过／2 跳过／0 失败**。之后只把无 yield 的中断收集器改为普通函数，9 项流适配回归、完整工程 CI、P0、最终重建与打包恢复覆盖该整理。
- `pnpm evaluation:ci --output-root .artifacts/dependency-upgrade/engineering-ci-final-retry`：框架 **1,109 通过／4 跳过／0 失败**，组件 **334/334**；runtime smoke、S01、冻结检索合同与 readiness audit 全通过。工程合格不代表科学质量合格。
- `pnpm test:research-p0`：**20/20**；`node --test tests/renderer/lifecycles.test.mjs`：**122/122**；`node --test tests/renderer/smoke-storage.test.mjs`：**2/2**。更早的完整 Renderer 为 **1,462 通过／6 跳过**，property 为 **142/142**；报告明确标识这些较早快照，未宣称一次最终聚合命令跑完全部套件。
- `pnpm package:dir`：**30.16 秒**，含 skills、Renderer 边界、类型检查、构建、分块预算及 `electron-builder --publish never`；`pnpm verify:native-packaging`、`pnpm verify:arm64-only -- --strict` 通过。产物为 `release/mac-arm64/Roc.app`。
- `ROC_SMOKE_TARGET=packaged ROC_SMOKE_EPHEMERAL_STORAGE=1 node scripts/smoke-electron.mjs --full`：应用 smoke **23/23**、P4 **68/68**，224.84 秒，Renderer 错误为 0，正常关闭退出码 0。覆盖审批／拒绝、提问、取消、SIGKILL 后恢复、工具仅执行一次和 516 条消息长会话；最终 500 行夹具两端各挂载 8 行。测试密钥仅控制器／主进程持有，默认生产 Keychain 后端不变。
- `pnpm smoke:mac`、打包诊断／代码回滚、私有 `.app` 新安装与升级、`scripts/performance/drill-macos-rollback.mjs`：通过。旧依赖生成的空／1,000／10,000 事件 profile 分别验证 7 个数据库的逻辑内容、完整性与外键；Checkpoint、父链、pending writes 和中断记录新旧往返一致。未写 `/Applications` 或真实 profile。
- `node scripts/generate-tool-inventory.mjs --check`、`pnpm audit --json`：通过，所有级别漏洞均 **0**。91 条当前直接依赖／包管理器记录保持精确稳定且未弃用。

性能在相同 Apple M1 Pro／34,359,738,368 字节内存／Darwin ARM64 上串行交错运行，使用每次新建的相同空／1,000／10,000 事件 profile。初始三次的 10k 首屏绘制中位数 128→160ms（+25%）触发 5% 复核；先固定追加六对，再完整保留并合并全部九次，不筛除样本或提前停在有利结果。最终所有指标的退化均低于 5%：

| 指标（九次中位数） | 旧依赖 | 升级后 | 变化 |
| --- | ---: | ---: | ---: |
| 空 profile Renderer ready | 1,293.53ms | 1,282.32ms | −0.87% |
| 空 profile 总 Working Set | 810.9MB | 813.5MB | +0.32% |
| 10k 首屏绘制 | 160ms | 148ms | −7.50% |
| 10k 历史交互 | 160.59ms | 150.27ms | −6.43% |
| 10k 主进程 Working Set | 481.5MB | 484.6MB | +0.64% |
| 10k Renderer Working Set | 206.4MB | 205.2MB | −0.58% |
| 10k prepend P95 | 185.31ms | 186.97ms | +0.89% |

首屏静态 JS 递归依赖图为 873,395→879,174 字节（+5,779／+0.66%），未引入被禁止的 eager 依赖；不含动态 chunk、CSS 或 Worker。九次观测不构成统计显著性结论，未清 OS／文件缓存，内存是 Working Set 而非 private bytes。升级采样的 commit 字段记录父 HEAD `6ab788b`；前三次和后六次使用两个工作区构建，差异为中断收集器的无 yield 整理，依赖 pin 和 Renderer 实现相同；未记录每次可执行文件哈希。

失败原件与修复依据均保留：P4 高低行估算／延迟测量失锚、显式认证头脱敏、PID 文件尚未写完、系统 Keychain 阻塞、fixture 注入时序、MCP schema 拒绝合同，以及上下文压缩恢复夹具复用 `harness-0`。后者用两秒单场景复现，改为每个受控响应绑定持久 host request ID，原 22 场景断言与新增身份回归均通过；不放宽生产消息去重。资格报告旧路径的 EEXIST 用新的输出文件解决，旧报告保留。主动 LSP 对 5 个 TS／TSX 文件返回零诊断但均 silent-on-clean 未确认，以实际编译和运行结果确认。

尚未满足的发布条件：Scientific RAG 合格 PDF **0/45**、独立问题 **0/200**、缺冻结基线，`pnpm evaluation:scientific-rag:check --output .artifacts/dependency-upgrade/final/scientific-rag-final.json` 仍退出 **2**；Ovis 560 文件／274,701,265 字节仅通过输入完整性，未完成 CER／WER、公式／表格、独立审核和峰值内存质量评估；没有完整同条件 PDF／OCR 新旧科学基线；系统 Keychain、VoiceOver、原生 IME、大字号／高对比度、公证／Gatekeeper／自动更新验收未完成。这些是明确的发布阻塞项，未计为测试通过。

## 阶段 3：UI 与编辑器

状态：**Verified passing**（改动和完整定向回归见 [`ui-editor.md`](ui-editor.md)）。

Motion 15.0.2、Tiptap 3.35.2（统一 7 包）、Mermaid 12.4.1、Playwright 1.66.0、Babel Parser 8.1.7 均已升级并完成对应构建和浏览器／Electron 回归。KaTeX 固定在 0.18.10，满足 Tiptap Mathematics 官方 peer 范围；去掉不必要的 KaTeX peer 扩展和 `rehype-katex` 直接依赖。新增 Tiptap 编辑器往返和历史测试，保留 Mermaid worker 构建约束和数学内容的安全渲染。

在仓库根通过冻结安装、`pnpm build`、30 项 UI／打包合同、74 项 Renderer 回归、Mermaid 图表集成、Electron smoke 与完整 `pnpm audit`（0 项告警）。原有未提交的 UI 工作统一整理入本阶段提交。

## 阶段 6：依赖清理与合同修复

状态：**Verified passing**（本阶段定向检查）；完整发布回归由阶段 7 单独记录。

把 `ignoredOptionalDependencies` 迁移为 pnpm 的 `overrides` / `:optional` 选择器，保留 macOS ARM64 平台约束并消除弃用配置。为 `micromark-extension-math>katex` 增加精确 0.18.10 override，修复 GHSA-238p-pmpm-9mq7；`pnpm audit --json` 的 info／low／moderate／high／critical 均为 **0**。剩余直接依赖均有实际调用，不合并职责不同的 PDF、ZIP、CSV 组件。

官方 LangGraph SDK **1.17.1** 归档 integrity 已核验；224 个 JS/CJS 文件中，`utils/async_caller` 仍通过 pnpm 私有路径引用 p-retry 和 p-queue，不能删除修复。改为 Node 解析当前实际依赖实例，替代遍历 pnpm store；用现有 Babel parser 只识别模块语法，保留注释和普通字符串，仅允许已验证的两个入口，未知布局明确失败。回归覆盖 ESM／CJS、幂等、误匹配防护及拒绝未知子路径。

修复既有测试数据合同：schema 80、显式 vectorSearch 参数、运行能力 JSON、inspect_writing 工具入口、回执文案、仓库 Python 解释器和 kernel 清理失败后的显式 shutdown。提示块的稳定 capability 前缀放在 workspace 之前，并补充连续性断言。原生评测的无子工具策略 fixture 不再凭空期望默认权限。重新生成工具清单。

Renderer 的退出图标在动态启用减少动画时清除原生动画留下的变换；Hub／资源取消测试显式延迟 IPC 回执，覆盖真实请求仍待返回的状态。搜索设置测试原先等待系统 Keychain 授权而阻塞，改用仅进程内持有密钥的 AES-GCM backend，仍验证密文存储和 UI 行为；系统 Keychain 交互授权不在这组测试的验收范围。

仓库根执行：

- `pnpm install --frozen-lockfile`、`pnpm build`（11.49 秒）、`pnpm typecheck`、`pnpm verify:native-packaging`、`pnpm audit --json`：通过。
- 10 文件合同回归：**101/101**；4 文件 Renderer 回归：**49/49**。精确命令保存在 `cleanup.json`。
- `pnpm evaluation:native:check`：**94/94**；context／工具角色／usage 回归：**30/30**。
- `node --test tests/renderer/search-settings.test.mjs`：**6/6**；凭据服务、vault 和 secret-storage：**35/35**。
- `node --test tests/unit/native-packaging.test.mjs`：**5/5**；`node scripts/generate-tool-inventory.mjs --check`、`git diff --check`：通过。
- 主动 LSP 对最后 3 个变更文件无错误，1 clean、2 silent-on-clean 未确认。

本地证据在 `.artifacts/dependency-upgrade/cleanup*`，可提交报告见 `cleanup.json`。所有阶段 3 既有变更仍留在工作区；本阶段索引使用 HEAD 清单生成独立 lockfile，只提交依赖清理增量。完整 Renderer 基线曾超时并受 Keychain 阻塞，未将该次运行标为通过，最终全量结果由阶段 7 记录。

## 阶段 5：Python 与独立运行时

状态：**Verified passing**（运行时可复现、固定样本 OCR 和二进制执行验收）；科学语料质量评估仍有下述缺口。

uv 从 0.13.13 升至官方稳定版 **0.13.14**，同步 Python 工具和 Ovis 两份清单的归档 URL、大小、SHA256、成员路径及解压后二进制大小／SHA256。归档 14,966,628 字节，SHA256 `698daab0890891db80485b6f400c1952b322c651f0a2a0213ce933da91e6a368`，实际 `uv --version` 和 ARM64 架构核验通过；上游许可仍为 MIT OR Apache-2.0。回归增加旧 uv 0.13.13 环境拒绝与原文件不被改写的验证。

CPython **3.14.10**、MLX **0.32.5**、mlx-vlm **0.8.1**、cp314 Wheels 和 Ovis 模型 revision 保持已验证的组合。没有切换 Python ABI 或模型。全部 **67 个 Wheel** 逐条核对 PyPI 文件名、URL、大小、SHA256、Requires-Python 和撤回状态；实际下载并离线安装，NumPy／Pillow／OpenCV 原生导入通过。Tectonic 0.17.0、Vale 3.29.0、Typst 0.15.1、Pandoc 3.14 均从锁定的官方归档提取，与安装目录逐字节一致，实际版本执行和 thin ARM64 检查通过。Vale 3.31.0 已记录但不扩大本次变更。ripgrep 16.0.0 的实际执行与哈希亦核验；现有工具许可文件保留。

仓库根执行（开发命令的 PATH 注入已校验的项目本地 uv 0.13.14）：

- `pnpm build`：通过，11.37 秒。
- Python 运行时相关单元回归：**61/61**；8 文件 Python 环境／恢复／项目运行时集成回归：**54/54**，603.14 秒，含真实归档、旧身份拒绝、路径隔离和取消清理。
- `pnpm python -m unittest resources.ovis-ocr.test_prepare resources.ovis-ocr.test_infer resources.ovis-ocr.test_parse`：**49/49**；`pnpm python scripts/research/test_pin_ovis_wheels.py`：**2/2**。后者显式声明 PEP 723 `packaging==26.4`，避免依赖裸解释器恰好安装 packaging；动态模块缺失时明确失败。
- `node scripts/research/verify-ovis-packages.mjs --runtime-archives .artifacts/dependency-upgrade/runtimes --output .artifacts/dependency-upgrade/runtimes/wheels`：通过，98.93 秒；67 个真实离线 Wheel、原生导入、已有目标保留、取消后进程清理和损坏包拒绝。
- Ovis 生产安装器实际获取并校验 **851,527,565 字节**模型／Wheel，使用隔离的 `.runtime/dependency-upgrade/ovis-models` 和 `ovis-python`。初次验证器使用 Homebrew Node，Seatbelt 阻止其外部 llhttp 动态库，导致空输出；修复验证器转交 Electron 内嵌 Node，保留沙箱边界并记录原始进程错误。
- `node scripts/research/verify-ovis-production.mjs --models .runtime/dependency-upgrade/ovis-models --python .runtime/dependency-upgrade/ovis-python --source tests/fixtures/research-workflow/source.pdf --output .artifacts/dependency-upgrade/runtimes/ocr-electron`：真实 Metal OCR 通过，24.48 秒；Electron 45.7.0／Node 24.23.0，临时解析目录清理成功。随后使用 `--expected-text 'Synthetic group A mean is 2. Synthetic group B mean is 4.'` 和新的输出目录核验，规范化空白后完全一致；该次复用了验证过的解析缓存，0.81 秒，不作为冷启动速度。
- `node --test tests/integration/research-process-guard.test.mjs tests/integration/research-process-resources.test.mjs`：**25/25**，40.08 秒；真实资源限制、输出预算、超时、取消与进程回收通过。

完整精确命令、归档／二进制／Wheel 证据见 `python-runtimes.json`，本地日志在 `.artifacts/dependency-upgrade/{runtimes,runtime-fixes,ocr-electron,ocr-reference,process-guard}/`。主动 LSP：3 文件无错误，其中 2 clean、1 silent-on-clean 未确认。

限制：固定样本只证明功能和预期文字一致，不代表多栏、公式、跨页表格、扫描论文的 CER／WER、结构准确率或峰值内存已合格。现有 OmniDocBench 语料的科学评分与独立审核尚未完成；本阶段保留模型与推理依赖，不宣称 OCR 质量升级或最终发布闸门通过。

## 阶段 4：业务依赖

状态：**Verified passing**（业务依赖与真实 compact OCR 回归）。

2026-12-12 对 15 项业务依赖逐一查询官方 npm Registry 的精确版本及 `latest`。PDF.js 6.5.438、PDF-lib 1.17.1、PaddleOCR 1.2.1、ONNX Runtime 1.31.1、better-sqlite3 13.2.0、sqlite-vec 0.1.9、XML、CSV、ZIP、Canvas 与 TIFF 均保留已验证稳定版本。没有替换职责不同的 PDF 阅读／修改、ZIP 读／写和 CSV 解析／导出库。

Croner 从 11.0.1 升至稳定版 **11.1.0**，同步精确 pin、lockfile 与 integrity。上游更新修复时间字符串、时区、日期列表和共享 options 的行为；Roc 仍使用现有五字段语法校验、暂停的 Cron 实例及持久化任务队列，未改动任务数据或执行协议。

仓库根执行：

- `pnpm build`：通过，11.51 秒，包含完整类型检查和 Renderer 分块闸门。
- `node --test --test-concurrency=2 tests/unit/cron-parser-compatibility.test.mjs tests/unit/background-task-first-run.test.mjs tests/unit/research-toolchain-parse-cache.test.mjs tests/unit/research-pdf-document-reading.test.mjs tests/unit/research-pdf-raster-lifetime.test.mjs tests/unit/research-ocr-content.test.mjs tests/unit/research-document-source.test.mjs tests/unit/research-document-result-receipt.test.mjs tests/unit/database-migrations.test.mjs tests/unit/database-restore-preflight.test.mjs tests/unit/database-backup-io.test.mjs tests/unit/research-archive-libraries.test.mjs tests/unit/chat-document-text.test.mjs tests/unit/research-typescript-experiment-csv.test.mjs tests/unit/literature-document-pipeline.test.mjs`：**205/205 通过**，19.65 秒。包含解析缓存复用／失效／取消、数据库历史迁移／备份恢复、DOCX XML、CSV 字节预算、ZIP 完整性和夏令时兼容。
- `pnpm verify:native-packaging`：通过，含真实 SQLite 和 ONNX 原生边界。
- `node --import tsx scripts/research/smoke.ts --toolchain .runtime/research-toolchain/darwin-arm64 --models .runtime/research-models --output .artifacts/dependency-upgrade/business/toolchain-smoke`：通过，65.68 秒；真实离线 Tectonic、Vega 输出、PDF.js 渲染、**CoreML OCR**、中英文、多列表格及图形、原生 PDF 与 HTML 解析，工具链前后完整性校验通过。
- `pnpm install --frozen-lockfile`：通过。
- `pnpm audit --json`：0 high、0 critical、0 moderate，1 low（已有阶段 3 工作区中 `remark-math > micromark-extension-math > katex@0.16.47` 的 GHSA-238p-pmpm-9mq7）。保留问题，纳入阶段 6 治理，不将审计标为零漏洞。

业务依赖审计记录见 `business-dependencies.json`；完整本地日志为 `.artifacts/dependency-upgrade/business/`。构建在保留的阶段 3 工作区上验证，业务回归直接执行相应服务；提交只含本阶段的 Croner 和审计记录，未提交既有 UI 改动。以上不是 OvisOCR3 全语料 CER／WER 或最终发布通过证据。

依据：https://raw.githubusercontent.com/Hexagon/croner/master/CHANGELOG.md 与 `https://registry.npmjs.org/<package>/<version>`。

## 阶段 2：Agent Runtime

状态：**Verified passing**（本阶段回归）；原生评测的既有失败另列。

统一升级 `@langchain/core 1.5.4`、`@langchain/langgraph 1.7.9`、`@langchain/openai 1.8.8`、`@langchain/anthropic 1.6.9`、`langchain 1.6.11`、`deepagents 1.17.3`、MCP Client 2.5.0。在符合各自 semver 的范围内统一 LangGraph 实例，修复两份 Command 类型符号不一致的问题；没有通过类型断言绕过错误。

生产执行器改用公开的 `agent.stream()`，明确订阅 messages、updates、tasks 和 subgraphs，由适配器投影到原有 Roc 事件。真实安装包测试覆盖父子 Agent、Tool Call ID、回执、usage、内部消息过滤、取消、checkpoint 中断恢复及不重复执行副作用。模型完成回调保留 generationInfo 中的完成原因，避免旧消息流丢失 finish_reason 而放行被截断的写入。原有两项截断写入回归均通过。

文件分页保留 500 行默认值，增加 1000 行、128 KiB 单页与 4 MiB 文本硬限制；修复空文件、末尾换行和零长度页面的游标边界，二进制不使用文本分页。该限制约束返回页与分页处理；底层 delegate.readRaw 的授权、文件访问与原始读取仍由各 backend 负责。

仓库根已执行：`pnpm install --frozen-lockfile`、`pnpm build`（11.58 秒）、`pnpm audit --json`（0 漏洞）；141 项 Agent/MCP/分页/执行器定向回归全部通过，`node scripts/smoke-electron.mjs` 为 23/23。四个改变的 TS 文件主动 LSP 检查均 clean。完整命令和日志位于 `.artifacts/dependency-upgrade/agent/`。

`pnpm evaluation:native:check` 的 94 个案例中 92 个通过；usage-child-tools 和 context-prefix 两个失败在升级前的独立快照中也完全相同。它们是最终发布前待处理的既有问题，本阶段没有将其计为通过。没有变更持久化数据库格式或实际用户数据。

依据：安装版本的类型定义、DeepAgents CHANGELOG、LangGraph stream 实现，以及真实图执行回归。


各阶段只提交已验证的本地改动。阶段 0 的原有失败和测量限制见 `dependency-baseline-test-report.md`。所有检查均在仓库根运行，Python 检查使用通过 SHA256 校验的项目本地 uv 0.13.13。

## 阶段 1：基础设施

状态：**Verified passing**。

| 组件 | 原版本 | 已验证版本 |
| --- | --- | --- |
| 开发 Node pin | 26.14.0 | 26.15.0 LTS |
| pnpm | 12.25.1 | 12.29.0 |
| Electron | 45.5.0 | 45.7.0 |
| Electron 内嵌 Node（实际执行） | 24.22.3 | 24.23.0 |
| electron-builder | 26.18.0 | 26.18.1 |
| Vite | 8.4.0 | 8.4.2 |
| React Vite 插件 | 6.3.0 | 6.3.1 |
| Node 类型 | 26.6.11 | 26.6.12 |

TypeScript 7.0.2、electron-vite 6.0.0、esbuild 0.28.2 保留。新版本均核对 Registry 的精确版本、engines、peer 约束和官方发布记录；electron-builder 26.18.1 位于官方 `v26` dist-tag 和 CHANGELOG 的正常版本线，不能只根据 `latest` 或错误的 `v26.18.1` GitHub tag 判断它不存在。

安全审计发现的 tar 7 漏洞通过两条有限 override 修复：builder 的 promise/file 归档调用使用 tar 8.0.2；`@electron/rebuild` 使用已经完成 tar 8 迁移的 node-gyp 13.2.0。没有全局强换 tar，因为旧 node-gyp 的 Node Stream 接口与 tar 8 不兼容。新增真实归档回归同时覆盖 builder 解包、node-gyp 本地文件解包和 HTTP 流式下载/校验。

已执行并通过：

- `pnpm install`、`pnpm install --frozen-lockfile`。
- 从 Git 文件快照和本阶段清单创建独立、无 node_modules 的临时安装目录，执行 `pnpm install --frozen-lockfile --store-dir <仓库的本地 store>`；815 个包重新链接，原生安装和项目 postinstall 执行成功。复用内容寻址下载缓存不影响隔离安装验证。
- `pnpm build`：11.71 秒，含类型检查、Main、Preload、Renderer 和 chunk 闸门。
- `pnpm verify:native-packaging`、`pnpm verify:arm64-only`、`pnpm verify:paths`。
- `node --test tests/unit/native-packaging.test.mjs tests/unit/renderer-foundations.test.mjs tests/unit/renderer-boundaries.test.mjs tests/unit/main-kernel-startup.test.mjs`。
- `node --test tests/unit/packaging-archive-compatibility.test.mjs`：2 项通过。
- `pnpm smoke:electron`：23/23 应用 smoke 和 64/64 助手断言通过，包含 250 轮真实任务、审批/拒绝、取消、持久化崩溃恢复以及不重复执行工具；耗时 222.95 秒。
- `pnpm audit --json`：退出 0，未发现漏洞；基线的 21 项高危和 1 项中危已消除。

LSP 对本阶段 JSON/YAML/JS 的主动探测返回 0 个诊断，但 3 个文件均为无法确认干净的 silent/push-only 结果；以实际构建、运行和测试为验收依据。pnpm 12 提醒 `ignoredOptionalDependencies` 将在 pnpm 13 弃用，本次不迁移到 13，也不关闭该提示。

本地证据：`.artifacts/dependency-upgrade/infrastructure/`。用户数据未迁移；没有执行远程推送或发布。

依据：

- https://nodejs.org/en/blog/release/v26.15.0
- https://releases.electronjs.org/release/v45.7.0
- https://github.com/pnpm/pnpm/releases/tag/v12.29.0
- https://raw.githubusercontent.com/electron-userland/electron-builder/master/CHANGELOG.md
- https://raw.githubusercontent.com/nodejs/node-gyp/v13.2.0/CHANGELOG.md
- https://github.com/isaacs/node-tar/blob/main/CHANGELOG.md
