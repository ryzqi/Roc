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

## 尚待验证

Wave 2–4 尚未集成；最终全量单元/渲染回归、原生缩放、五轮动效和业务性能基准将在集成后执行。尚无证据支持流式 RAF P95 小于 16ms 的结论。
