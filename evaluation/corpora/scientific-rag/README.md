# Scientific RAG Phase 0 corpus

本目录维护自采 gold 的 schema、来源锁和配额合同；生产能力与公开组件轨道见[Scientific RAG 索引](../../../docs/scientific-rag/README.md)。公开组件只在其原始标注和观测范围内解释，不改变这里的人工 gold 门槛。

[manifest.json](manifest.json) 声明原始 PDF、独立结构标注和问题文件。资格以实际输入的 checker 输出为准；Schema/Task Specs 的 agent review 不构成人工 Ground Truth，下载缓存是否存在也不代表质量通过。

公开来源使用各自内容锁：[QASPER/结构页面](public-sources.lock.json)、[SciEGQA](sciegqa-sources.lock.json)与[选样集合](sciegqa-cohort.lock.json)、[SciDQA](scidqa-sources.lock.json)、[M3SciQA PDF](m3sciqa-pdf-sources.lock.json)、[专家来源](expert-sources.lock.json)。保留锁内 revision、原始 URL/hash、许可、上游人工或辅助标注的真实来源；不编造本地 reviewer。公开问答、文本段落或页面子集不替代完整类别/结构 gold，自采 checker 不授予它们额外资格。

仓库根目录执行：

```sh
pnpm evaluation:scientific-rag:check
pnpm evaluation:scientific-rag:check --corpus /absolute/corpus/manifest.json --output /absolute/new-readiness.json
```

输出是确定性 readiness 报告。exit 0 只说明所声明版本的输入资格检查通过；exit 2 说明缺资料、配额、人审记录或来源不一致。输出文件必须不存在；检查不覆盖旧报告、不下载论文、不调用模型、不读写生产数据库、不产生质量分数。checker 的 `scientificBaselineReady` 始终 false；完整科学基线须另行真实测量与验收。

