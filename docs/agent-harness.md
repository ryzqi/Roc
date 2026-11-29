# Agent harness

Roc 在 Deep Agents 和 LangGraph 上冻结每次运行的能力清单。运行时按主代理、子代理和执行模式校验工具调用，负责审批、资源准入、效果记录和 checkpoint 恢复。入口见 [run-harness.ts](../src/main/plugins/agent/run-harness.ts) 和[中间件栈](../src/main/services/deep-agent/middleware-stack.ts)。

## 模型可见工具

[工具暴露中间件](../src/main/services/deep-agent/model-tool-exposure.ts)在每次模型调用前，用冻结的 manifest 筛选框架与 Roc 注册的工具，并按实际工具名刷新系统提示和能力指引。[科研工具路由](../src/main/services/deep-agent/research-tool-routing.ts)只在持有所需科研入口工具的主代理运行中启用。它识别直接问答、发现、导入、证据核验、写作和阶段操作，缩小该次调用的科研工具集。含糊或复合请求、工具返回错误后及固定窄范围的任务沿用原授权范围。Plan Mode 与子代理遵守各自的作用域。

工具路由只影响模型可见声明。执行仍由冻结权限、准入和审批管控。从模型文本恢复工具提案时使用相同路由。运行用量事件记录工具名和 schema 哈希，用于核对当次上下文估算和调用事实。提示块、工具描述和参数以 [prompt-blocks.ts](../src/main/services/deep-agent/context/prompt-blocks.ts) 及各工具声明为准。

MCP 使用 Roc 提供的模型描述与投影后的输入 schema。服务端说明、远程 schema 注释和扩展字段留在模型提示之外，原始合同用于身份校验与执行。受审的 Exa 搜索预设使用专用描述。详情见 [MCP adapter](../src/main/plugins/mcp/mcp-client-adapter.ts) 和[合同](../src/main/plugins/mcp/mcp-tool-contract.ts)。

| 任务 | 能力齐备时的路径 |
| --- | --- |
| 找新论文 | `research_search_literature` 查候选，获授权后用 `research_add_literature` 收录 |
| 阅读已入库正文 | `research_search_knowledge` 搜索，`research_read_knowledge_context` 补上下文，按需用 `research_capture_evidence` 捕获证据 |
| 核对表格、公式、图片与引文 | `research_search_scientific_knowledge` → `research_read_scientific_context` → `research_validate_scientific_evidence` |
| 写作与查证 | `research_prepare_writing_context` → 编辑实际源文件 → `research_check_draft_grounding` |
| 看导入进度 | `research_get_literature_import` 核对元数据，`research_get_literature_processing` 核对逐篇处理状态 |

Wiki 用于导航，引用须回到可核验来源。批次的元数据完成和全文处理就绪由[入库合同](research-literature-acquisition.md)分别定义。

## 运行中输入与恢复

- [输出完整性中间件](../src/main/services/forge-guardrails/middleware/model-output-integrity.ts)识别到模型输出截断时，拦截整批工具提案并返回关联错误。每个执行图在当前运行中最多纠正一次，次数随 checkpoint 保存。最终答案的格式校验见[响应合同](agent-response-contract.md)。
- 「纠正当前任务」在下一次安全模型边界送达，「完成后追加」在当前图结束后沿用同一 thread/run。输入以 `submissionId` 幂等入队，正文或类型变化会拒绝。送入上下文表示已到达模型调用边界。
- 重启中断后，可在运行诊断中核对内置 `write_file` 的未知效果。[核对服务](../src/main/services/deep-agent/effect-reconciliation-service.ts)凭目标身份及内容哈希确认已发布，或在暂存文件仍在且原目标未变时确认可重试。身份漂移、缺少证明或其他未知效果会阻止恢复。核对成功后继续原 checkpoint。

## 文件与长工具输出

文件通过 `/workspace/`、`/memory/` 和 `/skills/` 虚拟路径访问。文本 `read_file` 按零起始行偏移分页，`grep` 按字面子串匹配，`edit_file` 按精确字符串替换。错误后应重新读取或缩小输入。有副作用的调用响应丢失时，先检查状态或回执。工具字段见[文件能力声明](../src/main/services/deep-agent/framework-capability-middleware.ts)。

Roc 关闭框架的消息落盘，通过[上下文压缩管线](../src/main/services/deep-agent/context/context-compaction-pipeline.ts)为大结果生成带作用域与 SHA-256 的引用。`read_context_artifact` 使用同一引用中的 `artifactId` 和 `sha256`，按 UTF-16 字符偏移和返回的 `nextOffset` 续读。UI 预览与模型恢复分别维护，见 [ADR 0027](adr/0027-retain-roc-context-compaction.md) 和[投影实现](../src/main/services/deep-agent/tool-output-projection.ts)。

## 回归与评测

```sh
node --test tests/unit/context-prompt-policy.test.mjs tests/unit/run-capability-manifest.test.mjs tests/unit/run-usage-observer.test.mjs tests/unit/context-compaction-pipeline.test.mjs
node --test evaluation/tests/tool-choice.test.mjs
```

工具选择回放依赖实际模型请求和响应。比较前固定模型、任务和配置，按[评测指南](../evaluation/README.md)核对工具首选、调用顺序、参数、输入 token 和产物验收。历史设计取舍可追溯至 [Codex / Pi 源码对照](https://github.com/ryzqi/Roc/blob/9b403f0d4c5917feb97c43df32f663f19772562f/docs/codex-pi-harness-analysis.md)。
