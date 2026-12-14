# Retain Roc’s Context Compaction Pipeline

Roc keeps its [conversation compactor](../../src/main/services/deep-agent/context/context-compaction-pipeline.ts). Changing the framework history directory alone leaves session-based file names and fallback summaries outside Roc’s thread and workspace recovery contract. [Middleware tests](../../tests/unit/framework-capability-middleware.test.mjs) cover both providers and subagents.

Revisit only with a thread/workspace-scoped retained backend, demonstrated equivalence for pending approvals, source and artifact recovery, message/tool integrity, and main/subagent checkpoint behavior, plus measured cost or summary-quality improvement.