[论文](#原始论文)、[结构标注](#人工结构标注)、[问题](#人工问题与证据) 分别保存原始数据、独立 gold 和证据题。私有语料置于 evaluation/local 或仓库外；从其他目录传入 manifest 时，全部文件必须位于其目录内。manifest 不能引用外部路径或借助软链接越过根目录。

资格检查验证真实可读 PDF/hash、全部页、结构/object 引用、人审内容 digest、证据精确 span、唯一来源与类别配额。合同要求至少 45 个独立 PDF 和 200 题，具体类别见下文与 [schema](../../lib/scientific-rag-corpus.mjs)。它无法凭审核者姓名证明人类身份，也不能自动判断论文真实性、许可、科学答案正确性或标注完整性；这些由真实人工记录和独立核验承担。synthetic、pending、engineering_fixture 不能以其来源声明通过真实语料门槛。

## 独立观测与评分入口

以下是独立脚本，不是 `pnpm evaluate run --suite scientific-*`。完整输入、精确参数以链接源码为准；仅在准备好可读取的原始 PDF、保存运行和新输出路径后执行。

| 入口 | 输入与边界 |
|---|---|
| [score-scientific-pdf.mjs](../../../scripts/score-scientific-pdf.mjs) | `--run`、`--source-root`、`--output`；gold 模式用 `--manifest`，先检查完整语料；`--observe` 与 manifest 互斥，只导出已核验预测，质量为 null |
| [resolve-scientific-evidence.mjs](../../../scripts/resolve-scientific-evidence.mjs) | `--run`、`--output`，可选 `--manifest` 或 `--observe`；重建原 PDF/SQLite 来源，仅唯一精确块对应可绑定 gold |
| [capture-scientific-context-reads.mjs](../../../scripts/capture-scientific-context-reads.mjs) | `--run`、`--output`；对兼容只读库进行新的生产 context 读取，不冒充历史 Agent context |
| [score-scientific-retrieval.mjs](../../../scripts/score-scientific-retrieval.mjs) | `--run`、`--bindings`、`--output`，可选 `--manifest`、`--context`；显式绑定 gold query 与保存请求，先检查完整语料，缺请求或不兼容范围保持 NA |

这些入口不创建人工 gold，也不自动授予完整 scientific baseline；`scientificBaselineReady` 保持 false。精确评分与原始证据合同见 [parser](../../tasks/scientific-parser/Task.md)、[objects](../../tasks/scientific-objects/Task.md)及 [retrieval](../../tasks/scientific-retrieval/Task.md)。公共组件优化和执行授权的范围定位见[专题索引](../../../docs/scientific-rag/README.md)。

## P0 冻结合同 v2

新建语料使用 manifest `schemaVersion: 2`。原 v1 仍供历史记录复评分，不会因此取得 v2 冻结基线资格。v2 在既有 PDF、结构标注、问题字节 hash 之外增加 `baseline`：

```json
{
  "source": { "path": "baseline/source.json", "sha256": "<sha256 of file bytes>" },
  "configuration": { "path": "baseline/configuration.json", "sha256": "<sha256 of file bytes>" }
}
```

`source.json` 使用现有 `evaluation/lib/common.mjs` 的 `sourceIdentity()` 输出：Git commit、dirty、文件路径/hash 清单、清单 sourceHash、pnpm lockfileHash、Node/OS/arch。checker 核验清单内部一致性与锁文件绑定；这不是签名，也不会重新取得历史源码。执行端仍需核对运行源码与冻结快照，保留原 checkout 或可重建版本。

`configuration.json` 使用 `scientificBaselineConfigurationSchema`：parser id/revision/fingerprint、retrievalMode、embedding/reranker/generation 的 provider/model/revision、execution 的 timeoutMs/maxModelCalls/maxInputTokens/maxOutputTokens/repetitions。缺模型用 null；hybrid 必须声明 embedding。配置不得含 API key、认证头或其他 secret，严格 schema 拒绝额外字段。配置身份不证明模型当前可运行；真正运行和 transport 证据另行保存。

v2 问题显式保存 `schemaVersion: 2`、`answerability`、`requiredConditions`，详见[问题合同](#人工问题与证据)。旧问题不能静默补默认条件或重用变更前审核 hash。

报告 `stages` 分别列出 parser、retrieval、extraction、wiki、writing 的 `inputReady` 和 `missingInputs`。所有阶段的 `executionStatus` 保持 `not_run`、`qualityStatus` 保持 `not_evaluated`、`qualityMetrics` 为 null。Parser/retrieval 具备完整参考和冻结配置时可以输入就绪；完整 Entity/Fact 库存、Wiki 事实与增量场景、写作 Claim/修订任务尚需独立准备，不会因基础 corpus 通过而自动合格。

当前提交的自采 manifest 为 pending，未登记任何 PDF 或人审题目，baseline 为 null。这仅说明这份自采合同尚未准备完毕；不代表机器没有 PDF、公开上游标注、模型或可用组件评测素材。公开缓存和其许可/审核边界须按各自来源锁另行审计，不能改写为本地独立人工 gold。P0 尚缺登记并授权的原 PDF、独立结构与题目审核、来源配置锁，以及抽取/Wiki/写作专属参考。建议的 60 篇、310 道知识问答、30 组 Wiki 增量、20 组写作是后续建设目标，不是既有数量，也不替代当前 45/200 的合同版本。

## 原始论文

把获准使用的原始 PDF 放在 `papers/` 目录；manifest 固定相对路径、SHA-256、来源 URI、许可和一个主要类别。不要提交私有或无再分发许可的论文。目录中的本地 PDF 默认不进入 Git。

配额按唯一 PDF sourceHash 计数：双栏 10 篇；单栏、公式密集、表格密集、图像密集、扫描件、混合语言、长附录各 5 篇。精确类别键见 [scientificPaperQuotas](../../lib/scientific-rag-corpus.mjs)。PDF 必须能实际打开且未加密；重复文件、换名或修改类别不能增加独立论文数量。真实性、来源许可和类别仍需人工核查，工具只校验记录和字节身份。

## 人工结构标注

每篇独立 JSON，使用 [scientificAnnotationSchema](../../lib/scientific-rag-corpus.mjs)。manifest 的 annotationHash 固定文件字节。不要把当前 Parser 的输出自动复制为人工 Ground Truth。

字段为 schemaVersion=1、annotationVersion=scientific-gold-v1、paperId/sourceHash、parseRef、coordinateSystem、pages、blocks、expectedSections/Tables/Figures/Equations/Citations 和 review。pages 覆盖全部真实页数，保存人工 transcript；blocks 保存独立 gold ID、page、kind、text、readingOrder 和 bbox。所有 block/object ID 建议加 paperId 前缀。

gold bbox 使用 `TOPLEFT_NORMALIZED`：按原 PDF 页旋转后的 CropBox 可见范围归一化 `[x0,y0,x1,y1]`，每个数在0–1之间；评测适配器须从生产坐标合同转换，不能通过字符索引猜坐标。query 的 start/end 是 gold block.text 中的 UTF-16 偏移。gold 是独立参考，与生产 parse locators 不混用。基于已有 parse 标注时 parseRef 固定 parseId/parseHash/parserFingerprint；直接对 PDF 标注用 null。

表格标注含 html 和真实 cells 的 row/column/rowSpan/columnSpan/text；公式含原始 latex、normalizedLatex 和 normalizationVersion；图像含 caption。重叠 cell、错误对象类型、页范围及未定义 block 被拒绝。TEDS HTML/cells 语义一致性、转录准确性和完整性需独立人审与后续 scorer，当前资格检查不测这些质量。

沿用现有 evaluation 的双人独立审核：review.status=reviewed；annotations 至少两人且不能是 provenance.producer，记录 reviewer、reviewedAt、contentHash、judgmentHash。contentHash 使用 `scientificReviewContentHash(annotation)`，即公共 canonical hash 去掉 review 后的内容。两份判断 digest 不同须有独立第三人 arbitration（reviewer/reviewedAt/contentHash/resolution）。记录来源和真实人工身份由数据维护者核实；本工具不会创建审核身份。

## 人工问题与证据

[queries.json](queries/queries.json) 是 [scientificQuerySchema](../../lib/scientific-rag-corpus.mjs) 数组，manifest 的 queriesHash 固定文件字节。空数组、未固定 hash 或未达到资格配额都不能使 corpus ready；以本次 checker 输出为准。

每题包括 id/category/query、targetPaperIds/BlockIds/TableIds/FigureIds/EquationIds、expectedEvidenceSpans、expectedAnswer、answerable、unanswerableReason 和 review。配额：paper-qa 50、method-equation 40、table-results 40、cross-paper 30、figure 20、unanswerable 20。相同问题与相同论文集合不能通过更换题号重复计数。

每个 evidence span 固定 id/paperId/sourceHash/blockId/page/start/end/quote/relevance（1–3），quote 必须等于对应 gold block.text 的 UTF-16 slice。跨论文比较至少两篇且各有真实证据；表格/图像题需对应对象目标。无答案题 expectedAnswer=null、spans=[]，保留人工判定理由。不要使用模型生成答案充当 Ground Truth。

review 的规则及内容 digest 与 [结构标注](#人工结构标注) 相同，每个 query 单独绑定其全部题干、目标和预期结果。生产模型只接收公开问题与声明的来源范围；预期答案、gold evidence 和 review 留在 evaluator，不能作为模型输入。接入已有 eval runner 时，分区须沿用 source-connected components，不能把相关题拆成独立 holdout 来源。

### v2 条件与拒答

v2 manifest 中每题还必须包含 `schemaVersion: 2`、`answerability` 和 `requiredConditions`。既有字段对应方案中的 question_id/question/paper_ids/expected_answer/expected_evidence/required_objects/reviewer_decisions；继续复用 id/query/targetPaperIds/expectedAnswer/expectedEvidenceSpans/各类 target IDs/review，不建立重复真相。

`answerability` 取 `answerable`、`insufficient_evidence`、`conditions_not_comparable`，必须与既有 answerable 布尔值一致。`requiredConditions` 显式列出各论文实验条件：id、paperId、field、status、value、evidenceSpanIds。field 包括 dataset、dataset_version、split、metric、baseline、unit、training_budget、inference_budget、hardware、random_seed、repetitions、uncertainty、other。

known 条件需要非空原值及同一论文的已核验 evidence span；unknown/inapplicable 条件使用 value=null、evidenceSpanIds=[]，不得用默认值补齐。没有适用条件时显式使用空数组。改变条件会改变 review contentHash，需要重新审核。

条件不可比题必须列出 requiredConditions，并保留人工拒答理由。v2 无答案题允许保留用于判断条件的原始证据，但每个 span 必须被 requiredConditions 引用，expectedAnswer 仍为 null；这些证据不代表问题可回答，不加入正例召回分母。v1 无答案合同保持 spans=[]。
