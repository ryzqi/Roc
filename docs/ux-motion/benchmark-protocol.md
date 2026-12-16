# UX 与动效采样协议

生产构建与独立采样沿用 [现有性能协议](../research-performance.md)。本协议补充短动作窗口；RAF、合成帧和实际屏显分别报告。

## 固定条件

- 普通 `pnpm build` 的 `dist`，拒绝 `.vite/profiling-build.json`。Profiler 构建只用于定位，不能混入成绩。
- 记录源码 commit、lockfile SHA256、完整 dist SHA256、采样器/夹具摘要与工作树状态。
- 记录 macOS、芯片、内存、Electron/Node、显示尺寸/缩放、可获取的物理刷新率、当前电源设置与供电状态。读不到的字段保留 `null`，不得用 RAF 频率猜物理刷新率。
- 原生内容区固定 1440×900；缩放 1 为宽布局，缩放 2 为 720×450 CSS 抽屉布局。记录每个场景实际 CSS viewport 和 `devicePixelRatio`。
- 每轮新 Electron 进程、隔离数据根、克隆夹具；串行五轮。保持电源、显示设置与并发负载一致，不清 OS 文件缓存，不改系统节能配置。
- 本地 scripted provider 只验证真实 IPC/流式状态，不能推导外部模型、搜索或文献服务延迟。

## 最小动作集

| 场景 | 动作与观察 | 功能约束 |
| --- | --- | --- |
| `project-reorder` | 100 项夹具过滤至约 11 项，列表置顶/取消五次 | 大集合筛选场景；按稳定 ID 衔接可见项，记录实际 mounted 行数。完整集合与快速反向另用 Renderer 回归验证 |
| `project-menu` | 项目菜单打开/关闭五次，60ms 间隔 | 按固定间隔反向，不等待前次过渡结束；实际时序以共享预设和采样记录为准 |
| `sidebar-reverse` | 窄 CSS 窗左抽屉打开/关闭五次 | 触发器可达，退出后不保留交互；观测第一处可见样式变化 |
| `assistant-reverse` | 窄 CSS 窗助手打开/关闭五次 | 同一身份反向操作；不得把进入完成当下一次点击前提 |
| `assistant-reverse-keyboard` | 同一窄窗，真实 ⌘L 打开/关闭五次 | 独立键盘路径；不能补齐被阻断的鼠标样本 |
| `divider-drag` | 20 个真实 pointermove，朝合法范围内移动 60px，逐帧推进，释放 | 宽度直接跟手；记录拖动区间内与总偏好写入次数 |
| `divider-escape` | 相同的 20 点轨迹，方向随起点校准，Escape 后释放 | `aria-valuenow` 精确回到起点；不把已到边界的无变化输入当缺反馈 |
| `stream-completion` | 已有 500/5000 条历史，真实 Enter 提交，500 个本地 SSE chunk 后完成 | 终态必须来自 `run_completed`；一轮一个请求；DOM 消息行数 <100 |

这些断言确认采样路径有效；存储次数、帧耗时和长任务分别记录。报告包含
主进程 `process.versions`，运行中的 Chromium 版本以该字段为准。
项目菜单、侧栏、助手开关及准备阶段的关闭操作共用 `clickPointer`：先在 CSS 坐标核验按钮中心，再聚焦真实 BrowserWindow，用 `getContentBounds().width / CSS viewport.width` 得到 `effectiveScale`，将 CSS 中心乘该比例并取整，通过 Electron `webContents.sendInputEvent` 发送 `mouseMove`、左键 `mouseDown` / `mouseUp`（`clickCount=1`）。每次读取 `webContents.getZoomFactor()` 仅作为 `reportedZoom` 记录。

菜单/抽屉场景保留每次 CSS 命中几何、`reportedZoom`、`effectiveScale`、`nativeContentSize` 和原生整数坐标，以及 probe 捕获的可信 `pointerdown` 目标与 CSS 坐标；要求次数、目标一致，坐标偏差≤1 CSS px，以容纳取整误差。助手按钮中心不可达时保留命中几何，将鼠标场景记为 `blocked`，整个系列不提供部分成绩，继续独立键盘和其他场景。`divider-drag` / `divider-escape` 在 zoom=1 下沿用 Playwright `page.mouse` 拖拽；项目列表与流式准备仍用原有 Playwright 操作。禁止强制点击。

