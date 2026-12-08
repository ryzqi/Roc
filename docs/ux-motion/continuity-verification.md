# 连续性验收矩阵

本文件维护可复用的验收标准、回归入口和运行证据要求；动效行为以[Motion Contract](motion-contract.md)为准。
历史实施步骤、调试过程与旧通过数从 Git 历史查阅。下面列出的测试入口不代表当前版本已经通过；
每次改动须在最终回复中报告实际执行范围、结果和未覆盖项，不保留单次验收记录或报告文档。

## 共同验收矩阵

在真实 macOS Electron 窗口和隔离数据根中验证受影响流程。所有适用项都需证据；不适用项说明原因。

| 维度 | 验收标准 |
| --- | --- |
| 几何与像素 | 首末帧与真实静止位置重合，交回真实元素无跳变；检查 50%、65%、75% 等中间帧的文字基线、遮挡、裁切与同心圆角。展开表面不透出底层文字，控件热区保持真实位置。 |
| 内容边界 | 覆盖长短文本、缺图、首末项、空态、异步到达、滚动后的内容与长列表；只捕获可见范围，保留阅读位置、选区、输入草稿和对象身份。 |
| 中断与竞争 | 连续点击、中途反向、旧请求晚到、卸载和项目切换均以最新有效操作为准；不排队、不锁输入，退出内容立即隔离交互。分隔条取消恢复起点，不保存中间尺寸。 |
| 捕获所有权 | 同一节点及祖先/后代捕获先结算已接受输入并释放旧画面；独立分栏可并行。迟到回调不重复提交，结束旧捕获导致根卸载时不得再启动新捕获。 |
| 焦点与原生输入 | 打开聚焦标题或首个控件，关闭按原所有权恢复焦点；真实指针、双击、右键、键盘和编辑继续作用于原控件。后台完成不抢焦点，IME 组合键不触发提交或关闭。 |
| 窗口与外观 | 检查 880 × 640、抽屉断点两侧、分栏尺寸、系统浅深主题、焦点/失焦和 DPR 2。resize、断点及分隔条尺寸变化直接落位；标题栏、交通灯和原生热区不受影响。 |
| 减少动态效果 | 进入、退出及中途切换偏好均立即取消运动变换，仅保留约 150ms opacity；定位、居中和虚拟滚动所需的结构 transform 保持。 |
| 可访问性与业务结果 | 角色、名称、选中状态、inert/hidden 与 live region 保持正确；无重复控件或播报。成功、失败、取消与恢复来自真实业务回执，动画不生成终态。 |

## 按流程选择回归

