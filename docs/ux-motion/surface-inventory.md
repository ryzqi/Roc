# Renderer 状态合同清单

本清单维护 [UX 与动效合同](README.md)的状态编号和验收要求。
**静态索引不是可见性测试，也不是性能成绩。** 运行验收需要对应版本的新证据。

## 索引范围与复现

`interaction-matrix.csv` 是正式状态索引，按 **35 个语义合同簇**记录 `UX-Sxx` ID。
完整 JSX 控件位置通过脚本 `--list` 按需查询，不保存庞大且重复的逐控件 CSV；
每个查询条目仍有可定位的 `UX-*` ID。一个列表模板可能在运行时生成多个按钮，
共享控件内部与调用点也可能重复计数，所以数量表示**源码模板数量**，
不能称为已验收状态数或用户可见控件总数。

扫描 `src/renderer` 的全部 TS/TSX/JS/JSX 文件，以及 `src/shared/surfaces.ts`。
原生 `button/details/summary/dialog/select/input/textarea/a` 与
`ActionButton/ActionStatus/TransientStatus/PageListRow/TextField/NumberField/CheckboxField/SelectField/ModalShell/ConfirmDialog`
均纳入；`motion.*` 控件按其原生标签归类，Popover 属性、显式 `role="dialog"` 和
`onClick/onChange/onSubmit/onPointerDown` 事件节点单独记录。
路由索引同时读取 canonical `APP_VIEWS/AppSubview` 与已有 surface 分类表；
不把工件检查器或项目内工具新增为独立路由。
AST 解析失败直接报错，不跳过文件。

```sh
# 工作目录：仓库根目录
node scripts/ui-audit/index-interactions.mjs
node scripts/ui-audit/index-interactions.mjs --list --surface=S03
node scripts/ui-audit/index-interactions.mjs --write
node scripts/ui-audit/index-interactions.mjs --check
```

无参数只打印统计；`--write` 更新正式 CSV；`--check` 比较当前源码与快照。
合同 CSV 包含源码摘要、基线 commit、文件、状态要求、负责人和运行验收状态；
`--list` 补充各模板的准确行号、触发事件和可观察属性。实施后需要先审查变更，
再更新快照；不能用旧快照声称新版本已验证。
`--check` 只核对静态文件与模板摘要，不替人工运行结论背书。
`--write` 仅在所属合同源码摘要未改变时保留已填写的证据/运行状态及其基线 commit；
源码变化时恢复为待验证，避免将旧成绩带到新实现。

## 页面树与身份

```text
AppShell（唯一窗口壳）
├── 项目门户 / 新建与编辑项目
└── 当前项目
    ├── WindowChrome / ActivityRail / ContextDrawer
    │   └── 文件 / 文献 / 会话
    ├── Canvas（view-registry 懒加载）
    │   ├── 总览 / 发现
    │   ├── 文献库 / 知识库
    │   │   ├── 搜索、导入、处理、阅读 / PDF、笔记、译文
    │   │   └── RAG、Wiki、图谱、来源、监控与资源
    │   ├── 写作 / LaTeX / 文件预览 / 终端
    │   └── 运行 / 任务中心
    ├── 助手（会话、转录、Composer、工具、审批、任务状态）
    ├── 检视 / 工件 / 审阅 / 发布（项目内 inspector）
    └── OverlayHost
        ├── 设置 / 命令搜索
        ├── Git / 管理（记忆、技能、MCP、任务、Python 环境）
        └── 导入、确认与编辑浮层
```

项目身份来自 `projectId`；会话、文献、工件、任务及回执分别使用各自真实 ID。
当前 canonical 画布 view 为 `overview/library/writing/runs`，
`discover/knowledge` 为 subview；`terminal/files` 归写作工具，`tool=tasks` 规范化为
`view=runs`。旧 surface 表中的分类不能据此新增或恢复旧独立画布。
`ViewContent` 保留旧视图直到新模块 ready；隐藏资源依靠 `ViewActivity` 停止工作，
草稿守卫继续有效。媒体断点改变浮层几何，不改变业务对象。权限与副作用来自主进程；
本清单中的“建议”只指派生或只读信息，不授权目录写入、外部提交或付费调用。

