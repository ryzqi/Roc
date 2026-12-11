# Agent harness

Roc 在 Deep Agents 和 LangGraph 上冻结每次运行的能力清单。运行时按主代理、子代理和执行模式校验工具调用，负责审批、资源准入、效果记录和 checkpoint 恢复。入口见 [run-harness.ts](../src/main/plugins/agent/run-harness.ts) 和[中间件栈](../src/main/services/deep-agent/middleware-stack.ts)。

## 审计顺序与边界

| 层 | 运行时约束 | 验证方式 |
| --- | --- | --- |
| 上下文 | 紧凑历史保留并行调用组；旧摘要可供后续压缩读取，但不是指令或授权 | 受控模型消息和原文恢复测试 |
| 工具 | 注册、曝光、权限、实际执行与回执分别校验；结果只能属于当前调用 | 错配回执拒绝、错误不产生可信句柄 |
| 记忆 | 注入、检索和长期持久化分开；来源可引用不代表事实已证实 | 项目范围、TTL、覆盖、大小写修订与并发写回归 |
| 续跑 | 根 checkpoint 才是线程恢复入口；保留策略不截掉主线入口，不把正常裁剪误报为数据库损坏 | SQLite 保留、冷恢复、审批及副作用回放 |

工程参考：[LangGraph 的状态与持久化](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)、
[Anthropic 的上下文工程](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)、
[有效工具设计](https://www.anthropic.com/research/writing-tools-for-agents)。
这些原则用于定义可检查的边界，不替代 Roc 自己的冷恢复、macOS 沙箱或真实模型验收。

## 模型可见工具

[工具暴露中间件](../src/main/services/deep-agent/model-tool-exposure.ts)在每次模型调用前，将冻结 manifest、执行作用域、Plan Mode 限制和角色权限与实际注册工具取交集，再更新系统提示和能力指引。工具实现、注册、授权和当轮模型可见声明分别记录，不能互相替代。

[工具目录](../src/main/services/deep-agent/tools/catalog/index.ts)绑定实际运行时定义与原授权合同，保存 canonical identity、输入 schema、描述、来源、依赖和各自版本。没有声明的输出合同为 `unknown`，缺失示例保持空列表。目录冻结后，恢复与模型调用边界都会检查定义漂移；元数据声明不等于执行结果已校验。

### 普通选择与显式发现

含 `tool_search` 能力的 manifest 使用[动态菜单](../src/main/services/deep-agent/tools/dynamic-menu.ts)。已授权的文件读取、目录搜索和导航工具组成稳定核心。精确名称、别名、词法排序和分句轮选用于普通候选；普通菜单不发 Embedding 请求。实际成功使用的工具可在当前任务保留（`retained_task`），独立新任务清理旧选择。工具可见、用户点名和得到授权是三件事。

| 范围 | 限制与行为 |
| --- | --- |
| 普通候选 | 最多 16 个、输入 schema 32 KiB，不截断稳定核心、用户点名或按策略保留的工具。 |
| 显式 `tool_search` | 最多 32 个搜索候选；单次最多载入 10 个工具、输入 schema 48 KiB；搜索结果 JSON 最多 8 KiB，省略卡片或诊断会给计数。 |
| 依赖闭包 | 在当前角色和授权范围内全进或全不进；闭包超限时改用更窄的入口。所有字节上限均为对应 UTF-8 JSON，不是完整请求或计费 token。 |

显式搜索的可选向量检索共用 1 秒预算（包括描述批次和查询向量）；超时取消并记 `dense.unavailable/timeout`，继续精确名称、别名与词法检索。用户取消会结束本次查询。普通词法索引最多保留四份，按工具目录与候选键复用；不影响科研原文的向量检索。

搜索结果仅投影成轻量卡片；下一模型请求根据最近一组有效、成功且非空的调用及结果配对加载完整 schema。并行时以调用发起顺序为准；无匹配不清空既有选择。失配、不再授权或目录版本不符时不加载；若压缩掉了回执，可以重新发现。Wiki 草稿和变更提案要求本轮精确发现，不能由语义、否定提及或上一轮结果自动载入。发现过程不执行工具、不授予权限。

Roc 借鉴 [Pi 的默认工具集与可见性](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/coding-agent/src/core/agent-session.ts#L1599-L1679)及 [Codex CLI 的注册和按需搜索](https://github.com/openai/codex/blob/114057a7ca29f3681e617087c4952d063706b546/codex-rs/core/src/tools/handlers/tool_search.rs#L246-L376)：把默认可见、按需加载和执行授权分开。链接指向对照时的固定提交，不是当前上游行为保证。

[结果合同](../src/main/services/deep-agent/tools/definitions/result-contract.ts)将输出 schema、实际解析器和可信句柄解码器放在工具工厂旁。研究工具、阶段工具以及当前命令和文件编辑工具在各自工厂绑定结果校验。Stage 保留冻结输入、worker effect 身份、文本分页及独立 ranking artifact。可执行解码器只绑定本地工具实例或框架保留的原 metadata 对象，复制的 metadata、远程声明和模型文本不获得可信事实。其余基础工具、Framework 与 MCP 未声明的输出合同仍明确标记未知；模型与 UI 的长结果投影沿用现有工件存储。

主代理和每个子代理执行分别持有菜单与观测事实。依赖满足依据来自真实运行回执；模型文本、重放的搜索卡片和历史句柄不能充当可信执行事实。工具名或调用 ID 与本次执行不一致的响应不能产生可信依赖或被当作成功回执；已派发且效果不明时走原有核验流程，而不是自动重跑。子代理的终态与父级 task 的实际结果关联，失败不能再被流适配器记为完成。没有 `tool_search` 的冻结旧 manifest 沿用[科研工具路由](../src/main/services/deep-agent/research-tool-routing.ts)或原授权集合，运行时不补发新能力。

执行继续由冻结权限、资源准入和审批管控。从模型文本恢复工具提案时使用相同可见性策略。现有运行账本记录工具名、schema 哈希、目录版本、暴露原因和角色身份；提示与参数以 [prompt-blocks.ts](../src/main/services/deep-agent/context/prompt-blocks.ts) 及各工具声明为准。

工具声明说明使用时机、结果含义和副作用；参数描述给出 ID 的来源、默认值、范围与续读方式。描述必须与实际校验和返回字段一致。写作上下文的 `contextId` 来自准备工具，检查工具只核验已保存正文；记忆与会话搜索返回的片段仍需按当前任务核实，不能作为新的授权。

MCP 使用 Roc 提供的模型描述与投影后的输入 schema。服务端说明、远程 schema 注释和扩展字段留在模型提示之外，原始合同用于身份校验与执行。互联网搜索由内置 `web_search` 提供，网页读取由 `web_read` 提供，两者通过[搜索平台](search-platform.md)管理供应商、凭据、预算与降级。MCP 不再自动安装 Exa 搜索预设；已有用户配置继续按普通 MCP 管理。详情见 [MCP adapter](../src/main/plugins/mcp/mcp-client-adapter.ts) 和[合同](../src/main/plugins/mcp/mcp-tool-contract.ts)。

| 任务 | 能力齐备时的路径 |
| --- | --- |
| 找新论文 | `research_search_literature` 查候选，获授权后用 `research_add_literature` 收录 |
| 阅读已入库正文 | `research_search_knowledge` 搜索，`research_read_knowledge_context` 补上下文，按需用 `research_capture_evidence` 捕获证据 |
| 核对表格、公式、图片与引文 | `research_search_scientific_knowledge` → `research_read_scientific_context` → `research_validate_scientific_evidence` |
| 写作与查证 | `research_list_artifacts` 定位稿件 → `research_prepare_writing_context` → 编辑实际源文件 → `research_inspect_writing`，用 `check: grounding` 核对依据、`check: impact` 检查来源变化 |
| 看导入进度 | `research_literature_status` 的 `metadataImport` 查询元数据批次，`processing` 查询逐篇处理状态 |

写作中 Wiki 与独立原文检索如何配合，见[章节写作检索合同](research-rag-wiki.md#论文写作wiki-导航与原文检索互补)。元数据完成和全文处理就绪由[入库合同](research-literature-acquisition.md)分别定义。

检索子代理接收明确的问题、范围、已知来源和输出要求。已有准确 URL 时直接读取，缺少定位时再搜索；返回结论、来源、关键证据与未解决的缺口。搜索摘要不能替代原文核验。

### 角色与兼容入口

[角色策略](../src/main/services/deep-agent/tools/roles.ts)定义 `research`、`literature`、`evidence`、`writing`、`review`、`experiment` 和 `general-purpose`。角色按工具身份、领域和副作用类型收窄父级授权；运行与子代理身份由宿主注入。发现工具、角色描述或 MCP 元数据都不能授予执行权限，Plan Mode 仍保留运行时拒绝检查。

新编译的会话 manifest 使用以下合并入口。[兼容映射](../src/main/plugins/agent/research-tool-compatibility.ts)只用于发现与依赖选择。运行时只为冻结清单点名的旧名称构造原工具，保留原 schema 和权限，不把旧调用转发给新工具。完整工厂调用仍用于工具清单与测试。旧 checkpoint 仍要通过 revision 校验；不匹配时不开启自动续跑或副作用重放。

| 当前入口 | 合并的旧入口 |
| --- | --- |
| `research_project_status`（`summary` / `runs`） | `research_overview`、`research_stage_runs` |
| `research_literature_status`（`metadataImport` / `processing`） | `research_get_literature_import`、`research_get_literature_processing` |
| `research_wiki_search_science` | `research_wiki_search_entities`、`research_wiki_search_facts`、`research_wiki_search_relations` |
| `research_inspect_writing`（`grounding` / `impact`） | `research_check_draft_grounding`、`research_review_writing_impact` |
| `research_wiki_read_content`（`page` / `section`） | `research_wiki_read`、`research_wiki_read_section` |

项目状态只给 `summary` / `runs`；详细的引用覆盖、稿件同步、工件或实验检查走 `research_inspect_workflow(kind)`。新阶段使用 `read_source_lineage(kind)` 和 `inspect_writing(check)`，只在对应角色获准两种模式时合并；已有阶段保留冻结的准确工具名。

状态读取保留时间、错误、分页和来源边界；多次读取不构成原子快照，也不证明文件仍有效或任务已通过核验。导入、取消、重试、写入和发布继续使用独立工具与审批合同。

### 有界批量读取

[`research_batch_read`](../src/main/plugins/agent/research-batch-tools.ts)只组合文献状态、工件正文、科学上下文和 Wiki 章节四类读取。它绑定当前角色已获授权的原工具实例，逐项复核 manifest、作用域和实现身份；缺少所需效果记录通道时拒绝执行。

默认最多 8 项，总等待 10 秒、单项 3 秒，总输出 64 KiB、单项 16 KiB；模型只能缩小宿主预算。逐项回执区分完成、拒绝、跳过、失败与超时。等待超时可以返回部分结果，底层读取的资源租约、并发槽和运行收尾仍持续到实际结束；迟到结果不把原先未知的回执改为成功。

## 提示与上下文恢复

系统提示只保留跨工具决策规则、项目边界和任务要求。稳定政策及工作区在动态工具指引之前；文件、Skill 与任务合同进入各自的数据边界。工作区路径 JSON 引用，引用标签转义。工具指引由当轮实际发送的工具 schema 刷新，有明确结束标记，不能覆盖后续框架内容或缓存标记。

| 信息 | 应放在哪里 |
| --- | --- |
| 权限、审批、结果可信度、失败处理 | 宿主校验；提示只说决策规则 |
| 工具可见性、参数、默认值、副作用、续读 | 当轮 schema 和真实工具回执；系统提示不再重复工具名单 |
| 发现置信度、候选依赖、目录版本、角色收据 | 运行账本，按需用 `tool_search` 获取卡片和未满足的前置条件，不整包注入提示 |
| 已加载记忆、阶段材料、历史回顾 | 按需注入或读取，均为参考；不以模型总结覆盖原文或新增授权 |

Deep Agents 的默认记忆提示在可编辑会话里曾要求立即通过文件编辑写记忆，还包含 Roc 不提供的日历工具示例。Roc 保留原记忆内容、加载和缓存行为，只替换附加指引：按需读、只保存有依据且持久的信息、不保存凭据或临时细节。通用子代理的容量预估与实际装配共用 Roc 提示，而非 SDK 默认文案。模型请求边界仍按实际系统消息和工具 schema 重算预算。

### 提示缓存、成本与速度

核心 schema 按固定顺序发送，附加工具排在核心之后；不为缓存扩大授权或保留无关工具。每次模型调用重新核对科研证据账本；其临时投影放在当轮真实用户消息之后、后续工具调用组之前，不写回历史，也不拆分调用与结果。引用只序列化一次，按 `entryId` 对照。授权、工具集、模型或来源变化时，正确性优先于缓存复用。

[用量统计](../src/main/services/deep-agent/prompt-cache-usage.ts)区分缓存读取、创建、未缓存与未报告。SDK 提供的输入总数已包含缓存部分，不再相加；只用报告读取量的调用计算命中率，未报告不按零处理。流式用量快照替换已知字段，不累加旧快照。运行限额仍按完整 token 执行。

稳定前缀不保证服务商命中。[OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching)与 [Claude](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)的缓存行为和用量字段应分别核对；Roc 不自动启用可能额外收费的缓存写入或长期保留。测量见[提示缓存与工具选择基准](research-performance.md#提示缓存与工具选择)。

### 如何验收提示与工具合同

核对实际模型请求、默认参数、回执、执行门禁和产物。不绑定旧提示的原句；应验证期望语义、错误后的行为和真实模型是否按要求交付。改写 schema 前后用相同任务、模型、权限、来源和配置比较；同时覆盖错误参数、错误引用、过期来源和越权拒绝。离线受控模型可验证协议，不代替线上质量、计费或 macOS 原生验收。升级前先处理需要保留的在途审批；修订不匹配时应在新回合先核对任务状态。

[压缩摘要](../src/main/services/deep-agent/context/context-summary.ts)将摘要规则放入系统消息，历史消息、工具输出与先前摘要放入带角色和调用标识的 JSON 数据。摘要保留任务目标、用户修正、约束、授权来源、待决审批、实际验证和下一步；目标沿现有 digest 的 `facts` 字段传递。恢复时结合原始证据核对状态，摘要本身不能证明操作成功或已获批准。

最近历史的截断会同时保留 assistant 发出的并行调用以及仍在历史中的全部对应结果。新的模型摘要可以使用上一轮摘要；完整压缩输入仍按范围和内容哈希保存为工件供核对。确定性提示不会覆盖模型摘要的事实或定位信息，每字段最多保留 8 条补充线索。若硬预算要求再裁剪近期消息，先保存可恢复的会话工件，再用包含定位引用的实际提示重新核验容量；无法保留引用时明确失败，不静默丢失。

摘要返回空正文、结构化解析结果也缺失且正常结束时，使用同一模型做一次普通 JSON 摘要调用；提示包含字段类型示例，两次调用都独立计入用量。回退仍执行完整 schema 校验；再次为空、JSON 无效或字段不合规时终止压缩，不继续重试。截断、拒答及畸形工具调用不触发空摘要回退。

空摘要回退记录 `agent.context.summary_fallback`；最终校验失败记录 `agent.context.summary_failed`。日志包含失败分类、未通过校验的已知字段名、响应文本长度及标准化结束原因，并关联 run/thread，不保存摘要正文或推理内容。可运行 `node scripts/query-logs.mjs --grep context_summary` 定位；普通模型调用和结构化调用的文本回退均从消息文本块提取 JSON，再进行相同的 schema 校验。

校验或永久错误需要修正输入或方法；明确的瞬态失败按工具重试限制处理。副作用结果未知时先核对状态或回执，避免重复提交。

[输入预校验](../src/main/services/deep-agent/tool-input-preflight.ts)在副作用预留前使用实际工具 schema 检查参数，保留原始批准参数与输入哈希。无效参数反馈给模型纠正，不制造未知效果；工具执行后抛出的解析异常仍按实际副作用处理。图中断与取消保持原控制流。

## 命令与文件操作

| 操作 | 入口 |
| --- | --- |
| 普通读写、列目录和搜索 | 使用专用文件工具，如 `read_file`、`write_file`、`edit_file`、`ls`、`glob`、`grep` |
| Git 状态、差异、复杂诊断 | `run_isolated_read_command`，工作区只读，禁止网络 |
| 测试、构建和需要在工作区写入的脚本 | `run_shell_command`，写入限于隔离范围，禁止网络 |
| 隔离执行无法完成的本机操作 | `run_trusted_host_command`，显示命令和工作目录，经一次性人工批准后执行 |

Shell 使用实际工作目录和相对路径。虚拟 `/workspace/` 供文件工具使用。命令描述、工具选择和执行授权见[命令合同](../src/main/services/deep-agent/command-tool-contract.ts)及[授权服务](../src/main/services/deep-agent/execution-grant-broker.ts)。RTK 的适用范围见[RTK 集成](rtk-integration.md)。

`read_file` 读取工作区 PDF 时，按工作区绑定的研究项目、文件 SHA-256 和大小查找已发布解析。命中时返回带原始页码的已解析正文，扫描件可直接读取入库时保存的 OCR 文本。可复用的正文投影按当前解析 ID 缓存，每次仍重新核对项目关联、原件哈希和当前解析。没有可用解析时读取 PDF 的文本层；同一工作区后端内，同一字节内容的并行读取和随后分页可复用有界文本缓存。缓存不保存原 PDF，也不缓存失败或 OCR 授权；较大文本仍按原路径读取。分页使用零起点行偏移，继续读取时使用结果给出的 `next offset`。PDF 或当前解析版本变化后从 `offset: 0` 重新读取。

新运行的三个命令入口使用 `roc-command-session-v2`，`wait: completion` 等待终态，`wait: started` 返回会话 ID。`read_command` 读取或等待，`cancel_command` 请求取消。会话绑定 run、thread、子代理执行路径、工作区身份、原命令权限和参数；启动回执不等于进程完成，资源租约与运行收尾覆盖实际执行。重启遗留运行标记未知，禁止重放启动。新版本不设置命令时限，旧 manifest 保留原 schema 与执行合同。

派发前取消仅在原效果预留确认未开始时，以同一事务写入 `not_started` / `not_applied` 终态；无进程结果，原调用不会重放。已经派发或无法确认的命令继续保留未知效果，等待可信核验。

`edit_file` 的 `roc-file-edit-v2` 保留单次精确替换，增加同一工作区文件的 `edits` 列表与可选 `expected_version`。所有替换依次校验后仅发布一次；任一替换校验失败不发布，版本冲突拒绝覆盖。事务回执包含前后 SHA-256 与每项替换次数；`expected_version` 接受先前事务的完整 64 位十六进制哈希，缺失时省略，不能使用 `read_file` 的短版本值。只读文件权限仍拒绝两种编辑形式。旧 manifest 继续使用旧编辑 schema；多文件没有全局原子性承诺。

事务在发布前明确发现版本冲突、无匹配或重复匹配时，返回 `state: rejected`、`effectOutcome: not_applied` 及具体错误，允许重读并修正后再次调用。该结果表示拒绝已完成，文件没有发布；通用异常、读取失败和开始发布后的错误仍按实际副作用处理，不能推断为未写入。

`write_file` 的工作区后端在创建暂存文件前检查目标快照与父目录。此阶段的失败（如父目录不存在或目标不是普通文件）由后端以内部 `ToolEffectNotAppliedError` 明确拒绝，副作用台账记为 `failed_final`，向模型返回普通工具错误，允许修正路径或创建父目录后用新的调用 ID 再试。开始暂存后的失败仍保留原有未知效果处理；错误文本、异常名称或缺少发布标记都不能作为未执行证明，已发布的效果也不能被该拒绝覆盖。没有可信回执的历史 `unknown` 记录不会因此自动改写。

资源协调器同时授予原有运行容量和完整资源集，排队等资源不先占运行槽。专用文件操作使用规范路径与 inode，执行前重新核验；Shell、MCP 与无法精确证明范围的领域操作保留保守声明。取消等待者会移除队列项并记录取消观测。

## 运行中输入与恢复

- [输出完整性中间件](../src/main/services/forge-guardrails/middleware/model-output-integrity.ts)识别到模型输出截断时，拦截整批工具提案并返回关联错误。每个执行图在当前运行中最多纠正一次，次数随 checkpoint 保存。最终答案的格式校验见[响应合同](#最终响应合同)。
- 「纠正当前任务」在下一次安全模型边界送达，「完成后追加」在当前图结束后沿用同一 thread/run。输入以 `submissionId` 幂等入队，正文或类型变化会拒绝。送入上下文表示已到达模型调用边界。
- 运行中产生未知副作用时，停止执行并保存核验交接；同一运行的新工具调用不能绕过未解决的效果。运行诊断支持核验这类中断、重启中断及历史终态的效果。[核验服务](../src/main/services/deep-agent/effect-reconciliation-service.ts)凭目标身份及内容哈希确认内置 `write_file` 已发布，或在暂存文件仍在且原目标未变时确认可重试。身份漂移、缺少证明或其他未知效果会阻止恢复。中断运行核验成功后可继续原 checkpoint；已完成、失败或取消的运行仅更新效果记录，不重新执行任务。

## 最终响应合同

`chat.startRun` 接受可选的 `responseContract`，把明确的机器输出要求交给生产模型循环和任务验收。该输入随 task contract 冻结在 run snapshot 中，checkpoint 恢复使用同一合同。未提供合同的请求沿用原有响应验收。

### 显式输入

输入格式、支持的 Schema 子集及大小限制由 [responseContractSchema](../src/shared/schemas/response-contract.ts) 定义；可执行示例和拒绝用例见[合同测试](../tests/unit/response-contract.test.mjs)。来源 ID 从任务可见输入生成，答案标注和独立评分规则留在评测端。

### 一次纠正与完成验收

一次纠正由 [response-contract-middleware](../src/main/services/deep-agent/response-contract-middleware.ts) 实现，验收和原始终轮哈希由 [TaskContractStore](../src/main/services/deep-agent/task-contract-store.ts) 负责。[真实生产图回归](../evaluation/tests/response-contract-application.test.mjs) 覆盖格式纠正、失败终态、原始回答、checkpoint、用量、取消和合同漂移；[合同单测](../tests/unit/response-contract.test.mjs) 覆盖不可修复输入、纠正次数及工件验收不能绕过响应合同。

响应 JSON 验收通过时，终态的可选 `validatedResponse` 保留原始终轮文本，随原子终态事件、outbox、实时通知及事件快照持久化和重放。`assistantMessage` 仍是聚合会话正文；结构化消费者只能使用 `validatedResponse`，不能从正文猜测或截取 JSON。缺失、失败及旧事件没有该字段。若重复携带终轮文本会超出事件容量预算（按 UTF-8 计，并给事件信封预留 8 KiB），实时、持久化事件和 outbox 一致省略该字段；不改变响应验收结论或原有会话正文的容量限制。快照受容量限制时也整体省略已校验响应，不截断后继续宣称有效；字段缺失的消费者须拒绝应用。

### 答案与能力提示

通用提示要求先确定所问的答案单位和范围，再选择支持完整答案的最小充分证据。判断题遵循任务约定的标签；名单、数值和关系保留必要部分。该指导不截断模型回答，JSON 合法性也不能证明结论或引用具备语义支持。

框架文件工具按当前 execution scope 的 capability manifest 装配。已知精确文件路径可直接读取；`ls` 用于发现未知路径。todo 工具及其操作说明仅在该 scope 授权 `write_todos` 时启用；禁用时保留框架同名覆盖点，防止模型 profile 重新追加该工具。框架记忆继续加载和缓存原有内容。Roc 替换框架默认记忆写入指导，具体内容按当前工具权限选择；用户文本、记忆内容和缓存元数据不变。模型可见性检查和运行时工具授权继续生效。

### QASPER 评测合同

QASPER adapter `qasper-roc-runtime-v3` 从公开 `paper.json` 生成答案/证据 schema，约束 ID 存在且唯一。独立 verifier 额外核对冻结响应合同，最终评分仍绑定 root checkpoint 和最后一次原始模型响应，原生 QASPER grader 保持原样。

比较结果须使用相同数据、adapter、模型、请求配置、工具定义和评分合同；合同变化后应建立兼容基线。受控回归只能验证运行行为，答案 F1、证据 F1、格式失败率与资源差异须由真实模型运行测量。执行方法见[评测指南](../evaluation/README.md)，任务输入与评分定义见[QASPER Task Spec](../evaluation/tasks/qasper/Task.md)。

## 关闭与事件交付

[事件队列](../src/main/plugins/agent/chat-run-event-queue.ts)受事件数和字节预算约束。流关闭或出错时，已入队的事件先交付，再返回结束或传播错误。会话事件的持久化和界面投影见[任务观测](research-task-observability.md)。

[Agent 关闭](../src/main/plugins/agent/active-run-lifecycle.ts)先停止接收启动和恢复请求，清理尚未开始的定时任务和内存中的审批等待，并取消、等待仍在准备和已开始执行的任务。启动在最后一次异步准备之后、写数据库之前检查关闭；模型准备尚未完成时退出，不会新建运行、会话或首条消息。恢复若在执行流准备期间被取消，状态退回待审批或已中断；审批未被消耗，checkpoint 续跑输入只与成功提交的恢复一同写入。已提交的运行仍以原身份和持久 checkpoint 为依据。

MCP 客户端按运行归属。释放时先通知在途初始化取消，等待其完成清理，再关闭已登记客户端。释放中的 session 保留到清理结束，因此适配器关闭会等待已在进行的释放，迟到的连接也会关闭。实现与回归见[MCP 适配器](../src/main/plugins/mcp/mcp-client-adapter.ts)和[会话生命周期测试](../tests/unit/mcp-session-lifetime.test.mjs)。

## Checkpoint 保留与续跑

HTTP 408/425/429/5xx、网络或流式连接故障可触发有界重试。当前运行拥有最新根检查点时，只从该点续跑，不重新提交初始用户输入。未建立本次检查点且无派发回执时，才可重试初始输入；如果有已派发操作但无法验证归属，则停止自动重试，先核对操作回执。已有等待人工决定的恢复保留原输入。会话已有新运行时，不允许让旧运行接上新的根检查点。

每个非保护线程按数量裁剪历史，但优先保留最新根 checkpoint，即使子图后来有更新的记录。只在同一事务内解除指向本次明确裁剪父节点的链接，并删除被裁剪节点的写入；历史损坏的链接不会自动清空。仍可续跑的保护线程不受这项数量裁剪影响。裁剪后的保留边界不等于保留了完整历史，也不允许重放已归档的副作用。

## 文件与长工具输出

文件通过 `/workspace/`、`/memory/` 和 `/skills/` 虚拟路径访问。文本 `read_file` 按零起始行偏移分页，`grep` 按字面子串匹配，`edit_file` 按精确字符串替换。错误后应重新读取或缩小输入。有副作用的调用响应丢失时，先检查状态或回执。工具字段见[文件能力声明](../src/main/services/deep-agent/framework-capability-middleware.ts)。

`research_list_evidence` 按 `offset`/`limit` 分页，默认每页 60 条，用 `nextOffset` 续读。摘录预览最多 800 字符，并返回原长度、截断标记和来源定位。`research_read_artifact` 分别按 `markdownOffset`/`markdownLimit` 与 `claimsOffset`/`claimsLimit` 分页，默认 12000 个 UTF-16 字符和 40 条完整主张；下一偏移为 `null` 时对应部分读完。稿件保留现有 `version` 和章节结构，以完整主张提供正文。各页读取当前内容，修改后须重新读取，不能把不同版本拼为完整证据。越界偏移返回错误。

Roc 关闭框架的消息落盘，通过[上下文压缩管线](../src/main/services/deep-agent/context/context-compaction-pipeline.ts)为大结果生成带作用域与 SHA-256 的引用。`read_context_artifact` 使用同一引用中的 `artifactId` 和 `sha256`，按 UTF-16 单元从偏移 0 读取，再原样传回 `nextOffset`；`complete: true` 且 `nextOffset: null` 表示结束。每页最多 12,000 UTF-16 单元、16 KiB 序列化 JSON，先到的限制生效；不会在代理对中间截断。遇到超长转义或非 ASCII 字符，返回内容可能比要求短。UI 预览与模型恢复分别维护，见 [ADR 0027](adr/0027-retain-roc-context-compaction.md) 和[投影实现](../src/main/services/deep-agent/tool-output-projection.ts)。

## 回归与评测

从仓库根目录选择相关检查：

```sh
node --test tests/unit/context-prompt-policy.test.mjs tests/unit/context-summary.test.mjs tests/unit/run-capability-manifest.test.mjs tests/unit/run-usage-observer.test.mjs tests/unit/context-compaction-pipeline.test.mjs
node --test tests/unit/tool-catalog.test.mjs tests/unit/tool-discovery.test.mjs tests/unit/dynamic-tool-menu.test.mjs tests/unit/tool-roles-runtime.test.mjs tests/unit/research-tool-consolidation.test.mjs tests/unit/research-batch-runtime.test.mjs
node --test evaluation/tests/tool-choice.test.mjs
node scripts/generate-tool-inventory.mjs --check
```

工具数量与暴露范围由[工具清单](../evaluation/lib/tool-exposure/README.md)从实际工厂、注册、manifest 和模型边界生成；运行用量复用现有账本。修改工具后用 `pnpm evaluation:tool-inventory` 更新清单，再检查差异，不在文档手写固定总数。

`pnpm evaluation:tool-exposure --output <全新输出目录> --repeats 3` 运行离线生产策略对照，输入、A–E 策略和质量门槛见[工具暴露评测合同](../evaluation/tasks/tool-exposure/README.md)。同目录的受控模型回放与生产运行循环分别记录实际模型调用和独立文件产物验证；stage inventory 独立记录角色工具、冻结输入与 worker effect 身份。离线菜单召回、少量模型 smoke 与完整质量门禁分别报告，不能用 schema 字节减少代替任务质量或恢复成功。

工具选择回放依赖实际模型请求和响应。比较前固定模型、任务和配置，按[评测指南](../evaluation/README.md)核对工具首选、调用顺序、参数、输入 token 和产物验收。历史实施计划与单次验收结果从 Git 历史查阅，不作为当前通过结论。
