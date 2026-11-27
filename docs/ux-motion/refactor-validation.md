# UI 空间与动效重构验证

实施规格：[`roc_ui_motion_refactor_plan.md`](../../roc_ui_motion_refactor_plan.md)。所有命令从仓库根目录执行，运行测试使用隔离资料根；历史基准保持原样。

## 启动前置修复

完整布局审计首次在应用初始化阶段退出，尚未产生界面测量。根因是插件清单遗漏 `research.documentImportBatch.start/list/read/retry`，而文档惰性服务已注册这些能力。补齐既有声明，不改变数据库、能力校验或导入协议。

- 回归先失败：清单包含的批量导入能力为 `[]`。
- `node --test tests/unit/research-plugin-lazy.test.mjs`：12/12 通过。
- 提交：`60e29c8`。

## Wave 1

- `pnpm build`：通过类型检查、生产构建与渲染分块门禁；eager JS 626815 bytes。
- `pnpm audit:motion`：432 个文件，0 violations。
- `pnpm audit:design`：299 个文件，已实现规则 0 violations。
- `node --test tests/unit/motion-contract.test.mjs`：7/7。
- `node --test --test-concurrency=1 tests/renderer/choice-controls.test.mjs tests/renderer/anchored-popover.test.mjs`：18/18。
- 控件验证包括键盘与 RTL、禁用项、过滤与 IME、浮层焦点归还、退出立即 inert、折叠后草稿保留及降动效。380px 原生 Electron 窗口浅色/深色裁切检查 `cut=0`，无横向溢出。截图保存在 `.artifacts/ui-motion-wave1/choices-{light,dark}.png`。
- `node --test --test-name-pattern='model popover' tests/renderer/desktop-interactions.test.mjs`：3/3。暗色右侧最窄列复现菜单向左越界 7px；先限制宽度再平移，兼顾列边界与窗口阴影留白。浅色、暗色及 Esc 路径通过。
- `ROC_SMOKE_TARGET=dist ROC_UI_AUDIT_DIR=.artifacts/ui-motion-wave1/layout-final pnpm audit:layout`：通过。覆盖两种主题、8 种窗口尺寸、普通/减少动态效果和原生 125%/200%/400% 缩放；2097 次控件检查，全部场景 `cut=0`。报告与截图位于 `.artifacts/ui-motion-wave1/layout-final/`。已检查暗色最窄助手列与浅色窄窗设置截图。
- 审计的阅读列表定位改为当前可见的 `literature-list`，兼容列表在侧栏或画布中的既有布局；仍要求唯一可见列表。

## Wave 2

阅读器四组 Inspector、二级工具浮层、翻译对照及原文字符锚点已集成；工件检查器收敛为按内容类型显示的三组导航。Wiki、RAG、关系、监控历史及窄窗设置使用共享选择控件，目标七个入口文件已无原生 `<select>`。

- 最后一次回归发现 440px 窗口的内联处理阶段挤压标题至零宽。改为 `ResourceStatus` 持有状态的浮层，关闭期间保留请求、选中阶段和失败回执。
- 实际 Electron 回归：阅读布局 12/12；文献工作区与处理 33/33；监控 15/15；补充工件/阅读 19/19；设置搜索和紧凑导航 2/2。其它受影响工件、Wiki、资源与 PDF 套件的通过记录、修正过的失败及准确命令见 [Wave 2 验证记录](wave2-validation.md)。完整设置及全仓回归留到后续控件迁移后执行。
- 集成根目录再次执行 `node node_modules/typescript/lib/tsc.js --noEmit -p tsconfig.json`、`node node_modules/electron-vite/bin/electron-vite.js build --logLevel error`、`node scripts/check-renderer-chunks.mjs`：通过，eager JS 627173 bytes / 36 files。
- `node scripts/ui-audit/audit-motion-rules.mjs src/renderer`：436 files / 0 violations；`python3 scripts/ui-audit/audit-design-rules.py src/renderer`：302 files / 已实现规则 0 violations；`git diff --check` 通过。
- 已检查暗色 420px 工件检查器、浅色 1100px 关系编辑器、暗色 640px 设置截图；阅读测试覆盖浮层开闭矩形不变、焦点、降动效、源文字符锚点及 portal 裁切。

## Wave 3

撤销与确认保护、业务选择与加载控件、技术详情及只读草稿保护已完成。完整回归发现的问题已逐项修正：33 个失败或受影响的 renderer 文件全部完整重跑通过，生命周期 110/110（含真实滚轮、Home、连续半像素滚动），最后 Ovis 单元夹具完整 6/6。最终构建、分块与两项静态审计通过。首次完整命令及修复后完整文件结果分别保留，详见 [Wave 3 验证记录](wave3-validation.md) 与 [精确命令和覆盖记录](wave3-renderer-coverage.json)。

## Wave 4

**Verified passing**。共享选择/复制/数字/错误反馈、就绪后内容切换及流式优化已完成；最终布局 783 场景、2305 次控件检查、全部 `cut=0`。普通、降动效和业务负载各五轮均完整且无 >=50ms 长任务，5000 历史 + 5000 chunk 长流跨轮 RAF P95 为 10.2ms，满足 <16ms 门槛。

最终构建、分块和设计/动效审计通过；单元 3128 通过、1 既有跳过。renderer 首轮 1242/1246，四个失败文件修正测试前置后完整复跑 59/59；最终分段控件修正再通过四个完整文件 53/53，合并覆盖 1247 项、无未解决失败。原始全量命令 exit 1 保留于记录。精确命令、变更文件、报告、截图和未覆盖的物理输入法/VoiceOver/长时浸泡边界见 [Wave 4 验证记录](wave4-validation.md) 与 [renderer 覆盖记录](wave4-renderer-coverage.json)。
