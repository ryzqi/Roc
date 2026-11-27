# Wave 4 验证记录

2026-11-28。当前范围状态：**Verified passing**。Wave 4 的共享反馈、内容切换和流式优化已完成；构建、静态审计、单元测试、renderer 合并回归覆盖、最终布局及 15 轮独立性能采样均已验收。renderer 首轮失败和完整文件复跑结果分别记录，未将原始失败命令标为通过。

工作目录：`/Users/Apple_501/Desktop/Roc/Roc`。正式验收的 GUI、Electron 测试及性能采样串行运行，使用隔离数据目录。未更改负载数据量、操作、采样窗口或性能门槛。

验收环境：macOS 27.2.1 / Darwin 27.2.0 arm64，Apple M1 Pro（10 逻辑核、32 GiB），Electron 45.3.4、Node 26.13.1。使用普通生产 dist；性能采样期间无其它构建、测试或性能任务。布局中的超窄尺寸是一次性 Electron 窗口内的 renderer 视口模拟，原生最小窗口约束仍保留；125%/200%/400% 使用原生缩放。

## 实现范围

- 指定的 10 个导航/选择文件、12 个复制文件和 5 处计数器接入共享反馈。选择指示按实例隔离；数字从右侧稳定编号，只移动变化位，降动效直接替换。
- 复制/图标保持固定占位。成功回执 2500 ms；失败、切换内容、卸载和迟到结果不会继承成功。引用键与 BibTeX 分开管理；PDF 更换选区立即恢复当前文案和图标，旧装饰像素按降动效 100 ms 退出，按钮 DOM 保留。
- Undo 保留 130 ms 退出像素（降动效 100 ms），逻辑失效立即 inert/禁用。焦点恢复核验 owner、锚点及用户主动移焦。排队的导入仅显示任务已登记，不宣告完成。
- ErrorMotion 只对新错误身份抖动，输入/重试 DOM 保留。虚拟列表正文即时展开，降动效取消位移，警告图标和 alert 语义保留。
- FileTree、SessionList、Search 的 passive scroll 监听暂停行悬停，空闲 120 ms 恢复；选中与键盘焦点保留。
- 加载 fallback 延迟 150 ms，骨架使用 1.8 s 透明度呼吸。动作按钮使用共享加载状态，原生禁止状态与同步守卫保留。

## 内容就绪与切换

共享 `useContentHandoff` 预热目标及自动嵌套的懒加载模块，在同步原生 View Transition 回调中提交。旧内容在准备期间可操作；退出快照由浏览器管理，只有一棵业务 DOM。提交时重新检查当前项目、对象、选择与草稿守卫；过期请求、隐藏和卸载会取消。

只命名内容区域；根快照和 group 几何动画关闭，PDF/终端不缩放。普通模式 150 ms 交叉淡入及 4 px 位移，降动效 100 ms 纯透明度。出现未准备的嵌套 Suspense 时立即跳过动画；缺少 API 时正常提交。失败仍由本地 ErrorBar 和新 attempt 重试处理。

六项真实 Electron 内容切换回归通过。已检查 `.artifacts/content-handoff/native-handoff-{normal,reduced}.{json,png}`：中点 old/new 同时存在、透明度约 0.122/0.878，普通位移与降动效无位移均符合契约。

## 流式优化与诊断

Streamdown 2.8 继续负责文档分块、未完成语法修复和 memo 缓存。展示层 RAF 合并追加，权威替换与完成立即显示，卸载取消帧。没有自行按空行拆分 Markdown。

顶层 `StreamingBlock` 仅对保守字符白名单中的单行纯文本省去第二次内联解析，并由独立叶子组件对单一 Text 节点追加后缀，保留已有行排版和原生选区。列表、链接、HTML、实体、代码、语法歧义与方向/动画模式交给上游 Block。仅移除 CommonMark 丢弃的 ASCII 尾空格，NBSP 保留。默认 p/li 组件未替换，避免改变松散列表结构。叶子使用 `contain: layout style`，不做 paint 裁切和虚拟行估高。

同设备、原始 5000 历史 + 5000 SSE chunk（单段 75000 ASCII 字符）诊断：

| 普通构建候选 | 长流 RAF P95 | Layout 总耗时 | >=50 ms 长任务 |
| --- | ---: | ---: | ---: |
| 集成 RAF + containment | 17.1 ms | 1208.181 ms | 0 |
| 移除展示 RAF（已放弃） | 25.3 ms | 1233.920 ms | 0 |
| 只追加纯文本段落（已放弃全局 p override） | 16.0 ms | 378.890 ms | 0 |
| 顶层纯文本 Block + 追加 + RAF | 10.3 ms | 433.426 ms | 0 |

