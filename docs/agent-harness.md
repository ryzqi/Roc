# Agent harness

Roc 在 Deep Agents 和 LangGraph 上冻结每次运行的能力清单。运行时按主代理、子代理和执行模式校验工具调用，负责审批、资源准入、效果记录和 checkpoint 恢复。入口见 [run-harness.ts](../src/main/plugins/agent/run-harness.ts) 和[中间件栈](../src/main/services/deep-agent/middleware-stack.ts)。

## 模型可见工具

[工具暴露中间件](../src/main/services/deep-agent/model-tool-exposure.ts)在每次模型调用前，将冻结 manifest、执行作用域、Plan Mode 限制和角色权限与实际注册工具取交集，再更新系统提示和能力指引。工具实现、注册、授权和当轮模型可见声明分别记录，不能互相替代。

[工具目录](../src/main/services/deep-agent/tools/catalog/index.ts)绑定实际运行时定义与原授权合同，保存 canonical identity、输入 schema、描述、来源、依赖和各自版本。没有声明的输出合同为 `unknown`，缺失示例保持空列表。目录冻结后，恢复与模型调用边界都会检查定义漂移；元数据声明不等于执行结果已校验。

授权包含 `tool_search` 时使用[动态菜单](../src/main/services/deep-agent/tools/dynamic-menu.ts)：按准确名称、别名、词法及可选向量检索选取候选，合并复合任务并补齐授权范围内的前置工具。向量不可用时明确记录回退原因。`tool_search` 返回轻量卡片和参数摘要，选中的完整 schema 在下一次模型调用中加载；发现本身不执行工具或增加权限。低置信度保留发现入口，参数与权限错误不会自动开放整个目录。

主代理和每个子代理执行分别持有菜单与观测事实。依赖满足依据来自真实运行回执；模型文本、重放的搜索卡片和历史句柄不能充当可信执行事实。没有 `tool_search` 的冻结旧 manifest 沿用[科研工具路由](../src/main/services/deep-agent/research-tool-routing.ts)或原授权集合，运行时不补发新能力。

执行继续由冻结权限、资源准入和审批管控。从模型文本恢复工具提案时使用相同可见性策略。现有运行账本记录工具名、schema 哈希、目录版本、暴露原因和角色身份；提示与参数以 [prompt-blocks.ts](../src/main/services/deep-agent/context/prompt-blocks.ts) 及各工具声明为准。

工具声明说明使用时机、结果含义和副作用；参数描述给出 ID 的来源、默认值、范围与续读方式。描述必须与实际校验和返回字段一致。写作上下文的 `contextId` 来自准备工具，检查工具只核验已保存正文；记忆与会话搜索返回的片段仍需按当前任务核实，不能作为新的授权。

MCP 使用 Roc 提供的模型描述与投影后的输入 schema。服务端说明、远程 schema 注释和扩展字段留在模型提示之外，原始合同用于身份校验与执行。互联网搜索由内置 `web_search` 提供，网页读取由 `web_read` 提供，两者通过[搜索平台](search-platform.md)管理供应商、凭据、预算与降级。MCP 不再自动安装 Exa 搜索预设；已有用户配置继续按普通 MCP 管理。详情见 [MCP adapter](../src/main/plugins/mcp/mcp-client-adapter.ts) 和[合同](../src/main/plugins/mcp/mcp-tool-contract.ts)。

| 任务 | 能力齐备时的路径 |
| --- | --- |
| 找新论文 | `research_search_literature` 查候选，获授权后用 `research_add_literature` 收录 |
| 阅读已入库正文 | `research_search_knowledge` 搜索，`research_read_knowledge_context` 补上下文，按需用 `research_capture_evidence` 捕获证据 |
| 核对表格、公式、图片与引文 | `research_search_scientific_knowledge` → `research_read_scientific_context` → `research_validate_scientific_evidence` |
| 写作与查证 | `research_list_artifacts` 定位稿件 → `research_prepare_writing_context` → 编辑实际源文件 → `research_check_draft_grounding`；来源变化时用 `research_review_writing_impact` |
| 看导入进度 | `research_literature_status` 的 `metadataImport` 查询元数据批次，`processing` 查询逐篇处理状态 |

Wiki 用于导航，引用须回到可核验来源。批次的元数据完成和全文处理就绪由[入库合同](research-literature-acquisition.md)分别定义。

检索子代理接收明确的问题、范围、已知来源和输出要求。已有准确 URL 时直接读取，缺少定位时再搜索；返回结论、来源、关键证据与未解决的缺口。搜索摘要不能替代原文核验。

### 角色与兼容入口

[角色策略](../src/main/services/deep-agent/tools/roles.ts)定义 `research`、`literature`、`evidence`、`writing`、`review`、`experiment` 和 `general-purpose`。角色按工具身份、领域和副作用类型收窄父级授权；运行与子代理身份由宿主注入。发现工具、角色描述或 MCP 元数据都不能授予执行权限，Plan Mode 仍保留运行时拒绝检查。

