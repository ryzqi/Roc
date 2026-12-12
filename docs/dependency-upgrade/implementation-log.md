# 依赖升级实施记录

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
