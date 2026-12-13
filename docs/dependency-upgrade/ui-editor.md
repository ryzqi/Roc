# 阶段 3：UI 与编辑器升级

状态：**Verified passing**。

Motion 升级至 15.0.2，Tiptap 7 个依赖统一至 3.35.2，Mermaid 升级至 12.4.1 并同步其私有 Worker 构建版本，Playwright 升级至 1.66.0，Babel Parser 升级至 8.1.7。KaTeX 固定于 0.18.10；检查实际安装依赖和 peer 元数据确认 `@tiptap/extension-mathematics@3.35.2` 要求的范围 `^0.16.4 || ^0.17.0 || ^0.18.0` 已满足。不再通过 packageExtensions 扩写其 peer 范围，也不强制安装 0.19.x。

移除了不再需要的 `rehype-katex` 直接依赖。ScientificMarkdown 使用现有、安全配置的 KaTeX 实例渲染 remark-math 的行内与块级公式；保留普通代码块、公式 CSS 和对未完成公式的容错。新增真实 Chromium／Electron Tiptap Markdown 往返覆盖空文档、Unicode 与 HTML 转义、表格、代码、公式，以及撤销／重做。

仓库根执行：

- `pnpm install --frozen-lockfile`：通过。
- `pnpm build`：通过，含 TypeScript 检查、Electron 各进程构建及 Renderer 分块闸门。
- `node --test tests/unit/motion-contract.test.mjs tests/unit/renderer-foundations.test.mjs tests/unit/renderer-boundaries.test.mjs tests/unit/native-packaging.test.mjs`：**30/30**。
- `node --test --test-concurrency=1 tests/renderer/tiptap-roundtrip.test.mjs tests/renderer/reading-note-guards.test.mjs tests/renderer/reading-layout.test.mjs tests/renderer/surface-motion.test.mjs tests/renderer/markdown-renderers.test.mjs tests/renderer/workspace-route-motion.test.mjs tests/renderer/feedback-motion-lifecycle.test.mjs`：**74/74**，含实际 Chromium 数学预览、恶意 LaTeX 安全、Motion reduced-motion 行为和编辑器回归。
- `node --test tests/integration/research-diagram-runtime.test.mjs`：通过，真实构建、7 类 Mermaid 图形渲染和 worker 验证通过。
- `scripts/smoke-electron.mjs`：通过。
- `pnpm why katex --json`：检查实际解析依赖与 Mathematics peer 兼容。
- `pnpm audit --json`：info／low／moderate／high／critical 均为 **0**。
- `git diff --check`：通过。

本阶段详细日志保存在 `.artifacts/dependency-upgrade/ui-resume/`。旧 UI 测试快照中的浏览器尚未安装，早期运行结果不作通过证据；升级 Playwright 浏览器后二次执行的本阶段完整回归通过。

此阶段验证覆盖 UI、编辑器、图表构建、依赖安装与应用 smoke；阶段 7 的全仓工程回归、发布候选打包和剩余验收缺口另行报告。