# Retain Roc’s Context Compaction Pipeline

Roc keeps [`createRocContextCompactionMiddleware`](../../src/main/services/deep-agent/context/context-compaction-pipeline.ts) as its sole conversation compactor. The [harness profiles](../../src/main/services/deep-agent/harness-profiles.ts) exclude Deep Agents’ `SummarizationMiddleware` for both model-provider families, including their subagent stacks.

The decision remains applicable to Deep Agents **1.17.1**, pinned in [package.json](../../package.json). Its default `/conversation_history` path is rejected by the scoped `RocCompositeBackend`. `historyPathPrefix` only changes the directory: history files use `_summarizationSessionId` from state, or a generated middleware session ID, rather than Roc’s thread/workspace artifact identity. Offload failures warn and summarization continues with its generic summary in agent state.

Changing that path alone does not provide Roc’s SHA-256 and scope checks, retained artifacts, Forge compaction edits, structured summary, pinned runtime contracts, typed lifecycle events or hard-limit rules. Trigger and tail-retention policies also differ. The current recovery and artifact-reading contract is maintained in the [Agent harness](../agent-harness.md#文件与长工具输出).

Revisit only with a thread/workspace-scoped retained backend, demonstrated equivalence for pending approvals, source and artifact recovery, message/tool integrity, and main/subagent checkpoint behavior, plus measured cost or summary-quality improvement.