置顶观察按钮本身的选中态与位置，抽屉和菜单观察移动的外框。帧间隔按 RAF 时间戳统计，
反馈耗时在 RAF 回调读到变化时用 `performance.now()` 计算，包含回调等待时间。
准备下一次点击时继续观察上一次输入，直到下一次可信输入或窗口结束才登记缺样。
比较不同采样器版本时应分开报告反馈耗时与缺样数。
长列表场景的 `afterFirstWheelMs` 从首次滚轮事件统计到场景结束，单列加载后的滚动区间。
`slowFrames` 保留超过 50ms 时最近一次输入类型、页面可见性和焦点，用于排查偶发停顿。

## 命令与交付

从仓库根执行，每次显式提供尚不存在的报告路径；下面的路径已存在时换一个新名称。
`bench-ui-motion.mjs` 的省略路径默认值仍位于 `docs/ux-motion/`，复跑时使用 `.artifacts/`，避免将单次结果写入规范目录：

```sh
pnpm build
node scripts/performance/bench-ui-motion.mjs .artifacts/roc-motion.json --samples 5
node scripts/performance/bench-ui-motion.mjs .artifacts/roc-motion-long.json --samples 5 --history-messages 5000 --stream-chunks 500
node scripts/performance/bench-ui-motion.mjs .artifacts/roc-motion-reduced.json --samples 5 --reduced-motion
node scripts/performance/bench-ui-workloads.mjs .artifacts/roc-ui-workloads.json --samples 5
node scripts/performance/bench-repeated-workloads.mjs .artifacts/roc-pdf-turns.json --samples 5 --workload pdf
```

同次比较须使用相同构建模式、硬件、夹具和采样条件；实机覆盖限制见[实机验收缺口](#实机验收缺口)。

脚本不 build，不覆盖已有报告。启动环境复用 `benchmarkChildEnvironment`，清理开发 Renderer URL、Electron Node 模式与旧 `ROC_PERF_*` 标记。只保留指定正式 JSON；短 CDP trace 在内存聚合，临时数据根、模块 bundle 和诊断文件在 `finally` 清理。不得并发运行采样、布局审计或另一套 Electron 测试。已有长内容/长期资源采样按需使用 `bench-ui-workloads.mjs`、`bench-repeated-workloads.mjs`，不在每个低风险阶段全量重复。

`report.calibration` 是采样器内固定的历史坐标诊断背景，不是本轮重新测量的结果，也不证明当前阻断已经消除。
本次成绩与输入校验以 `runs`、逐场景样本、阻断状态和本轮 `host.runtimeVersions` 为准；升级后按相同输入路径复核。

## 指标解释与门槛

- `rafP95Ms` / `rafP99Ms` / `rafOver50Ms`：动作窗口 RAF 间隔。60Hz 起始目标 P95≤20ms、P99≤34ms，>50ms 每次解释；不是实际显示 FPS。高刷另按真实刷新率建立预算。
- `feedbackP95Ms`：可信输入到目标 DOM/样式发生变化后的首个 RAF。属于可绘制机会代理；目标≤100ms。`feedbackMissing` 必须单列，缺样本不视作通过。实际输入到屏幕呈现需录屏/CDP 展示事件或 Instruments 独立核验。
- `longTaskCount` / `longestTaskMs`：现有 CDP `CrRendererMain` 顶层任务；不能仅凭增长归因到动画。嵌套 Layout/Paint 单列。
- `duringDragWrites`：pointerdown 至 pointerup/cancel/Escape 期间 `roc.ui.workspace.layouts` 写入；要求 0。`workspaceWrites` 给出含释放在内的总次数。
- Heap、DOM 和 Electron process metrics 是点采样；五轮无增长不能证明长时无泄漏。流式与虚拟列表的 mounted 行数是功能门禁。
- 每场景每轮一个汇总样本；五轮的跨轮 nearest-rank P95 即最大值。报告保留全部五轮和缺样本，不能将数百个内部 RAF 当数百次独立运行。
- 每场景分别报告 `completedRuns`、`blockedRuns`、`missingRuns`。完成五轮但仍有阻断时，总状态为 `complete_with_blocked_scenarios`，不表示全场景通过。必须用同一鼠标路径确认阻断已消除，键盘成绩不能替代。
- 鼠标助手系列的初始命中检查与系列中不可达时的命中检查分别保留；记录开关状态、两次几何和系列已尝试/已完成输入。只有 CSS 命中检查明确不可达时记录 blocked；原生输入目标或坐标核对失败、状态断言及其他错误继续失败退出。

## 实机验收缺口

每份报告仅覆盖实际使用的设备与供电状态。60Hz/120Hz、低功耗以及另一代 Mac 分别建立报告；没有硬件或明确授权的系统状态切换时标记待验证。物理触控板、中文 IME、VoiceOver、真人任务感知与录屏需独立完成。禁止以布局测试全绿、普通 RAF 达标或旧版启动基线替代这些结果。