证据分别为 `.artifacts/mac-performance/wave4-trace-{MiCTmY,msNgOI,PifFHt,Rz2CXo}/report.json`。这些是单轮诊断，不替代五轮门禁。首轮 `.runtime/ui-wave4-diagnostic-initial.log` 因计数器将 aria-hidden 装饰数字重复读取而失败；仅修正 benchmark 的语义值读取，最终仍断言所有分页数量精确相等。

离线 trace 发现 98.5% Layout 耗时位于普通顶层任务，不能称作测高导致的强制排版抖动。独立 CPU 诊断 `wave4-trace-wbXm8G` 定位 micromark 内联解析及 remend 成本；临时 Profiler hook 已恢复。该诊断增加采样开销且出现一个长任务，明确排除于普通构建性能验收。RAF 采样不是 compositor FPS；嵌套 Layout/Paint 总量不能与 busy time 相加。

## 已完成回归与修正

- 重点组初次 47/49：内容切换 6、复制 7、Markdown 8、choice 7、library 9 全过；两个反馈断言以固定帧数等候，120 Hz 下提前结束。改按 320/160 ms 实际时长采样，保留幅度、焦点、DOM 断言；完整反馈文件随后通过。
- 消费方组初次 126/129：阅读、工件、共享懒加载重试等均通过。设置三项在原生快照仍存活时命中测试或未提交内容；测试等待 handoff 完成/目标面板提交后继续全部几何及焦点断言。完整 Settings 文件 30/30，通过原生 400% 缩放。
- 复制即时回执投影 RED/GREEN 证明旧内容不能继承成功；投影末段曾并行，仅作为回归诊断。正式验收采用后续 root 串行重点组的 7/7，不将投影用作性能证据。
- 最终流式候选完整 Markdown 文件 10/10，覆盖解析差异、安全、完成交接、36 项语法/Unicode 边界、原生选区与 Text 节点保持、替换和卸载。补强原始段落 textContent 对比后完整文件仍通过；与复制完整文件合计 18/18（`ui-wave4-final-targeted-rerun.log`）。
- 单篇文献菜单新增身份回归：A 的迟到结果不能点亮 B，重新打开 A 可显示真实回执，引用键修订后立即失效。Shift+F10 真实键盘路径的 RED 精确复现串用；绑定 scope/id/key 后完整复制文件 8/8。首次点击默认隐藏的悬停按钮导致的超时保留为测试前置失败，不算缺陷 RED。
- 日志：`.runtime/ui-wave4-focused.log`、`ui-wave4-callers.log`、`ui-wave4-settings-rerun.log`、`ui-wave4-block-markdown.log`。

## 最终验收

- `pnpm build`：通过；`.runtime/ui-wave4-accepted-build.log`。eager JS 674653 bytes / 37 文件，各 JS chunk 小于 500000 bytes，ELK 哈希通过。
- `pnpm audit:motion`：446 文件，0 violations；`.runtime/ui-wave4-accepted-motion.log`。
- `pnpm audit:design`：308 文件，已实现规则 0 violations；`.runtime/ui-wave4-accepted-design.log`。
- `pnpm test:unit`：3129 项，3128 通过、1 项既有按需离线工具链测试跳过、0 失败，exit 0；`.runtime/ui-wave4-final-unit.log`。运行在最终分段控件 UI 修正前；该修正后执行受影响完整 renderer 文件和最终构建。
- `pnpm test:renderer`：首轮 1246 项，1242 通过、4 失败；修正测试前置条件后，四个受影响完整文件复跑 59/59、exit 0，全部原失败项通过，四项修正只涉及测试；后续布局修正另通过控件/Undo/Wiki/Settings 四个完整文件 53/53，新增回归后合并覆盖 1247 项。原始命令并未 exit 0；完整命令、失败名称及合并覆盖见 [renderer 覆盖记录](wave4-renderer-coverage.json)。
- `ROC_SMOKE_TARGET=dist ROC_UI_AUDIT_DIR=.artifacts/ui-motion-wave4/layout-accepted pnpm audit:layout`：通过，783 场景、2305 次控件检查，全部 `cut=0`，无字号、命中区域或视口溢出违规。覆盖深浅主题、8 种视口、普通/降动效和原生 125%/200%/400% 缩放；日志 `.runtime/ui-wave4-accepted-layout.log`，报告 `.artifacts/ui-motion-wave4/layout-accepted/layout-audit.json`。
- 普通/降动效/业务性能各五轮：全部完成，115 个场景样本无缺失，所有采样窗口的 >=50 ms 长任务为 0；详见下节。
- `git diff --check`：通过。