新编译的 manifest 使用以下合并入口；[兼容映射](../src/main/plugins/agent/research-tool-compatibility.ts)仅影响发现和依赖选择。历史 checkpoint 保留原工具名、实现与执行合同，不把旧调用自动改派给新工具。

| 当前入口 | 合并的旧入口 |
| --- | --- |
| `research_project_status`（`summary` / `workflow` / `runs`） | `research_overview`、`research_inspect_workflow`、`research_stage_runs` |
| `research_literature_status`（`metadataImport` / `processing`） | `research_get_literature_import`、`research_get_literature_processing` |
| `research_wiki_search_science` | `research_wiki_search_entities`、`research_wiki_search_facts`、`research_wiki_search_relations` |

状态读取保留时间、错误、分页和来源边界；多次读取不构成原子快照，也不证明文件仍有效或任务已通过核验。导入、取消、重试、写入和发布继续使用独立工具与审批合同。

### 有界批量读取

[`research_batch_read`](../src/main/plugins/agent/research-batch-tools.ts)只组合文献状态、工件正文、科学上下文和 Wiki 章节四类读取。它绑定当前角色已获授权的原工具实例，逐项复核 manifest、作用域和实现身份；缺少所需效果记录通道时拒绝执行。

默认最多 8 项，总等待 10 秒、单项 3 秒，总输出 64 KiB、单项 16 KiB；模型只能缩小宿主预算。逐项回执区分完成、拒绝、跳过、失败与超时。等待超时可以返回部分结果，底层读取的资源租约、并发槽和运行收尾仍持续到实际结束；迟到结果不把原先未知的回执改为成功。

## 提示与上下文恢复

系统提示按稳定性分块，工具指引与当轮声明一致。工作区路径作为 JSON 字符串引用，引用文件与 Skill 路径转义后放入各自数据边界；记忆指引区分已配置的注入来源与可访问位置。

[压缩摘要](../src/main/services/deep-agent/context/context-summary.ts)将摘要规则放入系统消息，历史消息、工具输出与先前摘要放入带角色和调用标识的 JSON 数据。摘要保留任务目标、用户修正、约束、授权来源、待决审批、实际验证和下一步；目标沿现有 digest 的 `facts` 字段传递。恢复时结合原始证据核对状态，摘要本身不能证明操作成功或已获批准。

摘要校验失败时，`agent.context.summary_failed` 日志记录失败分类、未通过校验的已知字段名、响应文本长度及标准化结束原因，并关联 run/thread。日志不保存摘要正文。可运行 `node scripts/query-logs.mjs --grep context_summary_failed` 定位；普通模型调用和结构化调用的文本回退均从消息文本块提取 JSON，再进行相同的 schema 校验。

校验或永久错误需要修正输入或方法；明确的瞬态失败按工具重试限制处理。副作用结果未知时先核对状态或回执，避免重复提交。

## 命令与文件操作

| 操作 | 入口 |
| --- | --- |
| 普通读写、列目录和搜索 | 使用专用文件工具，如 `read_file`、`write_file`、`edit_file`、`ls`、`glob`、`grep` |
| Git 状态、差异、复杂诊断 | `run_isolated_read_command`，工作区只读，禁止网络 |
| 测试、构建和需要在工作区写入的脚本 | `run_shell_command`，写入限于隔离范围，禁止网络 |
| 隔离执行无法完成的本机操作 | `run_trusted_host_command`，显示命令和工作目录，经一次性人工批准后执行 |

Shell 使用实际工作目录和相对路径。虚拟 `/workspace/` 供文件工具使用。命令描述、工具选择和执行授权见[命令合同](../src/main/services/deep-agent/command-tool-contract.ts)及[授权服务](../src/main/services/deep-agent/execution-grant-broker.ts)。RTK 的适用范围见[RTK 集成](rtk-integration.md)。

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

框架文件工具按当前 execution scope 的 capability manifest 装配。已知精确文件路径可直接读取；`ls` 用于发现未知路径。todo 工具及其操作说明仅在该 scope 授权 `write_todos` 时启用；禁用时保留框架同名覆盖点，防止模型 profile 重新追加该工具。框架记忆继续加载和缓存原有内容；未授权 `edit_file` 时，只替换框架追加的写入指导，保留用户文本、记忆内容和缓存元数据。模型可见性检查和运行时工具授权继续生效。

### QASPER 评测合同

QASPER adapter `qasper-roc-runtime-v3` 从公开 `paper.json` 生成答案/证据 schema，约束 ID 存在且唯一。独立 verifier 额外核对冻结响应合同，最终评分仍绑定 root checkpoint 和最后一次原始模型响应，原生 QASPER grader 保持原样。

