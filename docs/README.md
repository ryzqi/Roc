# 文档索引

先看[安装与快速开始](../README.md#快速开始)、[工作台与快捷键](research-workbench.md)或[开发指南](development.md)。领域术语见 [CONTEXT](../CONTEXT.md)。

## 科研流程

| 要做什么 | 操作与实现 |
| --- | --- |
| 找论文 | [多源检索与排序](research-literature-fusion.md) · [持续监控](research-monitors.md) · [学术雷达](research-reading-radar.md) |
| 建文献库 | [全文获取与批量入库](research-literature-acquisition.md) · [Zotero 同步](research-zotero.md) · [筛选与多选](research-workbench.md#文献库) |
| 解析文档 | [模型准备](../resources/research-models/README.md) · [Ovis 安装与恢复](research-ovis-lifecycle.md) · [原始输出与定位](research-ovis-source-contract.md) |
| 阅读与核查 | [PDF 定位与批注](research-pdf-navigation.md) · [阅读与笔记](research-reading-radar.md#阅读与笔记布局) · [引文与撤稿](research-scholarly-relations.md) · [证据审核](research-evidence-relations.md) |
| 整理知识 | [检索与 Wiki](research-rag-wiki.md) · [系统性综述](research-systematic-review.md) · [Scientific RAG 架构](scientific-rag/README.md) |
| 查外部资源 | [DataCite 与实验关联](research-resources.md#datacite) · [Hugging Face 固定版本下载](research-resources.md#hugging-face) · [OpenReview 公开记录](research-resources.md#openreview) |
| 设计与运行实验 | [构思与方法](research-ideas.md) · [实验与结果比较](research-experiments.md) · [Python 环境](research-python-environment.md) · [计算资源与隔离](research-execution-resources.md) |
| 写作与修订 | [从 Wiki 回查原文](research-rag-wiki.md#论文写作wiki-导航与原文检索互补) · [文稿编辑与编译](research-workbench.md#文件与-latex) · [写作检查](research-writing-checks.md) · [图稿](research-figures.md) |
| 审核与交付 | [工件检查器](research-artifact-inspector.md) · [审稿回复](research-response-matrix.md) · [期刊与投稿包](research-journal-compliance.md) · [导出](research-exports.md) · [RO-Crate](research-ro-crate.md) · [Zenodo 发布](research-zenodo.md) |

## 开发与评测

| 任务 | 入口 |
| --- | --- |
| 开发与排障 | [按变更选择检查](development.md#按变更选择检查) · [日志查询](development.md#应用日志查询) · [数据库升级与恢复](database-storage.md) · [属性测试](property-tests.md) |
| 界面与交互 | [设计规范](design-system.md) · [动效与状态](ux-motion/README.md) · [原生验收](development.md#原生界面验收入口) · [终端会话](terminal-sessions.md) |
| Agent 与任务 | [上下文与工具](agent-harness.md) · [记忆](agent-memory.md) · [任务诊断](research-task-observability.md) · [搜索与网络](search-platform.md) · [RTK](rtk-integration.md) |
| 打包与发布 | [科研工具链](../resources/research-runtime/README.md) · [许可](../resources/research-runtime/licenses/README.md) · [内置技能](builtin-skills.md) · [macOS 发布](github-releases.md) |
| 评测与测量 | [评测指南](../evaluation/README.md) · [工具清单](../evaluation/lib/tool-exposure/README.md) · [工具暴露](../evaluation/tasks/tool-exposure/README.md) · [文献检索与获取](literature-evaluation.md) · [科学语料](../evaluation/corpora/scientific-rag/README.md) · [性能测量](research-performance.md) |

## 架构决定

ADR 记录决定、理由与代价，功能操作由上面的专题维护。项目入口、单一工作台与阶段能力的取舍统一见 ADR 0022。

| ADR | 决定 |
| --- | --- |
| [0020](adr/0020-conversation-drives-stages.md) | 对话驱动阶段 |
| [0022](adr/0022-single-frontend-after-cutover.md) | 项目入口与单一工作台，阶段能力复用助手和检查器 |
| [0023](adr/0023-visual-and-motion-spec.md) | 视觉与动效口径 |
| [0025](adr/0025-typst-report-engine.md) | 导出附带报告用 Typst，不替换 LaTeX 主链 |
| [0026](adr/0026-async-secret-storage.md) | 密钥存储只有异步一条路 |
| [0027](adr/0027-retain-roc-context-compaction.md) | 保留 Roc 上下文压缩流程 |
| [0028](adr/0028-execution-task-ownership.md) | 执行协议共享，根任务与节点事实归一个持久所有者 |
| [0029](adr/0029-scientific-verification-boundaries.md) | 科研核验建议与人工证据决定分开保存 |
| [0030](adr/0030-required-skill-contracts.md) | 十一阶段 Skill 必填 Manifest，共用上下文装配 |
| [0031](adr/0031-owned-runtime-drain.md) | 异步所有权、依赖保持与有界关停 |

## 测试 seam

源码中 `ROC_SMOKE` 注释所指的替代行为清单统一维护在[开发指南](development.md#测试替代行为)。
真实工具链与受控响应的边界见[集成测试](../tests/integration/README.md)，科研工作流数据见[夹具说明](../tests/fixtures/research-workflow/README.md)。安全策略实现的本地说明见 [Forge guardrails](../src/main/services/forge-guardrails/README.md)。