表内为主要入口；同时运行受影响调用方的业务守卫测试，检查命令选择见[开发指南](../development.md#按变更选择检查)。

| 流程 | 特有验收点 | 原生 renderer 回归 |
| --- | --- | --- |
| 选中指示与分段内容 | 同一指示元素、首末项与 Home/End；冷模块 ready 后提交，早期/晚期反向均保持草稿和宿主身份 | [selection-continuity](../../tests/renderer/selection-continuity.test.mjs)、[content-handoff](../../tests/renderer/content-handoff.test.mjs) |
| 锚定菜单与选择器 | 真实锚点与外框、碰撞定位、最后退出位置；触发器文字变宽、快速重开与键盘高亮 | [anchored-popover](../../tests/renderer/anchored-popover.test.mjs)、[popover-close-lifetime](../../tests/renderer/popover-close-lifetime.test.mjs) |
| 状态胶囊与执行记录 | 诊断只挂载一次；手动打开移入焦点，失败自动打开保留 Composer 焦点；关闭不建立模态陷阱 | [execution-timeline-motion](../../tests/renderer/execution-timeline-motion.test.mjs)、[assistant-panel-guards](../../tests/renderer/assistant-panel-guards.test.mjs) |
| 工作区面板、抽屉与对话框 | 同一外框从触发器展开；关闭立即隔离；分栏拖拽释放、Escape、pointercancel 与断点卸载 | [workspace-frame](../../tests/renderer/workspace-frame.test.mjs)、[workspace-route-motion](../../tests/renderer/workspace-route-motion.test.mjs) |
| 文献行、Inspector 与阅读器 | 共享标题、独立加载身份、列表保留文字；真实删除/撤销与 1,000 行虚拟列表不触发重叠捕获 | [library-state-motion](../../tests/renderer/library-state-motion.test.mjs)、[literature-automatic-workflow](../../tests/renderer/literature-automatic-workflow.test.mjs) |
| 知识检索与来源 | 自动与显式检索共用请求；迟到响应不覆盖新目标，失败保留结果；来源定位保留原文身份，提问不启动助手 | [retrieval-workspace](../../tests/renderer/retrieval-workspace.test.mjs) |
| 项目进入、返回与画布导航 | 实际门户实例与返回焦点、筛选和滚动；路由守卫、异步模块与分栏操作竞争 | [project-navigation-motion](../../tests/renderer/project-navigation-motion.test.mjs)、[canvas-view-loading](../../tests/renderer/canvas-view-loading.test.mjs) |
| 项目、文献、文件、会话与管理列表 | 稳定 ID、增删筛选排序、网格跨行、原生控件热区；反复置顶/取消与大集合可见行捕获 | [list-continuity](../../tests/renderer/list-continuity.test.mjs)、[project-session-layout](../../tests/renderer/project-session-layout.test.mjs) |
| 命令搜索 | 从搜索入口展开；旧快照保留期间 aria-activedescendant 与 Enter 指向同一真实结果；查询与分组失败保持隔离 | [search-continuity](../../tests/renderer/search-continuity.test.mjs) |
| Composer 附件 | 空态插入、缺预览、长文件名、连续原生删除；旧文件读取、作用域替换与外部焦点 | [attachment-continuity](../../tests/renderer/attachment-continuity.test.mjs)、[desktop-interactions](../../tests/renderer/desktop-interactions.test.mjs) |
| 披露、工具历史与反馈 | 原生 details/summary、阅读恢复、一次提交真实高度；500 行历史、字段错误与同父容器反馈竞争 | [flow-continuity](../../tests/renderer/flow-continuity.test.mjs)、[feedback-motion-lifecycle](../../tests/renderer/feedback-motion-lifecycle.test.mjs) |

跨捕获边界的改动同时运行 [view-transition-scopes](../../tests/renderer/view-transition-scopes.test.mjs)。
原生夹具共用[Electron 启动配置](../../tests/renderer/fixtures/electron.mjs)，不得用浏览器替身推导 macOS 窗口结果。

## 命令与证据

所有命令从仓库根目录运行。原生窗口检查与性能采样串行执行，避免互相影响：

```sh
pnpm build
pnpm audit:motion
# 按上表替换为受影响流程；此例检查共享捕获与布局边界。
node --test --test-concurrency=1 tests/renderer/view-transition-scopes.test.mjs tests/renderer/content-handoff.test.mjs tests/renderer/list-continuity.test.mjs tests/renderer/flow-continuity.test.mjs
pnpm test
ROC_UI_PHASE=transitions node scripts/verify-ui-ux.mjs
```

- 最终回复报告源码 commit/工作树状态、实际 Electron/Chromium、macOS、窗口与 CSS viewport、DPR、主题、动效偏好、隔离数据根，以及命令、退出码、通过/失败/跳过数。
- 最终回复说明受影响的 [S01–S35 状态合同](surface-inventory.md#按-surface-的状态审查)、操作顺序、像素检查结论与未验证项。截图或采样仅供当次审阅，审阅后清理；本文件不累积执行流水。
- 截图开关和输出路径以所选夹具为准；未开启的可选截图测试须记为跳过。全壳截图与布局断言不能替代中间帧检查，自动化 ARIA 断言不能替代 VoiceOver 听验。
- `pnpm audit:motion` 只证明[静态约束](motion-contract.md#静态约束)；交互 CSV 的源码摘要一致只证明索引有效。性能结论另按[采样协议](benchmark-protocol.md)提供相同构建和条件的报告。
- VoiceOver、真实中文 IME 候选输入、物理触控板、标题栏拖动与双击缩放、交通灯像素及未使用的硬件/电源模式均须独立实测。未执行就保留为待验证，不能沿用旧通过记录。
- 交付前清理本次生成的临时数据、截图、诊断文件、计划和过程文档；仅在用户明确要求保留特定产物时保留。不操作默认用户数据根。

## Chromium capture ordering

共享[主进程配置](../../src/main/chromium-runtime-flags.ts)禁用
`ViewTransitionDOMCallbackAfterCommit`，要求旧像素捕获完成后再更新 DOM，原生 View Transitions 仍启用。
保留该 flag 的理由是：提前执行 DOM 回调时，删除置顶图标或装饰节点可能使旧元素的
prepaint 检查报 `Prepaint layout check failed`。运行版本由本次主进程的 `process.versions` 确认。

历史源码对照保留固定的 [Chromium 156.0.8078.109 style tracker](https://github.com/chromium/chromium/blob/156.0.8078.109/third_party/blink/renderer/core/view_transition/view_transition_style_tracker.cc)：
`RunPostPrePaintStepsForElement` 的提前返回条件仅检查 `!element_data->target_element`；
[上游 main](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/view_transition/view_transition_style_tracker.cc)
在对照时还检查 `state_ == State::kOldSnapshotFrozen`。固定版本用于定位该差异；main 会继续变化，
两者均不能证明当前随包版本已包含修复或可以移除 flag。

升级 Electron 时，按实际 Chromium 版本定位同一函数并与上游核对旧快照冻结后的处理，
记录本次使用的源码版本；再用 `project-session-layout` 的连续真实置顶/移除回归复核捕获顺序，
并运行 `view-transition-scopes` 验证跨层捕获：

```sh
# 工作目录：仓库根目录
node --test --test-concurrency=1 tests/renderer/project-session-layout.test.mjs tests/renderer/view-transition-scopes.test.mjs
```

检查旧像素捕获、DOM 更新和预绘制失败，报告实际通过、失败、跳过与未覆盖项。
应用与原生夹具须共用启动配置；不恢复固定两帧等待或另建渲染层兼容动画路径。
