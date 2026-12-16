# Agent harness

Roc 在 Deep Agents 和 LangGraph 上冻结每次运行的能力清单。运行时按主代理、子代理和执行模式校验工具调用，负责审批、资源准入、效果记录和 checkpoint 恢复。入口见 [run-harness.ts](../src/main/plugins/agent/run-harness.ts) 和[中间件栈](../src/main/services/deep-agent/middleware-stack.ts)。

## 模型可见工具

[动态菜单](../src/main/services/deep-agent/tools/dynamic-menu.ts)决定候选工具。[曝光中间件](../src/main/services/deep-agent/model-tool-exposure.ts)按当前运行和角色筛选。工具出现在搜索结果中不代表获得执行授权。

### 角色与兼容入口

[角色策略](../src/main/services/deep-agent/tools/roles.ts)限制子代理权限。旧运行按冻结的名称和版本恢复，不能用[兼容映射](../src/main/plugins/agent/research-tool-compatibility.ts)替换旧调用。见[工具合并回归](../tests/unit/research-tool-consolidation.test.mjs)。

### 有界批量读取

[批量读取](../src/main/plugins/agent/research-batch-tools.ts)超时后可能只返回部分结果。底层读取结束前仍占用资源，见[运行时回归](../tests/unit/research-batch-runtime.test.mjs)。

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

压缩保留最近两轮调用和结果，同一条 assistant 消息发出的并行调用作为一组处理。旧工具结果过长时，将原文归档，在原位置保留预览和读取引用。已归档的结果不再重复归档，待审批调用和同组结果保持原样。无法读取工件时，保留原消息，必须归档才能继续的步骤会明确失败。

模型摘要优先继承上一版摘要，按剩余预算从最近的完整调用组向前选取历史。单组超限时，保留带来源的摘录与用户请求。上一版摘要本身超限时，按字段保留目标、进度、决定、阻塞和下一步。写入回执和工具缺失提示作为历史线索随摘要传递。完整摘要来源和硬预算下额外裁剪的消息均可通过会话工件恢复。

上下文合同最多直接列出 32 条证据引用。超限时，最近 8 条继续列出，更早的引用存入 `summary_index`。通过 `read_context_artifact` 分页读取索引，按其中的工件 ID 和 SHA-256 逐层查回原文。每次压缩都核验索引和全部下层原文的线程、工作区及哈希。索引只处理证据引用，用户约束、审批、纠正和验收条件仍逐项校验。

无法使用模型分词器时，按文本中的字母、数字、标点与非 ASCII 字符估算用量，保留输出和安全余量。长任务在最近 256 次工具调用内按运行和角色区分重复读取与命令缺失。第三次命中时，当轮提示模型复用已有证据、完成可独立交付的工作并说明未验证项。该提示计入上下文预算，工具回执保持原样。原有最近 10 次调用的循环中止规则仍然生效。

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

[执行器](../src/main/plugins/agent/deep-agent-executor.ts)和[流式测试](../tests/unit/fixtures/agent-stream.mjs)都调用 `stream()`，订阅 `messages`、`updates`、`tasks` 并开启 `subgraphs`，以便区分主代理和子代理的输出。LangGraph 1.8 已弃用图的 `streamEvents({ version: 'v3' })`，本地调用将在 2.0 移除，详见[迁移指南](https://docs.langchain.com/oss/javascript/migrate/event-streaming)。

[事件队列](../src/main/plugins/agent/chat-run-event-queue.ts)受事件数和字节预算约束。流关闭或出错时，已入队的事件先交付，再返回结束或传播错误。会话事件的持久化和界面投影见[任务观测](research-task-observability.md)。

[Agent 关闭](../src/main/plugins/agent/active-run-lifecycle.ts)先停止接收启动和恢复请求，清理尚未开始的定时任务和内存中的审批等待，并取消、等待仍在准备和已开始执行的任务。启动在最后一次异步准备之后、写数据库之前检查关闭；模型准备尚未完成时退出，不会新建运行、会话或首条消息。恢复若在执行流准备期间被取消，状态退回待审批或已中断；审批未被消耗，checkpoint 续跑输入只与成功提交的恢复一同写入。已提交的运行仍以原身份和持久 checkpoint 为依据。

MCP 客户端按运行归属。释放时先通知在途初始化取消，等待其完成清理，再关闭已登记客户端。释放中的 session 保留到清理结束，因此适配器关闭会等待已在进行的释放，迟到的连接也会关闭。实现与回归见[MCP 适配器](../src/main/plugins/mcp/mcp-client-adapter.ts)和[会话生命周期测试](../tests/unit/mcp-session-lifetime.test.mjs)。

## Checkpoint 保留与续跑

升级依赖前，建议先完成需要续跑的任务。[运行版本校验](../src/main/services/deep-agent/agent-builder.ts)会冻结 `package.json` 中的 `dependencies` 和执行代码的哈希。版本变化后，即使 checkpoint 仍在，恢复同一次运行也会触发 `run_harness_revision_changed`。

依赖版本也参与计算[自动记忆的适用范围](../src/main/services/deep-agent/harness-revision.ts)。升级后，仍有效的工作区事实和决策可继续使用。[记忆筛选](../src/main/services/memory/auto-memory-candidates.ts)会隐藏只适用于旧环境的经验，保留原始记录。

HTTP 408/425/429/5xx、网络或流式连接故障可触发有界重试。当前运行拥有最新根检查点时，只从该点续跑，不重新提交初始用户输入。未建立本次检查点且无派发回执时，才可重试初始输入；如果有已派发操作但无法验证归属，则停止自动重试，先核对操作回执。已有等待人工决定的恢复保留原输入。会话已有新运行时，不允许让旧运行接上新的根检查点。

每个非保护线程按数量裁剪历史，但优先保留最新根 checkpoint，即使子图后来有更新的记录。只在同一事务内解除指向本次明确裁剪父节点的链接，并删除被裁剪节点的写入；历史损坏的链接不会自动清空。仍可续跑的保护线程不受这项数量裁剪影响。裁剪后的保留边界不等于保留了完整历史，也不允许重放已归档的副作用。

## 文件与长工具输出

文件通过 `/workspace/`、`/memory/` 和 `/skills/` 虚拟路径访问。文本 `read_file` 按零起始行偏移分页，`grep` 按字面子串匹配，`edit_file` 按精确字符串替换。错误后应重新读取或缩小输入。有副作用的调用响应丢失时，先检查状态或回执。工具字段见[文件能力声明](../src/main/services/deep-agent/framework-capability-middleware.ts)。

[工件分页](../tests/unit/research-tool-pagination.test.mjs)的正文和主张各有游标。按返回值续读，避免在代理对边界跳过字符。内容更新后重新读取，避免混用版本。

[上下文工件](../src/main/services/deep-agent/context/context-artifact-tool.ts)按引用及哈希恢复。UI 预览可能截断，完整性以原文为准。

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