完整布局首轮 783 场景、2305 控件检查，全部 `cut=0`，但深浅 380px Wiki 分段按钮被滚动条压至 21px。共享控件改为保留按钮高度并为滚动条增加外部高度；再次审计发现表单旧固定高度类仍生效，补充 `block-size: auto`。键盘 End 不揭示溢出选择也由独立 RED 复现；现仅滚动控件自身，保留外层阅读位置。新增回归覆盖真实 formInputClass、两尺寸/主题/方向，相关四个完整文件 53/53。两次失败布局证据保留在 `.artifacts/ui-motion-wave4/layout-{final,scrollbar-final}/`；修正后的完整布局通过，未降低阈值。

布局审计同步迁移到真实选择控件：跳过 ChoiceField 的 `aria-hidden` 校验 input，检查 SelectMenu 按钮和分段 radio；在检查可见性、焦点边界及五点命中前，有界等待原生内容快照结束（1000 ms）。检查阈值及裁切断言不变。

已检查最终截图 `light-knowledge-wiki-small.png`、`dark-settings-app-small.png`、`dark-native-zoom-4-settings.png`、`light-native-zoom-1.25-canvas.png` 和 `dark-management-mcp-desktop.png`，均位于 `layout-accepted/`。审计的 432 个 `hidden` 项全部来自 144 个贴边右抽屉的上/右/下三条外侧阴影；这些边与裁切父级相贴，不承担内容分层。复核截图可见抽屉左侧边界，报告没有左侧阴影隐藏或半截裁切。

## 五轮性能验收

以下命令从上述工作目录串行执行；pnpm 命令使用 `PATH='/Users/Apple_501/.local/bin':"$PATH"`。报告写入新路径，旧基线保持原样。

```bash
node scripts/performance/bench-ui-motion.mjs docs/ux-motion/after-refactor-motion.json --samples 5
node scripts/performance/bench-ui-motion.mjs docs/ux-motion/after-refactor-reduced.json --samples 5 --reduced-motion
node scripts/performance/bench-ui-workloads.mjs docs/ux-motion/after-refactor-workloads.json --samples 5 --idle-minutes 0
```

| 模式 | 独立轮数与场景 | 结果 |
| --- | --- | --- |
| 普通动效 | 5 × 8，全部完整 | 场景跨轮 RAF P95 最大 10.4 ms；>=50 ms 长任务、拖动期间持久化写入、缺失反馈均为 0 |
| 降动效 | 5 × 8，全部完整 | 场景跨轮 RAF P95 最大 10.3 ms；>=50 ms 长任务、拖动期间持久化写入、缺失反馈均为 0 |
| 业务负载 | 5 × 7，全部完整 | 5000 历史 + 5000 chunk 长流跨轮 RAF P95 10.2 ms；所有场景 >=50 ms 长任务为 0，最长任务 29.614 ms |

长流各轮 RAF P95 为 **10.1、10.2、10.2、10.0、9.9 ms**；五轮 nearest-rank P95 为最大值 **10.2 ms <16 ms**，低于实施方案记录的 25.2 ms 基线。仍使用原始 500/5000 历史和 chunk、20 次画布切换及最多 10000 条文献负载。文献 100/2000 场景的跨轮 RAF P95 为 16.7/16.6 ms；本方案的 <16 ms 门槛针对长流，不将它扩大为全部业务场景的通过声明。RAF cadence 不是 compositor FPS，也不证明物理显示满帧。

原始报告：[普通动效](after-refactor-motion.json)、[降动效](after-refactor-reduced.json)、[业务负载及内嵌子报告](after-refactor-workloads.json)、[业务指标表](after-refactor-workloads.md)。日志为 `.runtime/ui-wave4-final-{motion,reduced,workloads}-bench.log`；独立结果核验回执为 `.runtime/ui-wave4-performance-verification.json`。

三份报告均为 `status=complete`、`completedRuns=5`，无缺失或阻塞样本。核验每轮场景和原始负载数量、长任务/写入/反馈指标及长流门槛均通过。普通和降动效的 `distSha256` 一致；三份报告记录的构建清单、main/preload 及各自脚本哈希与最终工作树文件一致。报告记录 `739f815` 加未提交 Wave 4 工作树，这是采样时的真实状态；提交后不改写原始测量来源。

物理触控板、输入法候选窗、VoiceOver、实际显示刷新率和长时浸泡不由本轮短时自动化验收覆盖。
