# 文档索引

产品简介与启动入口见根 [README](../README.md)，统一术语见 [CONTEXT](../CONTEXT.md)，开发命令见[开发指南](development.md)。本目录维护当前操作、实现合同和可重跑的测量方法；架构取舍归 ADR，评测方法归 [evaluation](../evaluation/README.md)。历史调研、阶段报告和旧数字查 Git 历史。

## 按任务阅读

| 任务 | 入口与后续文档 |
| --- | --- |
| 安装并开始研究 | [快速开始](../README.md#快速开始)、[工作台](research-workbench.md)、[文献入库](research-literature-acquisition.md) |
| 开发、测试与维护 | [开发指南](development.md)、[原生界面验收](development.md#原生界面验收入口)、[数据库维护](database-storage.md)、[发布](github-releases.md) |
| 用知识库写论文 | [Wiki 与原文检索](research-rag-wiki.md#论文写作wiki-导航与原文检索互补)、[写作与检查](research-writing-checks.md#agent-写作顺序)、[科研交付](research-exports.md) |
| 维护 Agent | [上下文与工具](agent-harness.md)、[记忆](agent-memory.md)、[缓存测量](research-performance.md#提示缓存与工具选择) |
| 理解实现合同 | [架构与升级路径](architecture.md)、下方专题文档；领域术语统一见 [CONTEXT](../CONTEXT.md)，架构取舍见 [ADR](#架构决定) |
| 运行或复核评测 | [评测指南](../evaluation/README.md)、[Scientific RAG](scientific-rag/README.md)、[语料合同](../evaluation/corpora/scientific-rag/README.md) |
| 准备随包资源 | [科研工具链](../resources/research-runtime/README.md)、[解析模型](../resources/research-models/README.md)、[内置技能](builtin-skills.md) |

操作方法由专题页维护，源码入口和测试命令从索引链接过去；资源目录保留安装、来源与许可，评测目录保留任务、语料和验收合同。当前通过结论以对应提交的测试记录为准。

## 工作台与执行

| 文档 | 内容 |
| --- | --- |
| [组件与交互设计契约](design-system.md) | 对象打开、页面骨架、状态与视觉约束、官方设计参考 |
| [UX 与动效合同](ux-motion/README.md) | 状态索引、动效生命周期、验收矩阵和采样协议 |
| [科研工作台](research-workbench.md) | 壳层、路由、助手输入与停止确认、文稿编辑和异步表单 |
| [终端会话](terminal-sessions.md) | PTY 所有权、显示分离、输出回放与窗口清理 |
| [科研工件检查器](research-artifact-inspector.md) | 工件快照、影响报告、定向修复、生产文件与人工审核版本 |
| [Idea Canvas、方法计划与结果评估](research-ideas.md) | 构思晋升、方案批准与结果裁决 |
| [科研实验](research-experiments.md) | TypeScript、Python、Notebook、结果指标、审核比较与外部实验回流 |
| [Python 环境自动准备、预检与执行](research-python-environment.md) | CPython 自动发现、冻结检查与执行边界 |
| [科研执行资源治理](research-execution-resources.md) | 计算准入、资源采样、原生隔离与崩溃清理 |
| [ResearchTask：任务事实、执行观测与离线诊断](research-task-observability.md) | 任务上下文、用量、日志、Trace 与诊断 |
| [Agent 记忆](agent-memory.md) | 项目隔离、运行快照、长期记忆与验证边界 |
| [Agent harness 工具、提示词与响应](agent-harness.md) | 上下文、工具可见性、权限、提示缓存、运行恢复与回执 |
| [搜索与网络](search-platform.md) | 内置搜索、网页读取、多 Key、免费预算、学术来源与质量评测 |

## 文献、阅读与综述

| 文档 | 内容 |
| --- | --- |
| [学术检索融合](research-literature-fusion.md) | 多源检索、融合、原始池与执行回执 |
| [文献自动入库](research-literature-acquisition.md) | 全文获取、可恢复文件批次、共享解析、处理进度与删除 |
| [Zotero 本地只读接入](research-zotero.md) | Zotero 本地只读同步、检查点与附件导入 |
| [原 PDF 与解析定位](research-pdf-navigation.md) | 原文/解析导航、坐标、批注与证据定位 |
| [结构化阅读、笔记与学术雷达](research-reading-radar.md) | 结构化阅读、笔记、翻译与学术雷达 |
| [证据来源与关系审核](research-evidence-relations.md) | 固定来源、主张关系、人工审核与来源替代 |
| [解析模型](../resources/research-models/README.md) | 轻量与完整档位、模型安装与系统要求 |
| [Ovis 安装与输出](research-ovis-lifecycle.md) | 安装生命周期和恢复，另见[原始输出与定位合同](research-ovis-source-contract.md) |
| [科研 RAG 与持久 Wiki](research-rag-wiki.md) | 正文筛选、科研分块、图表、精排、卡片与 Wiki 修订 |
| [学术关系来源快照](research-scholarly-relations.md) | 引文网络、来源关系与数据边界 |
| [系统性综述](research-systematic-review.md) | 协议、筛选、提取、质量评价与综述报告 |
| [文献持续监控](research-monitors.md) | 保存检索、增量监控与用户确认 |

## 写作与交付

| 文档 | 内容 |
| --- | --- |
| [科研写作与检查](research-writing-checks.md) | 证据大纲、工作稿同步、文献字段、数值映射、引文审核与 Vale |
| [科研图稿](research-figures.md) | Vega 定量图稿、Mermaid 方法图与人工数据映射 |
| [审稿回复矩阵与外部反馈](research-response-matrix.md) | Word/PDF 意见导入、回复及处理历史 |
| [期刊检查与投稿包](research-journal-compliance.md) | 版本化规则、符合性报告、实际 PDF 预检与署名／匿名包 |
| [科研最终导出](research-exports.md) | 冻结正文、审核快照、DOCX/HTML 与 arXiv 候选包 |
| [科研 RO-Crate 合同](research-ro-crate.md) | RO-Crate 侧车、实体关系与公开投影 |

## 科研资源与外部服务

| 文档 | 内容 |
| --- | --- |
| [科研资源与 DataCite 元数据观察](research-resources.md) | 资源注册、来源快照与 OSF 访问政策 |
| [Hugging Face fixed revision resources](research-huggingface.md) | Hub 元数据、固定 revision 与用户批准下载 |
| [OpenReview public observations](research-openreview.md) | OpenReview 只读导入与来源政策 |
| [Reviewed Zenodo publication](research-zenodo.md) | Zenodo 草稿、独立发布批准与 DOI 回执 |

## 开发与评测

| 文档 | 内容 |
| --- | --- |
| [数据库存储](database-storage.md) | 当前结构、启动升级、备份与离线恢复 |
| [属性测试与历史回归](property-tests.md) | 生成输入、覆盖映射、失败复跑与新增回归 |
| [评测指南](../evaluation/README.md) | 套件、输入资格、运行、对照与证据保留 |
| [工具清单](../evaluation/lib/tool-exposure/README.md)与[工具暴露评测](../evaluation/tasks/tool-exposure/README.md) | 实际注册、授权、当轮菜单、离线策略对照及真实模型证据要求 |
| [文献检索与获取评测](literature-evaluation.md) | 公网捕获、独立标注、排名与获取指标及受控工程检查 |
| [macOS GitHub 发布](github-releases.md) | main 自动预发布、版本标签发布、本地预演与失败重试 |
| [科研性能测量](research-performance.md) | macOS 与科研管线测量入口、协议边界和资源预算 |
| [Scientific RAG 专题索引](scientific-rag/README.md) | 生产架构、数据合同、抽取协议与科学评测资格 |
| [内置技能](builtin-skills.md) | 阶段资源与执行准备、上游技能安装、固定提交同步与许可 |
| [RTK 集成](rtk-integration.md) | 随包 RTK、显式压缩与生产命令工具边界 |

## 架构决定

ADR 记录决定、理由与代价，功能操作由上面的专题维护。项目入口、单一工作台与阶段能力的取舍统一见 ADR 0022。

| ADR | 决定 |
| --- | --- |
| [0020](adr/0020-conversation-drives-stages.md) | 对话驱动阶段 |
| [0022](adr/0022-single-frontend-after-cutover.md) | 项目入口与单一工作台，阶段能力复用助手和检查器 |
| [0023](adr/0023-visual-and-motion-spec.md) | 视觉与动效口径 |
| [0025](adr/0025-typst-report-engine.md) | 导出附带报告用 Typst，不替换 LaTeX 主链 |
| [0026](adr/0026-async-secret-storage.md) | 密钥存储只有异步一条路 |
| [0027](adr/0027-retain-roc-context-compaction.md) | Retain Roc’s Context Compaction Pipeline |
| [0028](adr/0028-execution-task-ownership.md) | 执行协议共享，根任务与节点事实归一个持久所有者 |
| [0029](adr/0029-scientific-verification-boundaries.md) | 科研核验建议与人工证据决定分开保存 |
| [0030](adr/0030-required-skill-contracts.md) | 十一阶段 Skill 必填 Manifest，共用上下文装配 |
| [0031](adr/0031-owned-runtime-drain.md) | 异步所有权、依赖保持与有界关停 |

视觉与动效的实现规范是 [tokens.css](../src/renderer/styles/tokens.css) 和 [motion.ts](../src/renderer/shared/motion.ts)；文档不复制一套 token。工具链与许可证见 [research-runtime](../resources/research-runtime/README.md)，阶段技能见 [research-skills](../resources/research-skills)。

## 测试 seam

源码中 `ROC_SMOKE` 注释所指的替代行为清单统一维护在[开发指南](development.md#测试替代行为)。
真实工具链与受控响应的边界见[集成测试](../tests/integration/README.md)，科研工作流数据见[夹具说明](../tests/fixtures/research-workflow/README.md)。安全策略实现的本地说明见 [Forge guardrails](../src/main/services/forge-guardrails/README.md)。
