# Scientific RAG 架构与文档

本目录描述当前源码中的科研 PDF、检索、知识抽取与 Wiki 合同，以及取得科学质量结论所需的输入和验证。能力已接入生产不代表完整科学验收通过；运行结果必须依据当次冻结输入、真实调用与独立参考判断。

| 文档 | 用途 |
| --- | --- |
| [数据合同](02-data-contracts.md) | 权威 schema、定位、代次、失效范围与历史保护 |
| [PDF 解析与 Paper IR](parsing.md) | Native/OCR 融合、阅读顺序、结构对象、可选补充及工件生命周期 |
| [索引、检索与证据上下文](retrieval.md) | 分块、嵌入预算、原子发布、六通道、精排、引用验证及可选视觉 |
| [科研知识抽取与 Wiki](extraction.md) | 完整输入、Entity/Fact/Relation、条件来源权限、provider 工具 schema 与知识依赖 |
| [科学评测资格与运行前提](evaluation.md) | corpus 配额、独立参考、六层评分、Baseline/A–I 配对及可用脚本限制 |

产品使用合同见[科研 RAG 与持久 Wiki](../research-rag-wiki.md)，界面位置见[科研工作台](../research-workbench.md)，数据库升级见[数据库存储](../database-storage.md)。

开发检查入口为[开发指南](../development.md)。评测 CLI、隔离与封存见[运行指南](../../evaluation/guides/running.md)，通用实验协议见[实验比较与采用](../../evaluation/guides/experiments.md)，检查要求见[验证方法](../../evaluation/README.md#验证方法)。

## 架构

当前实现使用 Electron main、TypeScript、SQLite/FTS5、现有 embedding service 和 LangChain structured output；renderer 通过 preload/IPC，科研能力属于唯一项目壳。版本来源见[数据合同](02-data-contracts.md)。

```mermaid
flowchart LR
  PDF[原始 PDF / 项目文件] --> Parser[Native / OCR / Mixed 融合]
  Parser --> Artifact[Parse 工件 + 坐标 + 结构对象]
  Artifact --> IR[不可变 Paper IR v2]
  IR --> Chunks[可用原文 / 科研对象分块]
  Chunks --> Candidate[候选索引 + FTS / Dense]
  Candidate --> Active[复核来源后原子发布代次]
  Active --> Retrieval[多意图计划 / 六通道 / 融合 / 可选精排]
  Retrieval --> Context[对象与 Token 预算上下文]
  Context --> Validation[来源重建 / 窄范围句子验证]
  Validation --> Evidence[原始 Evidence / 人工关系审核]
  IR --> Extraction[Entity / Fact / Relation 抽取代次]
  Extraction --> Knowledge[未审核科研知识 / 类型搜索]
  Active --> Card[六节阅读卡片]
  Knowledge --> Wiki[依赖代次的不可变 Wiki 修订]
  Card --> Wiki
  Evidence --> Wiki
  Wiki --> Search[章节 FTS / Dense]
  Active --> Visual[独立视觉任务]
```

## 分层职责

| 层 | 当前所有者（`src/main/plugins/research/`） | 边界 |
| --- | --- | --- |
| Source / Parse | `document-service.ts`、`document-repository.ts`、`document-parser.ts` | 原件、blocks、assets 和坐标按 source/parse 发布；融合保留来源和替代结果，不覆盖旧证据。 |
| Canonical IR | `paper-ir-builder.ts`、`paper-ir-repository.ts` | 独立不可变 IR v2；对象共用 Source Locator，linked/candidate/unknown 保留实际状态。 |
| Chunk / Index | `scientific-index-builder.ts`、`scientific-index-repository.ts`、`scientific-library-index.ts`、`index-service.ts` | 通用与科研候选完成后再事务发布；失败保留旧 active，来源变化仍使旧引用失效。 |
| Retrieval | `scientific-query-orchestrator.ts`、`scientific-query-planner.ts`、`scientific-retrieval-router.ts`、`scientific-reranker.ts` | UI/Agent 共用协调层，最多三轮并保留真实收据；固定项目范围，六通道、快照、取消、配置及候选/时间/上下文预算共同约束结果，来源检查跨越异步模型调用。 |
| Knowledge | `scientific-extraction-service.ts`、`scientific-extraction-repository.ts` | 独立 Entity/Fact/Relation 生成与发布；来源验证不等于人工科学审核。 |
| 按需深读 | `scientific-extraction-deep.ts`、`scientific-extraction-receipts.ts` | 六维卡片之外，按整篇、章节或对象显式生成十一维深读；作者陈述、来源整理、模型推断与 unknown 分开。完整对象与可恢复批次全部通过后原子发布，旧配置不能复用为当前知识。 |
| Wiki | `paper-card-service.ts`、`wiki-repository.ts`、`wiki-scientific-synthesis.ts`、`wiki-scientific-explanation.ts`、`wiki-search.ts` | L1 来源、L2 领域模板、L3 研究综合；引用计划、解释正文和独立支持建议受原始来源约束，指定章节可增量接入新论文。依据摘要传播失效，新增修订保留 human 内容与历史；模型建议未获人工审核，导航命中不是事实支持。 |
| 写作上下文与影响 | `writing-context-service.ts`、`writing-grounding.ts` | 原文检索与 Wiki 导航形成持久依据；仅文献库管理文档中可精确映射的原始块能捕获为既有 Evidence，项目文件索引报告 `evidence_unbound/incomplete`。检查稿件 Claim、数值、单位、实验条件及审核状态，来源变化定位受影响段落；准备回执不能替代正式稿保存或导出闸门。 |
| Optional visual | `paper-visual-processing.ts`、`visual-index-service.ts`、`figure-understanding-service.ts` | 文本索引发布后独立排队，复核来源和配置；派生解释保持未审核。 |

生产装配在 `research-plugin-production.ts`，知识能力注册在 `research-plugin-knowledge.ts`；Agent 工具使用当前注册与共享 schema。没有第二套引用图、证据审核、数据库或前端。Citation 通道复用 Scholarly Relations；科学主张的批准与导出仍经过既有 Evidence/Claim/人工关系审核。

抽取模型、provider 转换和业务校验分别守住自己的边界；工具 schema 合法不能证明科学正确性。共用 schema、对象根拒绝与返回结果验证见[Provider 工具边界](extraction.md#provider-工具-schema-边界)。

## 发布、迁移与验收

Parse/IR、索引、抽取和 Wiki 分别拥有发布身份。跨越异步模型调用时要重新核对来源与配置，候选失败保留已有发布结果；消费者仍须识别来源漂移。完整链路的科学验收需要独立 gold、真实 Fact/Wiki/最终答案及真实项目的实际证据，资格与配对条件见[评测](evaluation.md)。

数据库迁移与启动校验见[数据库存储](../database-storage.md)。保留的索引代次仅可在来源与配置仍兼容时显式切换，历史科学审核按其固定版本读取。