## 全部合同的共同验收要求

下表是对源码状态簇的语义审查与后续验收要求，CSV 的状态列引用对应合同。
已经存在的反馈、守卫、虚拟化或焦点逻辑应复用；缺少运行证据的能力不标为通过。

- **before / trigger**：显示当前对象与可执行动作；输入由当前项目、当前选中对象、
  用户草稿或后端状态提供。派生值可建议，用户可改写。
- **pending / success**：触发立即反馈；服务动作防重复提交；完成由真实响应或事件决定。
  文献入库、解析、知识索引与发布是不同阶段，不合并为假成功。
- **failure / retry**：错误常驻可读，说明失败对象及可执行下一步；重试保留原有
  `requestId/runId/receipt/expectedRevision` 语义，不用前端动画伪造终态。
- **cancel / undo**：暂停、拒绝尚未提交的授权、取消后台请求、归档与永久删除分别说明。
  有恢复能力才提供恢复；已发生的磁盘或外部副作用不能宣称已撤销。
- **repeat / identity**：第二次开关改变当前目标，不排队等待动画；对象切换与卸载清理
  过期动画/异步引用；已退出视觉树立即 inert，不再占焦点或触发旧回调。
- **reduced motion / focus**：沿用根 `MotionConfig reducedMotion="user"` 与 CSS 抑制，
  位移/缩放落最终态；保留同等文字、图标、键盘与焦点信息。
  浮层开关沿用 `useOverlayBehavior`，失败、后台完成与动画不抢正在编辑的焦点。
- **long content**：用户滚动、编辑选区、阅读定位优先；不对整个 PDF、终端、图谱或
  虚拟列表做 FLIP，不让离屏状态驱动持续可见动画。

## 按 surface 的状态审查

所有合同负责人为 `renderer`；涉及恢复、权限和回执的事实需由对应主进程合同确认。
CSV 的运行状态仅在对应源码已有有效证据时填写；缺少有效证据时标记为待验证。
正常、失败/取消、中途第二次操作及其组合须按实际执行范围分别核验。

