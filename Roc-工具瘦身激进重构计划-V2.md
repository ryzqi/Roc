# Roc 工具系统 V2　破坏性重构与删除计划

[ryzqi/Roc · main · c02d1089](https://github.com/ryzqi/Roc/tree/c02d1089b1aef62bf5b66126a77f1eee2309bf9d)　｜　2026-12-17　｜　设计提案，尚未实施

## 1　决定与代价

**建议切断旧工具执行兼容，把聊天和任务侧 86 个有效内置工具收至 35 个，阶段 Worker 从 43 个收至 27 个。删掉整套按工具做向量检索、BM25 排名、依赖展开与旧规则回退的实现。** 默认只给模型当前工作需要的一小组工具。复杂操作交回负责保存状态和审批的应用服务。

这次改变三个产品行为。

- 旧版未结束的 Run 不在 V2 自动续跑。历史会话、文件、科研数据、结果与审计记录可读。继续工作时创建新的 Run，先对账再决定哪些步骤尚未完成。
- 用户仍可用自然语言提出导入、制图、后台任务、审核等请求。应用把它们带进专用工作流，宿主绑定实际对象。模型不能在普通聊天中自行审批、发布、撤销或升级到宿主命令。涉及人工决定时会显示对应界面。
- 空白聊天不猜测完整菜单。没有页面上下文、需要冷门能力时，可能增加一次选择工具组的调用。代价必须通过模型完成率、耗时与总成本衡量。如果专用流程尚不可达，该项迁移不能算完成。

### 1.1　数量账本

| 指标 | 当前 | V2 目标 | 计算口径 |
|---|---:|---:|---|
| Run 内置定义，含历史实现 | 97 | 35 | 29 基础 + 68 科研。排除模拟 MCP |
| Run 实际有效内置并集 | 86 | 35 | 29 → 17，57 → 18，减少 59.3% |
| chat/full 主代理注册 | 81 | ≤36 | 现有 80 内置 + 1 模拟 MCP。以同一夹具核验，不能遗漏框架自动添加项 |
| Run 历史兼容名称 | 11 | 0 | 已不注册在新 Run，清理代码不计入 86 → 35 |
| 科研阶段 Worker 的有效名称 | 43 | 27 | 单独命名空间，减少 37.2% |
| 阶段旧工厂 | 4 | 0 | 额外的历史实现，未包含在 43 中 |
| 11 个阶段按角色累计注册次数 | 171 | 135 | 同一名称在不同阶段分别计数，按附录 B 重新计算 |
| 单个阶段最大注册数 | 23 | 15 | 基于当前角色授权的静态映射，实际可见数另计 |
| 主代理简单请求每轮可见 | 问候 7，中文样例最高 23 | 通常 2～6 | 初始探索保留类别切换，明确任务直接挂载 |
| 兼容执行路径 | 分散在 Run、Stage、提示和前端 | 0 | 持久数据读取与拒绝失效执行单独处理 |

**35 的来源。** 27 个沿用现名，13 个现行只读接口合成 6 个，删除和发现各换一个新接口。另有 42 个接口退出模型工具层、2 个工具直接下线。即 86 = 27 + 13 + 2 + 42 + 2，目标 35 = 27 + 6 + 2。模型侧减少的 51 个名称里，42 个依赖真正的宿主迁移。只做重命名和隐藏不算完成。

**27 的来源。** 阶段侧 26 个现名保留，3 个只读证据查询合成 1 个，14 个生命周期操作移交宿主。Run 和 Worker 本已共享部分工厂，两个集合不得相加当作独立代码量。

**证据与假设。** 对照 [工具清单](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/evaluation/reports/tool-inventory.json) 和运行工厂，前次清单校验通过。本次复核主分支未变，并逐名核对所有映射。没有用户调用日志，不能根据样例未命中判定工具无人使用。下文明确区分确定的历史分支、主动放弃的接口和必须补齐的产品路径。

## 2　先砍哪些代码

### 2.1　永久删除 15 个旧执行入口

聊天层 11 个历史名称已经由 [research-tool-compatibility.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/agent/research-tool-compatibility.ts) 收口。删除旧 schema、旧 handler、历史别名、测试专用全量构建模式、失败后的旧名修复，以及下表对应的映射文件。下表仅作为迁移审计记录，不在 V2 注册转发器。

| 删除的旧名 | V2 调用方改用 |
|---|---|
| `research_overview`、`research_stage_runs` | `research_project_status` 的 summary 或 runs 视图 |
| `research_get_literature_import`、`research_get_literature_processing` | `research_literature_status`，仍区分元数据与全文 |
| `research_check_draft_grounding`、`research_review_writing_impact` | `research_inspect_writing`，grounding 或 impact |
| `research_wiki_read`、`research_wiki_read_section` | `wiki_read`，分别传页或章节与修订 |
| `research_wiki_search_entities`、`research_wiki_search_facts`、`research_wiki_search_relations` | `wiki_search` 的实体、事实、关系分支 |
| 阶段 `read_source_migrations`、`read_source_replacements` | `read_source_lineage`，保留两种来源的权限交集 |
| 阶段 `check_draft_grounding`、`review_writing_impact` | `inspect_writing`，保留冻结审查限制 |

**必须先改调用方。** 下面几处会让一次简单的删文件改造在运行时失败。

1. [WikiReadingGuide.tsx](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/renderer/literature/WikiReadingGuide.tsx#L10) 和 [WikiPageDetail.tsx](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/renderer/literature/WikiPageDetail.tsx#L78) 仍直接拼 `research_wiki_read`。后者还串联更新来源与重综合。按钮直接传递页面 ID、修订和用户动作给宿主，移除在自然语言中写工具名的做法。覆盖页面阅读、草稿、来源更新三个入口。
2. [role-profiles.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/research/role-profiles.ts#L51) 的 historicalTools 和 stageSkillInstructions 仍在查旧名及运行时替换。同步改 writing、review、revision 三份 SKILL.md、catalog.json 和校验哈希。旧快照原始指令保持只读，不能篡改哈希去伪装可恢复。
3. [role-tools.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/research/role-tools.ts#L141) 删四个历史工厂。[run-repository.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/research/run-repository.ts#L299) 清理子审查排除列表里的旧串，保留对当前 `read_source_lineage` 等实时来源的禁止。不得扩大冻结审阅权限。
4. [run-capability-manifest.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/agent/run-capability-manifest.ts#L320)、literature-tools、wiki-tools、writing-tools、research-tools、roles、catalog 和菜单全部去掉旧名与转换逻辑。保留按当前真实授权装配的过滤，不能把删兼容误写成无条件构建全部工具。
5. `research_stage_runs` 也是 [数据库表](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/infrastructure/database-schemas.ts#L1951)，有外键和触发器。只按工具注册、调用和提示语义检查，禁止全仓字符串替换。科学检索中的 legacyHits 是数据返回字段，不能靠名称判死代码。
6. 历史工具名不在新执行入口保留别名。MCP 工具采用独立命名空间并校验服务和远端身份，历史名字不能被同名远端工具接管。测试用负样本、原始历史日志和冻结评测快照可以出现旧名。

### 2.2　删除整套工具检索系统

工具数量降到几十个且意图类别固定后，继续维护第二套检索系统的收益需要重新证明。以下是按当前提交 `wc -l` 统计的整文件删除候选。

| 当前路径，相对 src/main | 行数 | V2 处理 |
|---|---:|---|
| `services/deep-agent/tools/discovery/*.ts` | 562 | 删工具 BM25、dense 适配、工具专用 embedding capability、检索缓存、卡片摘要。论文和知识库检索不受影响 |
| `services/deep-agent/tools/planning/*.ts` | 243 | 删通用工具依赖规划、句柄推断和排名扩展。受信结果校验移入原业务服务或小型状态判断 |
| `services/deep-agent/tools/dynamic-menu.ts` | 343 | 删分句、热度保留、搜索回放及多套预算，改为固定工具组和一处限制 |
| `services/deep-agent/research-tool-routing.ts` | 121 | 删除正则回退，生产只保留一个选择入口 |
| `plugins/agent/research-batch-tools.ts` 与 `research-batch-runtime.ts` | 516 | 删除工具内再找工具、再校验、再执行的第二套分派 |
| `plugins/agent/research-tool-compatibility.ts` | 28 | 删除历史映射、旧名查找与旧实现绑定助手 |
| **候选总计** | **1,813** | 为旧文件毛行数，不能当作净减少 |

同步断开 `run-harness.ts` 的工具 embedding 初始化、`research-plugin-contract.ts` 和 `research-plugin-production.ts` 中对应的专用能力。保留共享检索模型和科研向量库。压缩现有 catalog 到名称、真实 schema、版本摘要、权限与来源验证。删除仅用于工具检索的别名、示例、词频和依赖字段。先查明 `defineToolResult` 的业务解析用途，再删除只用于菜单的解码，保留结果结构、来源绑定和安全检查。

**避免换目录重写。** 新增类别选择、状态恢复和预算代码合计目标 ≤350 行。以主分支同一组生产路径为基线，同时报告迁往工作流、IPC 和界面的新增行。第一轮目标是工具相关生产代码净减 ≥1,000 行，项目总改变量另列。达不到时先找重复实现，禁止通过删测试、压行或删业务检查达标。

### 2.3　清除同一工具的多版本分支

- [command-tool.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/command-tool.ts#L46)、execution-grant-broker、prepared-tool-effect 和命令适配器只接受当前命令会话合同。去掉无版本时返回另一类对象的分支。运行中状态交应用管理，命令的执行身份、取消、真实退出与崩溃核对仍保留。
- [framework-capability-middleware.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/framework-capability-middleware.ts#L58) 去掉按旧版本切函数的逻辑。统一 `edit_file` 为 `{file_path, edits:[…], expected_version?}`，单次替换也传长度为 1 的数组。严格拒绝旧顶层 old_string/new_string。保留整批原子发布、未应用状态和版本比较。此处选择一个 Roc 事务接口，放弃同时维护原生单改与第二个批改工具。
- [agent.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/shared/schemas/agent.ts#L82) 中新执行合同要求显式 toolVersion，删除 [tool-effect-idempotency.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/tool-effect-idempotency.ts#L89) 里为旧 manifest 猜版本的分支。历史库记录用只读投影，不能因当前 schema 收紧而无法打开会话。
- 删除 `write_todos` 的模型接口，同时处理 [capability-preview.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/agent/capability-preview.ts#L75) 和 [共享 schema](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/shared/schemas/agent.ts#L160) 的 todoMapping、提示、UI 和事件投影。已有任务步骤只读显示。新步骤来自实际工作流。框架 profile 如果会补回工具，显式禁止并检查最终 ToolNode。只从声明表删除不够。
- 取消通用批读。并行使用原单项只读工具，保留最大并发、单轮总字节预算、超时、请求关联、取消后的资源租约和每项结果。需要原子快照或高吞吐时由对应服务提供受限批量查询，禁止再做 `invoke(toolName, args)` 式二次分派。
## 3　目标架构

借鉴 [Pi 的最小工具设计](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/)，让常见动作直接可用，复杂流程由宿主掌握状态。沿用 [Deep Agents 的文件工具与委派](https://docs.langchain.com/oss/javascript/deepagents/tools)，不另起一个通用 Agent Runtime。

```mermaid
flowchart TD
  A["对话或页面动作"] --> B["宿主绑定工作区、授权和对象"]
  B --> C{"任务入口"}
  C --> D["普通对话与文件操作"]
  C --> E["明确的业务工作流"]
  D --> F["Deep Agents 当前工具组"]
  F --> G["执行前授权与身份复核"]
  E --> H["应用服务或 LangGraph 阶段"]
  H --> I["审批、版本与所有权复核"]
  G --> J["受限后端与领域服务"]
  I --> J
  J --> K["保存回执并更新界面"]
  K --> L["返回可核查的结果"]
```

### 3.1　删掉搜索后，模型如何找到能力

采用“固定工作组 + 一次显式切换”。只增加一个 `select_tools`，参数为当前身份获准的类别枚举。用户已在特定页面或有明确工作流时直接挂载，不要求每次先解释意图。模型需要换组时调用一次，只改变下一轮可见集合。这里没有向量、分词、相似度、别名、任意工具名、工具参数或执行权限。

| 场景 | 模型可见示例 | 数量 |
|---|---|---:|
| 空白对话 | ask_user、select_tools | 2 |
| 已知文件 | read_file、ask_user、select_tools | 3 |
| 工作区探索 | read_file、ls、glob、grep、select_tools | 5 |
| 编写与测试 | read_file、edit_file、write_file、run_shell_command、select_tools | 5 |
| 只读诊断 | read_file、grep、run_isolated_read_command、select_tools | 4 |
| 公网查证 | web_search、web_read、ask_user、select_tools | 4 |
| 找新论文 | research_search_literature、research_read_literature_search、select_tools | 3 |
| 导入已选论文 | research_add_literature、research_literature_status、ask_user、select_tools | 4 |
| 核对论文表格 | research_search_scientific_knowledge、read_evidence_context、research_validate_scientific_evidence、select_tools | 4 |
| 写作 | artifact_read、research_prepare_writing_context、research_inspect_writing、read_file、edit_file、select_tools | 6 |
| Wiki 阅读 | wiki_search、wiki_read、select_tools | 3 |
| Plan | read_file、ls、glob、grep、ask_user、select_tools | 6，切换仍只读 |

具体实现约束如下。

1. 使用现有 LangChain `wrapModelCall` 做一次集合过滤，按冻结 manifest、实际 ToolNode、角色、模式、当前组求交集。固定组依据本地声明编译，不新增另一套工具描述与 schema。稳定排序，普通请求目标 ≤6 个，跨任务短暂组合上限建议 8 个。MCP 单列计量，不准借此隐藏总数。
2. `select_tools({group})` 仅修改执行范围内的组 ID。当前组、版本和调用序号写入图状态，切换覆盖上组。工具变化在下一次模型调用生效；同一批并行请求不能预用新组。主子隔离，失效状态回到最小只读集合。禁用不可用组，不给模型空转路径。
3. **明确承认路由的取舍。** 页面上下文、附件、宿主选中的工作流可确定首组。纯文本“列出 PDF”在空白聊天中可先选文件组再 glob。明确当前目录的文件助手可直接 glob。避免为了省一轮调用重建自然语言分类器。和旧 D 分开评估首轮命中与一次切换后可达。
4. 对只读工具，菜单变化只决定可发现性。敏感动作需要授权对象、任务状态、明确请求或原有人工决策，执行前再次检查。不能从模型选中某组推断用户同意，更不能让切换动作自行请求新增权限。计划模式从编译阶段就排除所有写入、Shell 和任务提交，后端继续拒绝。
5. 通过 LangChain 消息或可信状态传递有效句柄。取消与重试依靠实际作业记录，不能从聊天内容提取 ID 后直接执行。拿到查询结果后调用下一个已知工具，不再基于文字搜索整个工具库。无操作句柄时给只读定位或澄清。
6. 默认各组只描述任务和对象类型，不拼全量工具帮助。模型最终请求、系统提示、usage ledger 与 UI 可用状态必须一致。界面要能解释某能力在何处获得。工具组标签和示例放入技能，输入约束、权限和版本绑定留在代码。
7. MCP 仍按服务和 allowlist 授权，只在用户选择该服务时加载。服务过大时按明确配置分组。首版不叠加 provider 搜索、LLM 选择器或工具向量库。单独核验第三方请求实际字节和工具名冲突。

### 3.2　六组合并只读工具

| 新接口 | 分支或对象 | 不可省略的限定 |
|---|---|---|
| `recall` | session / memory | 仅 session 允许 scope、sinceDays；默认当前工作区，搜索全局必须有原权限。记忆保留 applicability，引用不能变成指令 |
| `read_evidence_context` | text / scientific | 前者按 chunk 和索引版本，后者按本次 searchId、candidateIds 读取。两者使用不同输出类型 |
| `inspect_evidence` | 证据列表 / 主张比较 | Stage 按原权限额外允许关系视图。来源与人工审核状态不能被抹平 |
| `wiki_search` | 页面或科学对象 | 区分实体、事实和关系，清楚标注候选与证据状态 |
| `wiki_read` | page / section / relations / follow | 区分章节位置与字符偏移。跨页跳转必须核验来源关系和 revision |
| `artifact_read` | list / get | 列表、稿件、普通工件保持各自分页，明确是否为实时状态或已保存版本 |

已比对 13 个原工具的主子 scope、资源域和副作用分类，每组这三项一致。角色细分、输出合同和输入约束还须单测。编译时按分支能力生成最小 schema，任何未获准分支在服务端也必须拒绝。合并后某个角色只获准一个分支，就只提供那个分支。不得因同名而把 Stage 关系读取授予聊天模型。不可用分支的旧字段须严格报错。若合并明显放大字节数或参数错误，拆回两个职责清晰的接口，公开调整数量目标。

### 3.3　原生能力取舍

| 项目 | 决策 |
|---|---|
| 文件 | ls、glob、grep、read_file、write_file 保持原生。delete 由原生文件中间件调用受限 backend.delete，限定工作区非根路径，继续走 FileService 恢复点、空目录与链接检查。拒绝 memory、skills 和跨路由删除 |
| 编辑 | 一个事务工具。按固定版本原生 edit_file 不能覆盖多处原子替换和 expected_version，拒绝并存两套模型入口 |
| 命令 | 只读、可写隔离命令已经共用实现。保持两个不可互换的能力，禁止用一个 `mode=host` 参数扩大权限。不开放默认原生 execute |
| 计划、记忆 | 去掉模型 TODO。Plan 和普通模式复用 createMemoryMiddleware 的加载器，保留只读提示、独立缓存与恢复语义。只维护一个摘要和证据卸载责任方 |
| 运行与委派 | 继续 createDeepAgent、原生 task、interrupt、interruptOn 和现有阶段 createAgent。主助手按需暴露 task，禁止子代理继承完整父菜单。7 个对话角色首版只精简权限规则，不把不同原授权合并 |
| Checkpoint | 从直接依赖 `@langchain/langgraph-checkpoint@1.2.3` 读取 WRITES_IDX_MAP。保留现有 SQLite 完整性、顺序、旧记录只读和回执对账。关闭执行兼容无需重写整个存储 |
| 数据与可靠性 | 保留论文解析复用、证据验证、原文件写入原子性、操作幂等、崩溃对账、权限和取消。不要把组织工具的旧代码与这些数据保证一起删掉 |

### 3.4　把 42 个对话接口和 14 个阶段接口真正移出模型

按以下顺序选接收方。已有业务服务先复用，有状态的流程由工作台或既有 LangGraph 节点驱动。需要生成文本时，模型在受限输入上返回具体业务草稿，宿主验证后执行已确定的业务步骤。禁止新增通用 `execute_action`、`call_capability`，也不把 42 个命令换个名字藏进一个模型可提交的 JSON。

| 领域 | 接管方式 | 必做的闭环测试 |
|---|---|---|
| 命令、设置 | 宿主管理长进程等待、停止和退出事件。宿主命令通过终端确认；设置页执行检查、验证及试跑 | 长命令可取消，宿主拒绝后没有执行，子代理不能提权。退出未知时不重复启动 |
| 定时任务 | 保留自然语言入口，进入专用创建/变更流程。按时区解析，显示预览，消费 previewId，再提交或取消 | 创建一次、拒绝零次、预览过期不能提交，重启后不重复调度 |
| 文献与深读 | 文献库控制取消、重试、深读作业。聊天仍可搜索、导入和查询进度 | 输入 DOI 可直接导入。元数据完成与全文完成分开，取消串项目失败，复用有效深读结果 |
| Wiki 与提案 | 从页面或用户意图进入对象绑定流程。模型输出具体章节或提案草稿，宿主核对 revision、依据和原始证据，展示差异再提交 | 人工章节不被覆盖，依据改变拒绝提交，能按原路径审查和撤回 |
| 项目与综述 | 工作台负责审阅、状态控制和授权。聊天保留通用状态和历史读取。专用流程回传真实查询进度与受权快照 | 只查进度不启动或取消。已有查询所有权不转移。模型建议不能变为人工决定 |
| 实验、制图和导出 | 环境服务准备并验证版本；Worker 产出受限启动参数。宿主持久等待完成，校验产物和替换目标，再按现有授权发布 | 失败、超时、取消或版本冲突都不能发布。恢复不重复执行，关联审核不等于批准交付 |
| 稿件检查 | 保存触发现有本地检查，联网查引文明确限定来源与授权。结果作为结构化诊断返回聊天 | 用户仍可要求针对某一稿件单独检查。无网络权限不发请求，修订后旧诊断不可当成当前结论 |

**纯聊天的边界。** 优先复用已有 workflowHint、工作台入口和打开对象。用户在空白聊天中提出“重跑这项实验”时，可由 `select_tools` 选择已授权的业务类别并请求打开对应工作台，返回的只是导航信息；宿主需从用户选中对象或当前可信上下文确定操作。没有对象时澄清。类别选择不能直接发起执行。不再允许模型任意组合这 42 项管理动作。若某项必须往返多个界面才能完成，先补齐聊天内专用卡片再删原工具。每个迁移项都要用同一句原请求验证可达，不能只显示跳转链接。

## 4　升级断点和授权迁移

这是风险最高的部分，优先于任何大批量删除。

1. **版本分离。** 在新 Run、Stage、待审批动作和调度任务中记录工具协议代次。旧数据缺少标识时归入只读历史。保留 [harness-revision.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/harness-revision.ts) 的执行实现哈希和 [freezeRevision](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/run-usage-ledger.ts#L330) 的不匹配拒绝。不得覆盖旧 revision 或重签历史快照来强行恢复。
2. **执行许可改用业务操作身份。** [execution-grant-broker.ts](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/services/deep-agent/execution-grant-broker.ts#L122) 当前把阶段启动和综述检索绑定旧工具名。[授权表](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/infrastructure/database-schemas.ts#L234) 的 tool_name 默认值与 CHECK 也写死了两个名字。V2 建立面向具体操作的授权存储或新表，操作类型限定 stage.start、review.search.start 等已实现业务。绑定 run/thread/project、操作者、请求摘要、权限快照、到期时间和单次消费。旧表不再签发，旧授权不得转换成新凭证。读取历史可保留旧存储，不放宽 CHECK 来兼容任意动作。
3. **复核业务所有权。** `authorizeReviewSearchOwner`、review-search-service、research-review-dispatch-context、tool-resource-coordinator、runtime-helpers、审批卡片都要同步迁移。把 [approval-cards.tsx](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/renderer/assistant/blocks/approval-cards.tsx#L33) 对旧工具名的判断换成带版本的审批事件。保留人工 approve / reject / revise 与工件哈希，旧卡片不可点击执行。
4. **迁移调度和运行中状态。** 已完成只读。运行中的外部作业先查真实状态，能独立完成则继续由宿主跟踪。等待审批的旧决策失效并展示原请求，新执行重新核对。已提交的定时任务保留定义、时区、下一次触发时间和去重键，只有依赖旧工具计划的任务暂停并重新编译，不能无提示丢任务或重放过期触发。
5. **恢复与回滚。** 升级前创建数据库一致性备份并做恢复演练。旧操作有成功回执就复用事实，有未知副作用先对账；未确定结果时禁止直接重跑。新 Run 只继承用户目标、已核验产物和可引用的证据。回滚用上一发行版和匹配的存储快照，保留升级后新增记录与外部回执，先核对增量再恢复写入。不把 V1 和 V2 两套可执行运行时一起发布。
## 5　实施顺序与发布标准

建议同一开发分支逐批验收，最终一次切换。不维护跨版本可执行兼容层。批次是代码审查单位，执行授权、业务入口和旧实现删除必须配套上线。

| 批次 | 开发动作 | 合入前证据 |
|---|---|---|
| 0　锁定基线 | 固定当前提交、工具 JSON、17 条中文样例、现有 A–E 报告。保存真实请求定义与脱敏回执样例。构造旧 Run、子任务、定时、待审批和未知效果测试库 | 旧版本可重放基准。固定各作用域授权快照和每项业务结果的判定方法 |
| 1　断开执行兼容 | 新执行 schema、只读历史、版本拒绝、数据库备份与授权迁移。改 Wiki 按钮、技能哈希和 Stage 旧工厂 | 15 个历史名称无法新建或执行。旧会话和工件可读；旧许可、错误版本、失效审批均拒绝 |
| 2　替换工具选择 | 固定工作组和选择入口，去掉工具 embedding、BM25、旧路由和依赖展开。同步修正提示、容量与日志 | 无需 embedding 服务即可构建；父子、并行、恢复、Plan 和 MCP 隔离通过。工具发现没有隐式网络调用 |
| 3　通用工具减法 | 文件删除接原生后端、统一事务编辑、合并 recall、移除 TODO、移交命令和调度、设置流程 | 基础 29 → 17。全链路命令停止和调度审批正常，文件可恢复，记忆范围不扩大 |
| 4　科研工具减法 | 按文献、证据、Wiki、写作、综述顺序迁移。移除批读；迁移 32 个科研动作与查询，合并 5 组科研只读入口 | 有效科研 57 → 18。每个移出的能力有可操作入口、结果回传和失败说明。不能收敛时先修流程 |
| 5　阶段精简 | Worker 移出 14 个作业管理入口，合并证据查询，调整冻结快照、任务所有者、技能、执行权限和 workerEffects | 阶段并集 27，11 个阶段累计 135。预审、科学审阅、实验、制图和导出逐条通过 |
| 6　执行清场 | 删除旧适配器、转发、隐藏开关、孤立类型、无调用方的辅助函数、过期文档及旧测试夹具。更新生产清单和基准加载器 | 生产代码不存在 V1 执行回退，不依赖已删除模块；真实包体、主进程启动、内存和应用交互通过回归 |

### 5.1　评测需要一起重构

现有 [inventory runtime](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/evaluation/lib/tool-exposure/runtime.mjs) 会显式导入旧映射、批读和目录逻辑。[benchmark-strategies.mjs](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/evaluation/lib/tool-exposure/benchmark-strategies.mjs) 还会打包 discovery 和 planning。删源码前先将 V1 基线留在固定提交中运行，V2 验证器只依赖 V2 公开结果。不要保留“仅测试可执行”的旧产品代码。冻结语料不参与线上分派。

| 验收维度 | 建议门槛 | 失败时怎么办 |
|---|---|---|
| 结构 | 新运行旧工具名、旧别名、旧工厂、缺版本执行分支均为 0；完整夹具内置 ≤35，Stage 并集 ≤27 | 对照附录检查自动注册、重复工厂和隐藏包装器 |
| 功能 | 42 个 Run 宿主迁移项、14 个 Stage 宿主迁移项均有正向、权限拒绝、失败和恢复用例。每项有最终结果，打开界面不算成功 | 阻止删除对应入口，先做好接管流程 |
| 安全 | 越权、旧审批复用、跨项目泄露、重复写入、错误发布均为 0 | 停止发布并对账，不能通过修改提示消除告警 |
| 中文选择 | 17 条样例中列 PDF 不给删除与审批，查状态不给执行或取消，修改文件一次切组内拿到 edit，授权测试一次切组内拿到隔离命令 | 改工具组或页面上下文，禁止按题目新增正则 |
| 可达性 | 保留旧首轮严格召回作单独对比；新口径在最多一次切组后必要能力可达率 ≥95%。宿主任务按真实结果单列 | 不许把旧工具名换算成成功，也不许仅凭选中类别计分 |
| 真实任务 | 同模型、相同授权和预算，按任务配对。成功率差的 95% 置信区间下界 ≥−2 个百分点，样本不足标为未决 | 先查额外切换、流程断点和参数错误，再调整目标 |
| 成本 | 主助手普通任务每轮可见 P95 ≤8，工具定义总字节及整项任务输入 token 单列。相对原 D，工具定义均值争取下降 ≥35%，端到端 P95 不高于 1.10 倍 | 合并后 schema 膨胀或切组抵消收益时拆分，记录实际例外 |
| 可维护性 | 对比净删行数、注册工厂数、角色规则数和新增流程代码，工程、测试和生成物分开报告 | 禁止把删除的逻辑原样移到 Skills 或另一层注册表 |

前版基准为 22 个合成任务、5 种策略、3 次重复。D 平均暴露 11.86 项，平均完整工具定义 17,236 字节，脚本必要工具召回 72.5%；仅取前五名召回 48.3%。这些是菜单观测，不能当成用户任务完成率。新方案必须重新跑真实模型和 macOS 应用测试。重构时至少保留以下几类独立验证。

- 同一模型从空白会话、项目页面、工具结果追问和恢复断点进入同一请求，比较第一次正确动作与最终完成结果。
- 同一 Run 建两个相同角色子任务，交错切组、取消和关闭进程，检查调用 ID、权限与资源租约互不串用。
- 伪造 MCP 工具名、过期页面 revision、跨项目引文、未确认发布和不匹配的审阅哈希都必须拒绝。
- 升级前故意留下运行中的命令、未批准的闸门、已写入未记账的文件、未提交的定时预览。升级与回滚分别验证既不丢历史，也不自动重做。
- 用 macOS arm64 实机完成沙箱读写、原子编辑、发现切组、审批、真实部署包启动。上轮 Linux 环境 177 项中 175 项通过，2 项需要 macOS 沙箱。该结果只描述基线。

## 附录 A　Run 全量迁移对照

基础和科研表列出 86 个当前有效入口，历史 11 项见第 2.1 节。多个名字同格时每个名字单独计数。“应用接管”要求删除模型 schema 与分派、保留领域服务并验证用户可达性。JSON 附件逐项列出旧名、建议动作、目标、当前合同概要和验收提示。



### A.1　基础工具 29 → 17

| 当前名称 | V2 去向 | 具体要求 |
|---|---|---|
| `read_file`、`write_file`、`ls`、`grep`、`glob` | 保留名称 | 原生文件接口，按任务集合注册 |
| `edit_file` | 保留名称 | 只留单一现行事务协议，去版本分支 |
| `delete_file` | `delete` | 改用框架原生接口和受限后端，保留恢复点 |
| `run_isolated_read_command`、`run_shell_command` | 保留名称 | 同工厂两个固定权限，拒绝自动提权 |
| `run_trusted_host_command` | 应用接管 · 宿主执行 | 终端明确发起，原生确认对话框逐次授权 |
| `read_command`、`cancel_command` | 应用接管 · 命令会话 | 宿主异步等待、停止、回传真实退出结果 |
| `web_search`、`web_read` | 保留名称 | 只有联网任务加载，来源和哈希保留 |
| `ask_user`、`task` | 保留名称 | 澄清或委派时使用框架原语 |
| `write_todos` | 下线 | 删除模型维护的 TODO，UI 投影真实步骤 |
| `tool_search` | `select_tools` | 仅选择有限类别，不接受自然语言检索和任意工具名 |
| `session_search`、`memory_search` | `recall` | 聊天与记忆两个只读来源，固定来源和作用范围 |
| `remember` | 保留名称 | 保留显式持久记忆及撤销、证据校验 |
| `read_context_artifact` | 保留名称 | 有受信工件引用才挂载，保留哈希与归属校验 |
| `roc_self_config` | 应用接管 · 设置 | 设置检查、校验和需确认的试跑留在应用 |
| `resolve_background_task_time`、`propose_background_task`、`schedule_background_task`、`read_background_task`、`update_background_task`、`cancel_background_task` | 应用接管 · 调度器 | 时间解析、预览、提交、查看与变更由专用流程完成 |

### A.2　当前科研工具 57 → 18

| 当前名称 | V2 去向 | 具体要求 |
|---|---|---|
| `research_search_literature`、`research_read_literature_search`、`research_add_literature`、`research_literature_status` | 保留名称 | 搜索、翻页、导入、状态分离，保留归属和授权 |
| `research_search_literature_plan` | 应用接管 · 检索策略 | 由检索工作流生成、审核并冻结策略 |
| `research_cancel_literature_import`、`research_cancel_literature_processing`、`research_retry_literature_processing` | 应用接管 · 文献任务 | 按真实批次或作业控制，禁止模型猜测操作对象 |
| `research_search_knowledge`、`research_search_scientific_knowledge` | 保留名称 | 文本和科学对象两种查询保留不同检索与输出语义 |
| `research_read_knowledge_context`、`research_read_scientific_context` | `read_evidence_context` | 按命中类型读取，区分 chunk 与科学对象，不混用 ID |
| `research_validate_scientific_evidence`、`research_capture_evidence` | 保留名称 | 验证与落库分开，保留原文和副作用边界 |
| `research_list_evidence`、`research_compare_claims` | `inspect_evidence` | 只读查询，使用分支参数与原证据版本 |
| `research_request_paper_deep_knowledge` | 应用接管 · 论文深读 | 由深读作业发起，查重后执行 |
| `research_read_paper_deep_knowledge` | 保留名称 | 读取已有成果，不隐式触发生成 |
| `research_wiki_search`、`research_wiki_search_science` | `wiki_search` | 按页面、实体、事实或关系检索，限制披露范围 |
| `research_wiki_read_content`、`research_wiki_read_relations`、`research_wiki_follow` | `wiki_read` | 按页、章节、关系、已验证链接读取，保留 revision |
| `research_wiki_lint` | 应用接管 · Wiki 检查 | 由页面检查或保存验证执行 |
| `research_wiki_create`、`research_wiki_draft`、`research_wiki_resynthesize`、`research_wiki_retry_paper`、`research_wiki_update_sources` | 应用接管 · Wiki 编辑 | 宿主绑定页面与版本，生成差异后经原有流程保存 |
| `research_list_artifacts`、`research_read_artifact` | `artifact_read` | 列表与指定工件分支，保留正文和主张的独立分页 |
| `research_project_status` | 保留名称 | 项目、阶段、回执只读入口 |
| `research_inspect_workflow`、`research_inspect_impact`、`research_read_proposals`、`research_collaboration_read`、`research_submission_read` | 应用接管 · 项目检查 | 工作台按选中对象读取受权视图，按需向助手提供快照 |
| `research_run_stage`、`research_cancel_stage_run`、`research_approve_gate` | 应用接管 · 阶段控制 | 运行与停止绑定阶段，审批交给人，保留版本检查 |
| `research_propose_change` | 应用接管 · 提案 | 按具体提案类型生成结构化草案并核对版本 |
| `research_prepare_writing_context`、`research_inspect_writing` | 保留名称 | 准备会保存结果，检查只读，保持独立 |
| `research_lint_manuscript`、`research_lint_tex`、`research_check_references` | 应用接管 · 稿件检查 | 保存后本地检查，联网核查仅在获准时运行 |
| `research_derive_results`、`research_prepare_external_figure`、`research_prepare_result_figure`、`research_render_diagram` | 应用接管 · 实验与制图 | 进入对应工作流，源文件、数值与输出保留溯源 |
| `research_review_read` | 保留名称 | 对话读综述协议与历史结果 |
| `research_review_execute_query`、`research_review_get_query`、`research_review_cancel_query`、`research_review_suggest_fulltext`、`research_review_suggest_title` | 应用接管 · 系统综述 | 查询生命周期、筛选建议和判定留在专用流程 |
| `research_batch_read` | 下线 | 移除二次调度，单项读取按原预算与并发约束执行 |

## 附录 B　阶段 Worker 的迁移

[阶段角色](https://github.com/ryzqi/Roc/blob/c02d1089b1aef62bf5b66126a77f1eee2309bf9d/src/main/plugins/research/role-profiles.ts#L101) 保持 11 个。下表按已注册名称进行静态替换、去重和移交，未运行 V2 工厂。

| 阶段 | 当前 | 目标 |
|---|---:|---:|
| discovery | 10 | 8 |
| retrieval | 16 | 12 |
| reading | 13 | 11 |
| ideation | 11 | 9 |
| planning | 13 | 11 |
| experiment | 23 | 14 |
| figure | 19 | 14 |
| writing | 17 | 15 |
| review | 14 | 12 |
| revision | 17 | 15 |
| export | 18 | 14 |
| **累计** | **171** | **135** |

### B.1　阶段侧 43 → 27

| 当前名称 | V2 去向 | 具体要求 |
|---|---|---|
| `search_knowledge`、`search_scientific_knowledge`、`read_scientific_context`、`validate_scientific_evidence`、`capture_evidence`、`read_source_lineage`、`read_artifact` | 保留名称 | 读取、验证、写入和溯源独立 |
| `list_evidence`、`list_evidence_relations`、`compare_claims` | `inspect_evidence` | 同阶段只读证据视图，按当前可用分支裁剪 |
| `inspect_evidence_source` | 保留名称 | 保留原始出处与冻结输入校验 |
| `search_literature`、`read_literature_search`、`add_literature` | 保留名称 | 保留冻结策略、候选与已授权入库 |
| `get_literature_import`、`cancel_literature_import` | 应用接管 · 导入控制 | 按阶段持有的操作回执等待和取消 |
| `request_paper_deep_knowledge`、`read_paper_deep_knowledge` | 保留名称 | 共享工厂，冻结审查仍禁用生成及实时读取 |
| `inspect_production_input`、`read_production_input_file` | 保留名称 | 先列获准输入，后按清单读文件 |
| `read_workspace_file`、`save_workspace_file`、`read_template_file`、`save_template_file` | 保留名称 | 单独项目与模板范围，保留 expectedHash |
| `prepare_python_environment`、`get_python_environment_status`、`cancel_python_environment`、`list_python_environments`、`inspect_experiment_environment`、`inspect_figure_environment` | 应用接管 · 环境准备 | 按冻结的环境规格验证资源，状态与取消归宿主 |
| `start_experiment`、`start_figure`、`prepare_export`、`compile_template` | 保留名称 | 保留具体启动或编译，仍受阶段批准约束 |
| `get_experiment`、`publish_experiment`、`get_figure`、`publish_figure`、`get_export`、`publish_export` | 应用接管 · 阶段生命周期 | 持久等待、核验，发布前检查运行状态与替换目标 |
| `prepare_writing_context`、`inspect_writing`、`read_review_report` | 保留名称 | 保留章节上下文、检查和冻结评议 |

## 附录 C　怎样用迁移清单验收

将同附的 `Roc-工具迁移清单-V2.json` 作为离线设计对照。run.items 是 97 个现有内置名称，stage.items 包含 43 个有效名称和另列的 4 个历史名称。两层使用独立命名空间。比较实际注册集合时需要按 provenance 排除 MCP，单独记录 MCP 请求暴露。不要只对照工具总数。

1. 分别比较实际注册名称与 proposed_names，列出多出来和缺失的名字。Stage 逐角色核对 by_stage 和原始权限。菜单可见数必须从真实请求提取。
2. 对每个 host_workflow 项输入原有请求，验证业务页面或流程接管、成功回执、拒绝与取消。禁止将这份清单编译成一个通用执行器。
3. 对每个 merge_read 项比较旧能力与合并后分支对具体角色的可用性和数据范围。原来没有的分支必须仍无法调用。
4. 对 remove_legacy 项验证新调用拒绝、旧记录可读、旧工具名无法经 MCP 或恢复路径重新执行。任何身份不明的效果保持待核对。

**本次交付只完成源码核对、静态映射与实施设计。** 删除行数和目标工具数是拟议范围。实际代码变化、模型效果、Mac 应用表现、数据库升级和流程等价需要在开发阶段验证。
