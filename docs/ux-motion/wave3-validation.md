# Wave 3 验证记录

工作目录：`/Users/Apple_501/Desktop/Roc/Roc`（物理路径为 `/Volumes/Macintosh HD/Users/Apple_501/Desktop/Roc/Roc`）。本阶段依次集成在 Wave 2 提交 `6c096f1` 之后；以下记录只针对真实执行的检查。完整回归已执行，失败和后续改动按完整文件重跑核对；本阶段实现与受影响回归已完成（Verified passing）。首次完整命令的非零结果仍保留；修复后的证据来自完整文件重跑。

## 实现

- `ChoiceField` 将业务选项接到共享分段器或菜单，保留必选校验、标签、禁用 fieldset 和同步写入守卫。
- 计划列出的 17 个可恢复移除文件接入六秒撤销；两个高影响操作接入默认聚焦取消的确认框。数值映射的两处移除也使用撤销。恢复只补回移除的数据，保留之后的编辑和新增行；重复指标按实际论文位置或图稿位置区分。
- 提供商根据地址或密钥前缀识别协议，允许高级手动覆盖；出版信息与监控从已有内容提供默认值。原始标识与校验哈希移入技术详情，诊断使用浮层。
- 权限收回后隐藏写入入口、停止笔记自动保存，保留草稿及明确放弃路径。异步 RSS 撤销在读取最新修订后再次检查当前权限。
- `AnchoredPopover` 在所属保留视图隐藏时关闭并释放 Escape/焦点；该规则同时保护选择菜单和技术详情。
- 最后五处业务原生选择控件已迁移；业务旋转图标已收口到共享 `ActionButton` / `StatusBadge`，共享基础组件仍负责自身加载图标。两个独立验证脚本和 PDF 性能脚本同步使用真实菜单交互。

## 已发现并修正的问题

- 隐藏视图仍保留技术详情 portal：先以回归复现，再在共享浮层修复；13 项浮层回归通过。
- 研究分组将自身脏状态当成外部锁，导致编辑后不能移除报告：改用实际保存/外部锁条件；13 项研究分组回归通过，包含移除、撤销、保留后续名称编辑和保存后的报告关联。
- 批量选择控件迁移后，测试标签同时匹配菜单、列表和占位 radio：共享 helper 精确约束为实际控件，保留调用方范围与真实键盘/鼠标操作。
- 只读笔记重新读取失败时需继续保留草稿；新增权限变化、缺失 WikiLink 与 seed 行为覆盖，13/13 通过。
- 点击包裹分段器的原生 label 会把值重置为第一项：真实回归先失败，`ChoiceField` 现改为只聚焦当前可用选项，保留选项自身和链接等交互内容的点击行为；完整选择控件组 7/7 通过。

- 质量域被移除后，其撤销按钮位于 portal，原 fieldset 锁检查会失效。新增挂起真实冻结请求的用例已复现失败；现将 pending 与草稿锁显式传入，完整文件回归已通过（最终队列第 164 项含真实挂起保存的 Undo 锁定）。
- 证据引用行恢复论文标题与定位信息，原始 ID/Hash 仍在技术详情，避免多个引用无法辨认。

## 当前已执行检查

```sh
node node_modules/typescript/lib/tsc.js --noEmit -p tsconfig.json
node --test tests/unit/provider-inference.test.mjs tests/unit/draft-undo.test.mjs tests/unit/motion-contract.test.mjs
```

两项均通过；最后控件迁移后的 root 类型检查及两个验证脚本语法检查也通过。最近阶段构建 `pnpm build` 通过（634780 eager JS bytes / 33 files，各 JS chunk 低于 500000 bytes）；`pnpm audit:motion` 为 441 files / 0 violations，`pnpm audit:design` 为 305 files / 已实现规则 0 violations。助手滚动接管修正后再次执行构建与两项审计，结果相同；最终日志位于 `.runtime/ui-wave3-stage-{build,motion,design}.log`。

