# 桌面体验基线与验收条件

基准 `af701d2`，2026-12-14，macOS arm64。按[设计契约](../../docs/design-system.md)的三条任务路径分段回放。用合成数据和隔离窗口，状态以组件、请求及仓库回读为准。以下数字只描述测试操作，不推算实际用户耗时。

## 复跑

在根目录按[开发指南](../../docs/development.md)对齐 Node、pnpm 和[科研运行时](../../resources/research-runtime/python-tools.lock.json)。构建与原生测试串行。下列文件使用临时 Electron 资料目录、隔离数据库或模拟服务，无需个人项目、模型或发布账号。

```sh
pnpm python --version
pnpm build
node --test --test-concurrency=1 --test-name-pattern='UX-[0-9]+|^T[123] ' \
  tests/renderer/{idea-plans,idea-outcomes,management-draft-guards,settings-dialog,file-preview-dialog}.test.mjs \
  tests/renderer/{project-session-layout,discovery-search,literature-processing}.test.mjs \
  tests/renderer/{paper-reader,reading-note-guards,literature-workspace-layout}.test.mjs \
  tests/renderer/{research-tasks,desktop-action-guards,authoring-tools-layout}.test.mjs
```

用 `ROC_UX_STRICT=1` 作为 `node` 命令前缀可将已复现的问题作为失败报告。默认模式下，[验收助手](fixtures/ux-baseline.mjs)只把与实测快照完全相同的差距标成 TODO，仍执行目标断言。夹具异常或其他意外差异会失败。修复后改用普通断言并移除对应快照。去掉名称筛选可连同原有版本、权限和重试检查一起跑。