比较结果须使用相同数据、adapter、模型、请求配置、工具定义和评分合同；合同变化后应建立兼容基线。受控回归只能验证运行行为，答案 F1、证据 F1、格式失败率与资源差异须由真实模型运行测量。执行方法见[评测指南](../evaluation/README.md)，任务输入与评分定义见[QASPER Task Spec](../evaluation/tasks/qasper/Task.md)。

## 关闭与事件交付

[事件队列](../src/main/plugins/agent/chat-run-event-queue.ts)受事件数和字节预算约束。流关闭或出错时，已入队的事件先交付，再返回结束或传播错误。会话事件的持久化和界面投影见[任务观测](research-task-observability.md)。

[Agent 关闭](../src/main/plugins/agent/active-run-lifecycle.ts)先停止接收启动和恢复请求，清理尚未开始的定时任务和内存中的审批等待，并取消、等待仍在准备和已开始执行的任务。启动在最后一次异步准备之后、写数据库之前检查关闭；模型准备尚未完成时退出，不会新建运行、会话或首条消息。恢复若在执行流准备期间被取消，状态退回待审批或已中断；审批未被消耗，checkpoint 续跑输入只与成功提交的恢复一同写入。已提交的运行仍以原身份和持久 checkpoint 为依据。

MCP 客户端按运行归属。释放时先通知在途初始化取消，等待其完成清理，再关闭已登记客户端。释放中的 session 保留到清理结束，因此适配器关闭会等待已在进行的释放，迟到的连接也会关闭。实现与回归见[MCP 适配器](../src/main/plugins/mcp/mcp-client-adapter.ts)和[会话生命周期测试](../tests/unit/mcp-session-lifetime.test.mjs)。

## 文件与长工具输出

文件通过 `/workspace/`、`/memory/` 和 `/skills/` 虚拟路径访问。文本 `read_file` 按零起始行偏移分页，`grep` 按字面子串匹配，`edit_file` 按精确字符串替换。错误后应重新读取或缩小输入。有副作用的调用响应丢失时，先检查状态或回执。工具字段见[文件能力声明](../src/main/services/deep-agent/framework-capability-middleware.ts)。

`research_list_evidence` 按 `offset`/`limit` 分页，默认每页 60 条，用 `nextOffset` 续读。摘录预览最多 800 字符，并返回原长度、截断标记和来源定位。`research_read_artifact` 分别按 `markdownOffset`/`markdownLimit` 与 `claimsOffset`/`claimsLimit` 分页，默认 12000 个 UTF-16 字符和 40 条完整主张；下一偏移为 `null` 时对应部分读完。稿件保留现有 `version` 和章节结构，以完整主张提供正文。各页读取当前内容，修改后须重新读取，不能把不同版本拼为完整证据。越界偏移返回错误。

Roc 关闭框架的消息落盘，通过[上下文压缩管线](../src/main/services/deep-agent/context/context-compaction-pipeline.ts)为大结果生成带作用域与 SHA-256 的引用。`read_context_artifact` 使用同一引用中的 `artifactId` 和 `sha256`，按 UTF-16 字符偏移和返回的 `nextOffset` 续读。UI 预览与模型恢复分别维护，见 [ADR 0027](adr/0027-retain-roc-context-compaction.md) 和[投影实现](../src/main/services/deep-agent/tool-output-projection.ts)。

## 回归与评测

从仓库根目录选择相关检查：

```sh
node --test tests/unit/context-prompt-policy.test.mjs tests/unit/context-summary.test.mjs tests/unit/run-capability-manifest.test.mjs tests/unit/run-usage-observer.test.mjs tests/unit/context-compaction-pipeline.test.mjs
node --test tests/unit/tool-catalog.test.mjs tests/unit/tool-discovery.test.mjs tests/unit/dynamic-tool-menu.test.mjs tests/unit/tool-roles-runtime.test.mjs tests/unit/research-tool-consolidation.test.mjs tests/unit/research-batch-runtime.test.mjs
node --test evaluation/tests/tool-choice.test.mjs
node scripts/generate-tool-inventory.mjs --check
```

工具数量与暴露范围由[工具清单](../evaluation/lib/tool-exposure/README.md)从实际工厂、注册、manifest 和模型边界生成；运行用量复用现有账本。修改工具后用 `pnpm evaluation:tool-inventory` 更新清单，再检查差异，不在文档手写固定总数。

`pnpm evaluation:tool-exposure --output <全新输出目录> --repeats 3` 运行离线生产策略对照，输入、A–E 策略和质量门槛见[工具暴露评测合同](../evaluation/tasks/tool-exposure/README.md)。当前适配器没有真实模型执行和独立结果生产器；离线菜单召回、schema 字节与工程门禁不能证明任务质量，模型指标仍需真实运行证据。

工具选择回放依赖实际模型请求和响应。比较前固定模型、任务和配置，按[评测指南](../evaluation/README.md)核对工具首选、调用顺序、参数、输入 token 和产物验收。历史实施计划与单次验收结果从 Git 历史查阅，不作为当前通过结论。