Electron 回归串行执行。第一批通过的独立套件包括 authoring-tools-layout、choice-field-undo、desktop-action-guards、desktop-editor-guards、form-fields、literature-action-guards、notebook-preview、project-overview、review-studies、anchored-popover、collaboration。后续 business 队列中 reading-note-guards 13/13、model-provider-settings 10/10 通过；其他失败正在逐项核对，不能将整个队列记为通过。

运行研究相关测试须将项目所用 Python 放到 PATH 前部：

```sh
PATH='/Users/Apple_501/.local/bin':"$PATH" node --test --test-concurrency=1 tests/renderer/
```

## 完整回归与修复证据

- `PATH='/Users/Apple_501/.local/bin':"$PATH" pnpm test:unit`：最近完整运行 3129 项，3127 通过、1 失败、1 跳过（`.runtime/ui-wave3-unit-final-rerun.log`）。跳过项要求启用离线编译工具链，属于既有条件跳过。首轮的批量解析时序、Ovis 当前模型夹具、只读工具清单和科学上下文预算问题已在该轮通过；生产校验未放宽。
- 最后一项 Ovis 失败已用独立运行复现：查询计划预算为 32000 tokens，夹具读取时却使用默认 8000，导致完整表格被明确记入 `token_budget_exceeded`。夹具现在显式使用现有计划预算，并增加表格、公式存在和无遗漏断言。`pnpm exec node --test tests/unit/research-ovis-downstream.test.mjs` 完整文件 6/6 通过。修复前后日志、原始夹具和上下文保存在 `.runtime/ui-wave3-ovis-lo4ueo2g/`。
- `PATH='/Users/Apple_501/.local/bin':"$PATH" pnpm test:renderer`：首次完整运行 1204 项，1168 通过、36 失败、0 跳过（`.runtime/ui-wave3-final-renderer.log`）。受影响或失败文件逐个完整重跑，准确命令、清单和各组结果见 [渲染覆盖记录](wave3-renderer-coverage.json)，不能把存在失败的整组记作通过。
- 第一组重跑 100/108、第二组 133/135；其中已经通过的完整文件覆盖阅读布局、OpenReview 两主题 650px 裁切、资源焦点、历史协议与保留草稿、归档/取消关联权限、标题筛选与 Zenodo。OpenReview 八个状态的裁切审计均为 `cut=0`，已检查实际浅色截图。
- PDF 预览协议夹具改为 ESM 与外部依赖，匹配生产的 `createRequire(import.meta.url)` 契约；最新完整文件 7/7 通过，未修改生产 PDF 代码。
- 原生滚轮探针复现助手测量期间抢滚动：`SIZE_INCREASED` 创建的 `LAST` 重试在用户回溯后把位置从 0 拉回 16104。修复取消初始/提交跳转及旧测量重试，后续位置由原生滚动控制；保留小数像素，并在实际回到底部或显式跳转后恢复追随。修复前 trace 在 `.runtime/ui-wave3-lifecycle-scroll-probe.json`，旧源码注入的持久回归也真实失败（`.runtime/ui-wave3-lifecycle-native-red.log`）。修复后 `node --test --test-reporter=tap --test-concurrency=1 tests/renderer/lifecycles.test.mjs` 完整 110/110 通过，覆盖滚轮、Home、原生/显式回到底部与连续八步半像素位置且无反馈循环。

## 阶段结论与后续范围

全部 33 个失败或受影响的渲染文件已完整重跑通过，未结清文件为零。末组 191 项中的唯一失败是降动效断言把合法 `transform: none` 当成错误；现在同时要求无 transform 动画、opacity=1、可交互，完整 `workspace-frame.test.mjs` 6/6 通过。该变更保留正常退场运行与反向切换断言。

计划列出的 17 个可恢复移除文件均接入 Undo，2 个高影响操作文件均接入 ConfirmDialog；业务原生选择和手写旋转加载图标扫描已结清，共享基础组件继续负责自身加载状态。`git diff HEAD --check` 通过。

Wave 4 的流式性能、最终全量回归、全量布局与五轮测量将在下一阶段执行；当前记录不宣称这些指标达标。