基准回放共 24 项，17 项通过，7 项命中已知差距。严格模式下应核对失败用例的名称和实际值。UX-01 分别覆盖鼠标与 Enter，UX-02、03、06、07、16 各一项。UX-01、02、03 在缺少确认时即停止，确认后的断言要等对应保护实现后才能验证。其余尚未覆盖的场景见[逐项依据](#逐项依据)。

## 操作与恢复成本

每个片段从指定组件已加载时开始，到回执或回读断言为止。表中加数按下方片段顺序排列。计一次可信控件点击，包括 Enter、Space 产生的点击。Esc 单列为一次激活。填入文字、聚焦、挂载、等待和系统重读不计。重复指同一意图再次激活，含故障后的重试。只计阻断后续操作的确认框，录入表单、下拉选择、行内提示和模拟系统选择器不计。

|路径|控件激活|重复|阻断确认|手动刷新|误写|丢稿|
|---|---:|---:|---:|---:|---:|---:|
|T1 两篇均收录，查看进度|3+4+1 = 8|0|0|0|0|0|
|T1 来源限流、部分收录、处理受阻|3+5+2 = 10|1|0|0|0|0|
|T2 延迟保存|1+5+3 = 9|1|0|0|0|0|
|T2 首次保存被拒|1+6+3 = 10|2|0|0|0|0|
|T3 一次编译成功|1+1+13+2 = 17|0|1|0|0|0|
|T3 编译失败后定位并重试|1+1+13+4 = 19|1|1|0|0|0|

- **T1**　`project-session-layout` 新建项目、选模拟目录、提交，原项目和归档项不变。`discovery-search` 搜索、Space 全选可加入项、加入、查看文献库。失败时只重试 `second`，查询不变，检索共一次。`literature-processing` 展开进度，受阻时另点一次处理重试。回执只证明后台收到了请求。
- **T2**　`paper-reader` 打开合成 PDF 原文并核对解析身份和区域。`reading-note-guards` 新建阅读笔记、切到源码、输入、在首次保存前请求导航。两种场景均需第二次导航，拒写后还需手动重试一次保存。最后一次激活用于在保留的项目笔记面板选中已存笔记，回读标题和正文。文献关联从保存请求核对。`literature-workspace-layout` 单独提交检索、打开来源、返回，检查分块、检索词与原按钮焦点。
- **T3**　`research-tasks` 恢复原任务审批，`desktop-action-guards` 只允许当前审批提交一次。`idea-outcomes` 人工选择冻结方法、实验、实测和结论，刻意按 Esc 再取消关闭，随后保存并核对负值、证据和版本。这次保护检查贡献两次激活、一次确认。`authoring-tools-layout` 编译和模拟导出。失败时先定位出错行再重试，文件写入与导出各一次，重挂载全文一致。

窗口尺寸取独立回放的 `viewport`，单位为 CSS 像素。T1 依次为 1450×868、900×900、1000×668。T2 为 1100×818、720×748、1450×868。T3 为 760×648、1000×768、1000×868、1200×768。各片段用自己的项目和服务。零误写、零丢稿仅指表内片段的请求目标、次数和回读内容。跨片段连续操作、原生选目录、真实编译产物和外部服务另行验收。下方故意触发放弃、终止和刷新时的损失单独登记。

## 2026-12-15 分段复测

在 `f1fc578` 上应用本次变更，按上述命令独立回放，保持基准片段和窗口尺寸。下表对照控件激活次数。全量套件可能继承前一用例的窗口尺寸，不用来比较操作数。

|路径|正常：基准 → 复测|故障：基准 → 复测|复测结果|
|---|---:|---:|---|
|T1 检索入库|8 → 8|10 → 10|仍只重试未收录项。已收录与归档行的无效选择框从 2 个降到 0 个。|
|T2 阅读形成知识|9 → 8|10 → 10|保存成功后自动继续，重复导航从 1 次降到 0 次。拒写后保留正文，重试保存后再导航。|
|T3 研究写作|17 → 17|19 → 19|两条路径均保留 1 次刻意触发的放弃确认。编译失败后可定位重试，导出仍只执行 1 次。|

六个场景的手动刷新、误写和丢稿均为 0。这里只统计各片段，不是连续用户研究。科研 P0 另用离线工具链验证编译、PDF 与 ZIP 回读；Zenodo 使用模拟服务，不执行真实发布。合成输入与键盘断言不能代替[原生交互人工验收](../../docs/ux-motion/continuity-verification.md)。

## 保存、离开与恢复

内存草稿随持有它的组件或窗口消失。本地持久化以写入成功和回读为准。正式提交还要求核对对象、版本或请求回执。远端生效以服务端状态为准。下表按共享保护逻辑合并入口。「卸载拦截」仅表示源码在 `beforeunload` 时否决离开，单独列出的原生回放才验证了 Electron 行为。

|编辑入口|保存与可恢复范围|离开动作与焦点|窗口边界及待验证项|
|---|---|---|---|
|项目创建、编辑|内存表单，提交项目资料后按 ID 打开或更新|创建聚焦标题。取消、Esc 经 `beforeClose`，遮罩不关闭。有修改需确认，继续编辑保留标题|选择目录和提交时锁定。未见独立卸载拦截，窗口退出待测|
|方法计划、冻结说明|内存输入，保存生成计划版本，冻结需另行审核|工件关闭或 Esc 可取消，确认初始焦点在取消。直接放弃修订绕过确认，重开只见原版本|工件卸载拦截。冻结说明另有清空按钮，焦点和清空风险待单测|
|结果评估|映射和判断在内存。先持久化证据，再提交评估版本|Esc 取消保留表单。拒写后直接放弃清空字段，证据回执仍在。此时没有可聚焦的取消按钮|工件卸载拦截。丢回包能用同一请求重试，跨窗口重开待测|
|综述协议|壳内 Map 按项目与协议版本保留。保存版本和冻结分开提交|关检查器后仍能找回该版草稿。历史页可切换查看，焦点恢复待测|Map 非空即拦截卸载，重启恢复无保证|
|筛选、去重、仲裁、提取、质量评价、声明、图注和关系审核|`useArtifactDraft` 比较已保存字段，正式结果逐项提交|放弃、切换工件或跨项目经工件确认，默认聚焦取消。遮罩不关闭检查器|忙时否决，未保存时拦截卸载。各子表单的返回焦点待逐项核对|
|导出、Zenodo 准备和操作|内存编辑，重读来源后提交本地生成或准备。上传、批准和最终发布各有单独回执|工件关闭受保护。准备页直接放弃路径需另测。未知发布结果先核对操作，焦点待测|只用模拟服务。取消上传、关闭窗口均不能证明远端撤销|
|阅读笔记|内存草稿，900 ms 定时或手动按修订号写入。冲突时重试、重读或另存|新建聚焦标题。切笔记或导航被拒时留在当前面板，重读需确认。成功后原导航未继续|有修改或删除中拦截卸载。保存中再输入和只读切换有回归|
|PDF 批注、翻译设置|批注和设置各自显式保存。运行翻译与保存设置分开|关闭、替换阅读对象和导航由各自守卫处理，取消保留字段。子面板焦点待测|有修改或保存中拦截卸载，真实翻译服务未调用|
|文献导入、Zotero|录入在内存，入库、项目关联和后续处理分别检查回执|关闭、Esc、切项目需处理未提交内容。选择器迟到回包不能改新会话。确认初始焦点在取消|忙时否决，脏草稿拦截卸载。跨项目恢复和原生选择器焦点待测|
|订阅、监控、资源 DOI 与关联、Hub、OpenReview、Wiki|`useLiteratureEditor` 保留各面板输入。查询、下载与提交文献或章节分别核对|跨项目及已接入的阅读对象变更经文献确认。默认聚焦继续编辑，逐行返回焦点待测|忙时否决，未保存时拦截卸载。未测所有路由组合|
|文件预览、内联新建|内存文本，保存写本地文件并返回恢复点。截断预览不能覆盖原文|预览遮罩无效。关闭、Esc、换文件和切项目需决定。取消回关闭按钮或编辑器，确认关闭回文件树。创建中冻结文件名|预览原生刷新实测丢稿。新建表单、原生关闭和退出待测|
|LaTeX 写作|草稿在内存。手动保存、编译前保存和保存并继续写本地文件。导出另验回执|切文稿或导航可取消、放弃或保存并继续。遮罩不关闭确认，Esc 取消。错误行定位回编辑器|双窗口均有草稿时实测刷新、关闭和退出受阻。保存后重放原生动作待测|
|Git 提交与分支|提交消息由壳内 Map 保留，提交和分支操作另验仓库结果|分支确认锁住目标和已提交字段，取消或失败后可重试。原生返回焦点待测|提交草稿有卸载拦截。另一个工作区的回包不能触发新写入|
|通用设置、Hooks、提供方、模型与凭据|共用设置批量保存，高影响修改需确认。临时编辑与独立写入各有锁|遮罩不关闭。关闭、Esc、前进后退遇修改要确认。取消默认聚焦，最终关闭回设置入口|脏草稿或写入中拦截卸载。仅测合成凭据，其他窗口并发更新待测|
|记忆、MCP、后台任务配置、科研任务事实|管理草稿按作用域保留。记忆和配置写入、任务创建、事实提交分别检查|返回、替换、切面板和切项目按所属守卫确认。取消保留输入，操作中的导航被拒。任务终止另见 UX-03|管理源及任务编辑器有卸载拦截。取消后每个字段的焦点待测|
|助手输入、排队指令和审批|未发送内容按项目和会话留在内存。发送、排队、消费和批准各查主进程状态|切会话后旧派发不清新草稿。审批等待保留焦点。队列当前无撤回按钮|未发送草稿重载不持久恢复。检查点重放和实际模型领取需分别验证|

### 跨进程检查

- [导航请求](../../src/renderer/app/navigation-guard.ts)向所有守卫广播。`defer()` 各持有一次继续机会，任一 `preventDefault()` 或新请求会让旧请求失效。设置实测历史后退与前进时 Esc 都能保留输入和设置路由，写入 0 次。导入放弃不能绕过另一守卫的否决。两个真实编辑器顺序确认仍是缺口。
- [文件预览](../../src/renderer/canvas/files/FileSidebarPanel.tsx)只监听应用内导航。`file-preview-dialog` 在 Electron 对已修改的预览调用 `webContents.reload()`，没有触发 `will-prevent-unload`。跨刷新保留的请求计数为 0，重开后只见原文。损失一份草稿。
- [写作](../../src/renderer/latex/LatexPanel.tsx)双窗口各输入不同草稿。第二窗刷新和关闭时仅该窗询问，Esc 后仍可编辑。`app.quit()` 触发至少一次询问，取消后两窗都在，全文一致且写入 0 次。夹具使用独立 Electron 主入口。正式[主进程](../../src/main/index.ts)在 `close` 记录路由，在 `will-quit` 释放内核。`native-quit-guards` 另测内核与窗口生命周期。尚未覆盖一窗已同意、另一窗拒绝及真实系统快捷键。

## 逐项依据

入口相对 `src/renderer/`。末列引用本目录的 `<名称>.test.mjs`。标明「源码」的结论只确认实现路径。后续条件尚待验证。

|编号|意图、入口与状态来源|当前证据与待验证条件|回归入口|
|---|---|---|---|
|UX-01|撤销方法修订。`artifacts/IdeaPlans` 使用当前计划版本和本地字段。|空表直接结束，Esc 取消保留修改。修订时点击或 Enter 放弃均无确认，重开参数消失、观察声明从 `after_data` 回到 `before_data`、理由清空。各损失一份草稿，数据库增量 0。应先确认并允许取消。|`idea-plans`|
|UX-02|保留评估。`artifacts/IdeaOutcomeForm` 先捕获指标证据，后提交冻结版本与结果引用。|拒绝评估写入后，放弃直接清空实测、缺失选择、原因、判断和说明。评估 0 条，证据仍在，放弃新增写入 0。与已写入却丢回包的同请求重试分开测。|`idea-outcomes`|
|UX-03|暂停或终止。`management/sections/BackgroundTasksSection` 经 `use-background-tasks`、`tasks/task-store` 传 ID 给 `BackgroundTaskRepository`。|暂停和恢复各一次。再点「取消」直接写 1 次，A 变成 `cancelled`，B 不变。仅 `paused` 可恢复。需确认前重查对象，尚缺过期确认与换项目。科研任务已有独立确认。|`management-draft-guards`、`research-tasks`|
|UX-04|离开多个编辑器。`app/navigation-guard` 分发请求，每个 `defer` 独立恢复，否决或更新请求使原导航失效。|导入确认不能绕过另一守卫的否决。设置已测前进后退、延迟和否决。两份真实脏表单依次确认、第二份拒绝后的新目的地仍待测。|`desktop-editor-guards`、`settings-dialog`|
|UX-05|保留新输入。`artifacts/IdeaOutcomes`、`ReadingNotesPanel` 依赖对象身份、挂载状态及版本。|切换构思工件后旧成功不清新草稿。将笔记编辑器重挂载到项目 B 的同 ID 笔记，A 的迟到成功和失败均未改变 B 的焦点、输入、错误或保存状态。实际导航和同版本重开仍需逐入口测。|`idea-outcomes`、`reading-note-guards`、`native-state-guards`|
|UX-06|写完笔记立即检索。`literature/ReadingNotesPanel` 按修订号保存，定时器 900 ms。|有效输入后立即离开被否决。保存成功还要再次导航。保存被拒时正文保留。需验证保存期间连续改目的地只进入最后一处。|`reading-note-guards`|
|UX-07|保存文件后继续。`canvas/files/FileSidebarPanel` 持有预览目的地，`FilePreview` 持有文本与写入状态。|关闭确认可放弃或返回，缺少保存并继续。截断文件不可覆盖，拒写保留草稿。原生刷新丢稿。外改后选区及自动继续待测。|`file-preview-dialog`|
|UX-08|保护多窗口写作。`latex/LatexPanel` 收到 `beforeunload`，主进程 `index.ts` 与 `macos-host-service.ts` 处理关闭和退出。|双窗取消后草稿保留。源码中卸载分支处理后提示重试，无法辨别关闭、刷新或退出。待验一窗放行另一窗拒绝、编译中退出和原操作只重放一次。|`authoring-tools-layout`、`native-quit-guards`|
|UX-09|核对实测与计划。`IdeaOutcomeForm` 比对定义、单位、方向，指标选择和结论默认空。|已测差异、缺失原因和人工不可比判断。缺 20 项中 18 项唯一匹配、歧义及切换结果后的批量确认。不得自动创建证据或代填结论。|`idea-outcomes`|
|UX-10|恢复并加入。`LiteratureCandidateReview` 读取归档和项目关联，`use-literature-import-actions` 与 `use-literature-store` 检查 `skippedArchived`。|归档候选不可直接加入。已测部分失败只重试剩余条目。全局恢复成功而当前项目关联失败后仅重试关联仍待测。|`discovery-search`、`literature-automatic-workflow`|
|UX-11|查看最新工件。`ArtifactConsistency`、`ArtifactFigureConsistency`、`ArtifactResponseMatrix`、`ArtifactJournalCompliance`、`ArtifactImpact` 对照版本或过期标志。|源码提示手动刷新。已测陈旧审核拒绝与固定历史。缺重复通知合并、逆序读取、失败保留旧内容及只读刷新不引发重算。|`artifact-inspector`|
|UX-12|修改排队指令。`AssistantPanel` 按运行显示回执。主进程 `AgentSessionRepository` 经 `readRunInputs` 读取，`projectRunInputs` 投影，`consumeCorrections` 标记消费。|已测两会话切换、排队和消费回显、检查点去重。源码中无撤回入口，未标记消费时可能已读取。待测领取与撤回互斥及重启后实际请求内容。|`assistant-panel-guards`、[投影单测](../unit/run-input-projection.test.mjs)|
|UX-13|设置首个模型。`settings/sections/DefaultModelSection` 读写与提供方共用的 `defaultModelId` 草稿。|可键盘添加，删除已有默认项会清空引用。源码中默认选择独立分区。首次配置与主动清空的区分、并发保存拒绝待测。|`model-provider-settings`、`settings-write-guards`|
|UX-14|定位输入错误。`IdeaPlans`、`IdeaOutcomeForm`、`ReviewProtocolEditor`、`ExportPublicationEditor`、`ZenodoPreparationEditor`、`HooksSection` 使用解析结果。|源码仍有直接拼接 `issue.path`。通用字段及模型配置已有错误关联和重排测试。六个入口的错行删除、首错焦点、修正后解除关联待测。|`form-fields`、`model-provider-settings`|
|UX-15|核对发布阶段。`ZenodoOperationPanel` 读取准备、操作和批准回执。|隔离服务已测审批前披露、远端变化拒写、未知结果先查询、取消上传及归档只读。每阶段唯一主动作待验。保留独立批准及最终发布。|`zenodo-publication`|
|UX-16|只选可收录项。`DiscoverySearch` 计算批量集合，`LiteratureCandidateReview` 显示行与来源风险。|混排 4 条，键盘全选仅提交 2 条，撤稿提醒仍在。已收录和归档行共 2 个禁用选择框。待验移除后行焦点与打开操作。|`discovery-search`|
|UX-17|分辨取消的后果。`ConfirmDialog`、`ModalShell` 处理焦点与 Esc，后台任务按钮直接调用终止。|共享确认初始焦点在取消。后台任务的「取消」会终止执行，编辑取消可返回。需要逐入口核对读屏名称与返回焦点。|`desktop-interactions`、`settings-dialog`、`management-draft-guards`|
|UX-18|按需查技术细节。工件来源、运行详情及设置诊断分别读版本、事件和回执。|已测窄屏、键盘展开、匿名诊断复制失败及主题切换。长错误与长 ID 同时出现时的滚动保持、复制边界仍待测。批准必需信息应始终完整。|`artifact-inspector`、`research-tasks`、`settings-write-guards`|