| 合同 / surface | before → trigger → pending → success | failure / cancel / undo | repeat / identity / focus / long content；源码依据 |
| --- | --- | --- | --- |
| <a id="s01"></a>**S01 壳体左右栏与检视区** | 关闭/内联/浮动 → 顶栏开关或快捷键 → CSS 边缘进出 → 目标栏可用。DOM/资源保活，遮罩同步过渡。 | Escape/遮罩走原关闭入口；工件脏状态仍由离开守卫决定。 | 关闭立即 inert/aria-hidden，退出中重开保留节点与草稿；断点先切几何。`app/WorkspaceLayout.tsx`。 |
| <a id="s02"></a>**S02 分栏拖拽** | 当前宽度 → 指针/方向键/重置 → RAF 视觉跟手 → 释放写一次最终宽度。 | Escape/pointercancel/分隔条卸载恢复起点，拖动中没有偏好写入；收起动作单独保存。 | 指针反向不 tween；旧作用域回调不写新项目；键盘可达且一次写入。`shell/ResizableDivider.tsx`、`app/useLayoutPersistence.ts`。 |
| <a id="s03"></a>**S03 顶栏菜单/项目切换** | 当前项目/布局 → 原生 Popover → 选项可读 → 选择项目或布局。超过 12 项提供本地题名搜索和清空。 | Escape/点击外部关闭，项目切换走草稿守卫，加载失败仍有回退。 | 打开搜索聚焦，关闭重置查询；当前项目不重复导航；原生搜索先清空、再 Escape 关闭。`shell/WindowChrome.tsx`、`shell/chrome.css`。 |
| <a id="s04"></a>**S04 画布/侧栏导航** | 当前 view/subview → 导航/快捷键 → 新模块加载，旧页保留并提示目标 → ready 后轻量遮层交接。 | 模块失败显示错误与重试，旧内容可读。 | 草稿宿主与滚动保持；共用实例隔离的 SelectionIndicator，正文不动画。`canvas/WorkspaceCanvas.tsx`、`shell/AppNavigation.tsx`、`app/ViewContent.tsx`。 |
| <a id="s05"></a>**S05 命令搜索** | 当前项目/选中对象 → 搜索快捷键 → 分组检索 → 键盘选择目标。 | 无结果给可理解空态；关闭不改变现有对象。 | CJK IME、方向键/Enter/Escape、跨对象结果隔离；长列表有界。`shell/SearchPaletteModal.tsx`、`shell/use-search-groups.ts`。 |
| <a id="s06"></a>**S06 通用浮层/确认/空态/错误** | 触发点 → Modal/Confirm → pending 禁止重复确认 → 服务完成后逻辑关闭并还焦点。 | 错误 `role=alert` 常驻；危险确认默认聚焦取消；遮罩不确认。 | 保留退出树实时读取 presence，关闭立即不可交互；恢复尝试结束后视觉卸载不再抢焦点。`shell/ModalShell.tsx`、`ConfirmDialog.tsx`、`ErrorBar.tsx`。 |
| <a id="s07"></a>**S07 新建/编辑项目** | 初始字段/已有项目 → 编辑并明确选目录 → 原生目录选择/提交 pending → 打开真实项目。新建空标题建议已选目录名，研究目标仍必填。 | 字段错误与目录选择失败单独展示；脏草稿关闭先确认；不默许目录写入。 | 手改标题和已有项目标题不覆盖；目录 picker generation 隔离旧响应；首焦点标题，语言编辑限制保持。`project/ProjectFormDialog.tsx`、`use-projects.ts`。 |
| <a id="s08"></a>**S08 项目门户/排序/归档/删除** | 搜索/筛选/最近/置顶 → 打开或操作项目 → action pending → 列表按真实结果刷新。当前 40 条增量可见。 | 删除已有确认；归档/恢复与删除后果不同；失败留原对象和错误。 | 完整集合 ≤20、同显示 ID 且行可见时局部位置过渡；大集合即使筛少也直接更新。搜索/滚动/窗口/减少动态效果取消过渡，焦点按 ID 保留。`ProjectPortalView.tsx`、`ProjectRow.tsx`。 |
| <a id="s09"></a>**S09 总览与首次任务** | 当前项目及可用资源 → 主要行动/FirstSteps → 对应任务或视图 pending → 到目标对象。清理待确认的已取消任务仍列为当前任务。 | 项目缺失/只读/加载失败说明下一步；清理未确认不提供继续研究。 | 同一入口重复触发不增加步骤；项目切换不保留错项目提示；窄窗行动可达。`project/OverviewView.tsx`、`FirstSteps.tsx`。 |
| <a id="s10"></a>**S10 文献导入** | 文件/DOI/检索/手工字段 → 自动建议与可改引用键 → 共享导入 pending → 入库回执。 | 重复候选明确选择；错误常驻；取消 file picker 不授权读取；脏草稿有守卫。 | 人工引用键及空值保持；按真实 operation 反馈，旧 session 不覆盖新对象，入库不宣称索引完成。`literature/ImportDialog.tsx`、`format.ts`。 |
| <a id="s11"></a>**S11 Zotero 导入/附件/同步** | 连接/来源/预览 → 选择与授权 → 共享读取/核对/收录 pending → 真实 receipt 与 source state。 | 文件缺失/拒绝/断链明确；取消请求等待最终回执；已请求取消不是完成。 | previewId/syncId/revision 和独立暂停/取消锁保持；来源读取只在主预览入口反馈；回执及逐项结果持久。`literature/Zotero*Panel.tsx`、`use-zotero-*.ts`。 |
| <a id="s12"></a>**S12 发现/雷达/资源/外部来源** | 查询与筛选 → 搜索/候选预览/下载 → 共享搜索及候选 pending → 真实候选或资源状态。 | 来源部分失败与截断保留；入库回执不表示全文就绪；外部提交/费用不自动授权。 | 新查询覆盖旧目标；选择、滚轮和返回焦点保持；分页/大结果不整列动画。发现及候选按各自请求反馈。`literature/DiscoverySearch.tsx`、`LiteratureCandidateReview.tsx`、`RadarBrowser.tsx`、资源面板。 |
| <a id="s13"></a>**S13 文献库** | 当前列表/选中论文 → 筛选/分页/选择 → 批量引用复制 pending → 真实复制结果。 | 空态、分页失败与重复项区分；复制错误持久，重试不清空列表。 | `BulkCitationActions` 按真实复制请求反馈；`LibraryVirtualizedRows` 的变高测量、键盘/滚轮接管与 item identity 保持。`literature/LibraryList.tsx`、`LibraryVirtualizedRows.tsx`。 |
| <a id="s14"></a>**S14 文献解析/后台知识任务** | 真实处理阶段 → 查看/重试/取消 → 当前 job ID 一处提交反馈 → 返回实际阶段。 | 错误持久；取消竞争以服务返回的 ready/cancelled 等事实为准；回执不宣称索引完成。 | 高频进度用等宽数字；不逐点动画；旧项目与 picker generation 保持隔离。`LiteratureProcessingPanel.tsx`、`PipelineProgress.tsx`、`KnowledgeJobs.tsx`。 |
| <a id="s15"></a>**S15 阅读/PDF/笔记/译文/批注** | 当前论文/选区 → 查找/高亮/翻译准备 → 共享局部 pending → 实际保存或逐段译文。 | 设置失败保留草稿；停止翻译等待当前段返回，保留实际已译段；准备原文不等于完成翻译。 | PDF 翻页、批注坐标、选区及阅读恢复不增加动效；原 busyRef 与来源/hash/revision 保持。`PdfReadingTools.tsx`、`ReadingTranslationPanel.tsx`、`PaperPdfView.tsx`、`ReadingViewBoundary.tsx`。 |
| <a id="s16"></a>**S16 RAG/Wiki** | 当前索引/页/证据 → 查询/编译/历史 → 共享检索/移交/控制 pending → 真实结果或 job 状态。 | 检索失败保留旧证据与原查询；Wiki 写入失败保留草稿；提交不表示答案/编译已完成。 | expectedRevision、BasisDigest、generation 和来源身份保持；诊断分层展示；正文/整图不动画。`RagStudio.tsx`、`WikiPages.tsx`、`WikiWorkspace.tsx`。 |
| <a id="s17"></a>**S17 图谱/科学知识/证据关系** | 当前对象/关系/邻域 → 选择/展开/来源检视 → evidence loading → 真实关系及证据。 | 缺少证据、降级与失败说明；不补造结论。 | 图谱只强调当前关系；长图谱不全图 spring；对象版本/来源不能错误共享 identity。`KnowledgeGraphView.tsx`、`GraphNeighborhood.tsx`、`Scientific*`、`Scholarly*`。 |
| <a id="s18"></a>**S18 监控** | monitor draft/当前检查 → 保存/检查/暂停/取消 → 锁定 pending → 真实检查结果。 | 取消只表示信号已接收并等待终态；错误/目标变更可见；草稿离开守卫。 | queryVersion/revision 保留诊断可查；旧检查不能覆盖新 monitor；离屏轮询遵循 activity。`MonitorEditor.tsx`、`MonitorsPanel.tsx`、`MonitorHistory.tsx`。 |
| <a id="s19"></a>**S19 写作/LaTeX/编译/同步** | 当前文件/草稿 → 保存后编译 → 共享 pending → 实际编译及哈希核验产物。 | 编译错误持久；取消等待真实终态；另存框返回 null 不提示导出成功。 | 草稿、光标、选区与保存前置保持；字符/编辑正文无新增动画。`WorkspaceCompilePanel.tsx`、`SourceEditor.tsx`、`ManuscriptSyncPanel.tsx`。 |
| <a id="s20"></a>**S20 文件树/预览/Notebook** | 当前文件 → 读取/保存 → 共享 pending → 正确预览及实际恢复点回执。 | 不可读/超限/失败保持解释与重试；脏草稿和保存锁保留；片段不可覆盖完整文件。 | 大树与预览身份保持；PDF 仍用 preview protocol；文本/Markdown 草稿与关闭焦点保持。`canvas/files/FileTreeView.tsx`、`FilePreview.tsx`、`NotebookPreview.tsx`。 |
| <a id="s21"></a>**S21 Git** | 工作树/commit draft → 刷新/提交/推送 → 共享 pending → 真正 Git 回执。 | discard 确认、失败草稿与 diff 保持；取消推送保持原生可聚焦按钮和 aria-disabled 守卫。 | 大 diff 不动画；分支/项目守卫保持；成功信息来自真实 commit/push。`canvas/git/GitPanel.tsx`、`GitBranchSwitcher.tsx`、`GitFileDiff.tsx`。 |
| <a id="s22"></a>**S22 终端** | 当前 PTY/session → 开启 → 共享启动反馈与原生字符流 → 后端连接状态。 | 启动失败与退出码可读；结束进程不表示撤销磁盘操作。 | 顶部唯一播报，overlay announce=false；xterm/PTY、隐藏恢复、选区及 IME 接线保持。`canvas/terminal/TerminalView.tsx`。 |
| <a id="s23"></a>**S23 审批/HITL/问题卡** | 等待审批/问题与明确影响范围 → 批准/拒绝/回答 → 共享 submission pending → 真实授权结果/续跑。 | 拒绝未提交授权；授权失败可重试；历史审批说明不作为 live status；不把已执行操作称为可撤回。 | runId/toolCallId/receipt 是唯一身份；重复审批防重；出现不强制滚动、不抢输入焦点。`assistant/HitlApprovalDock.tsx`、`blocks/approval-cards.tsx`、`question-card.tsx`。 |
| <a id="s24"></a>**S24 Composer/附件/模型选择** | 当前草稿/附件/模型 → 发送或移除附件 → 即时 pending，保持本次发送/回复/纠正/追加意图 → 当前消息进入真实运行。 | 发送失败保留可重试草稿；停止等待真实确认，不宣称撤销外部副作用。 | 已有 element-scoped View Transition 保持；scope、附件读取、重复提交和模式切换隔离；CJK IME、输入焦点与选区稳定。`assistant/composer.tsx`、`composer-draft.ts`、`model-picker.tsx`。 |
| <a id="s25"></a>**S25 助手转录/历史** | 当前会话/用户阅读位置 → prepend/tail/new message/定位 → history loading → 可读历史/当前消息状态。 | 历史失败保留现有转录；定位可取消。 | `react-virtuoso` 与用户滚动接管保持；当前消息状态才驱动工具 busy；历史无 busy/live；跨会话恢复不整列 FLIP。`assistant/transcript-panel.tsx`、`blocks/message-row.tsx`。 |
| <a id="s26"></a>**S26 助手科研任务进度** | 后端 task status 与清理原因 → 进度/详情/控制 → 真实 action pending → 终态留在原位置。 | 清理等待显示“正在取消”，清理失败显示“资源清理未确认”；有能力且清理确认后才继续/恢复。 | 与任务中心共用纯展示投影，底层 data-status 保留；低频数字等宽，流式变化不逐点动画；不抢读者焦点。`ResearchTaskProgress.tsx`、`task-presentation.ts`。 |
| <a id="s27"></a>**S27 工具/活动/会话/诊断** | 当前活动或 session → 披露/复制/切换/重试 → 当前消息且本身/祖先活动时局部 busy → 真实工具/会话状态。 | tool/hook/guardrail 失败可读；诊断保留证据与复制。 | 原生 details 双向展开复用；完成及历史停止 busy/live；工具 identity 不跨执行；无 token 逐字动效。`assistant/blocks/*`、`SessionListView.tsx`、`RunDiagnostics.tsx`。 |
| <a id="s28"></a>**S28 科研任务控制与诊断** | active/waiting_approval/paused 等 → 暂停/取消/继续/恢复审批 → 等待清理/恢复 → 真正 task status。跨表面共用清理状态文案。 | 取消需确认当前任务，说明不撤销已完成操作；暂停一键。cancelled 有 continuationRunId 时可能可继续，不能一律写“不可恢复”。 | running ref 防重复；身份或状态变化清除旧确认；cleanup_pending/failed 持久阻止恢复，重挂载不伪称清理完成。`research/tasks/TaskControls.tsx`、`TaskFactsPanel.tsx`、`task-presentation.ts`。 |
| <a id="s29"></a>**S29 管理/任务中心** | 当前管理领域/作用域 → 记忆/技能/MCP/任务/环境行动 → 共享 store pending → 真实结果与状态。刷新反馈与既有任务内容并存；技能读取、启停、导入、内置检查和安装按实际请求反馈。 | 删除/配置改动按真实后果确认；busy/dirty 离开守卫；失败保留草稿。清理等待归当前、未确认归失败，已确认取消才归历史。 | scope identity 隔离项目/全局；与助手任务状态一致；内置安装只在当前 source ID 旋转；原始诊断可展开，长列表和后台任务不抢焦点。`management/ManagementPanel.tsx`、`TaskCenterOverview.tsx`、`sections/*`。 |
| <a id="s30"></a>**S30 RAG 设置** | 当前配置/知识索引 → 编辑/探测/保存 → 保存与读取 pending → 真配置及收录状态。 | 原始 error 保留；探测/保存失败不丢字段；秘密不持久化到 renderer。 | 默认显示阶段、收录/剩余计数；phase/revision/generation 保留在诊断。expectedRevision 使用 settings.revision；IME/焦点/草稿保持。`settings/sections/RagSection.tsx`。 |
| <a id="s31"></a>**S31 设置全部领域** | 当前 13 分区、搜索、脏状态 → 导航/编辑/保存 → save pending → 真正配置完成。 | 重大影响确认、脏草稿关闭/重置确认与失败持久；可重试，不削弱守卫。 | 记最近合法分区，未通过草稿守卫的切换不写偏好；只保存导航 ID。弱交接保持焦点；密集表单可滚动，缩放不裁切。`SettingsModal.tsx`、`settingsRegistry.ts`、`sections/*`。 |
| <a id="s32"></a>**S32 工件/审阅/出版/生产** | 当前 artifact/version/source → 核对公开清单 → 共享核对/生成请求 pending → 真预览及后台作业回执。 | sourceHash/expectedRevision、许可及 requestId 保持；失败不清草稿；请求接受不表示 ZIP 交付完成。 | 发布清单编辑器和其它编辑/回执遵循各自合同，无全容器动画。`artifacts/StageArtifactInspector.tsx`、`ExportPublicationEditor.tsx`、`ReviewInspector.tsx`。 |
| <a id="s33"></a>**S33 共享表单/页面反馈** | idle/可编辑字段 → trigger → loading/disabled/aria-busy → 真 success 内容投影。 | 原始失败和重试保留；不持有服务/权限/草稿，不自造完成。 | unstyled 保留调用者几何/焦点；ActionStatus 单一 live region，TransientStatus 只收起真实完成。原复制计时器复用，错误/回执不新增到期。`shared/form-ui.tsx`、`action-status.tsx`、`page-ui.tsx`。 |
| <a id="s34"></a>**S34 启动/项目失败入口与选区命令** | 启动/项目读取失败 → 重试或返回门户；阅读/写作选区 → 选区命令/替换预览 → pending → 真实提案或应用到草稿。 | 项目失败仍有返回入口；拒绝提案不更改原文；选区变化时丢弃过期预览。 | Skip-to-canvas 保留；选区命令不拥有路由/Agent 状态；⌘K、IME、焦点与原选区归属保持。`app/AppShellContent.tsx`、`canvas/InlineCommandBar.tsx`。 |
| <a id="s35"></a>**S35 surface 注册/路由** | surface id/current project → query/menu intent → lazy view 或 drawer loading → 在注册位置显示。 | unknown/parked 能力不转为新 page；加载错误可重试，旧视图可读。 | 仅一个 AppShell；项目切换走守卫；tab/subview/drawer 语义一致。`src/shared/surfaces.ts`、`app/routes.ts`、`view-registry.ts`。 |

## 验收范围

按受影响合同选择正常、失败、取消和重复操作的行为回归；检查宽窄布局、浅深主题、
减少动态效果、长内容和对象切换。静态摘要一致只证明索引与源码匹配。

检查入口见[开发指南](../development.md#按变更选择检查)，动作与资源测量见
[采样协议](benchmark-protocol.md)。物理输入、系统辅助功能、真实外部服务及不同硬件
需要独立验收，具体限制见[实机验收缺口](benchmark-protocol.md#实机验收缺口)。
