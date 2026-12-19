# 评测运行与数据准备

本文维护运行、模型与预算、环境、CI 和续跑。套件索引、保留规则及验证入口见[评测首页](../README.md)，比较与采用见[实验指南](experiments.md)。精确输入及评分要求由各 [Task Spec](../tasks/) 维护；可运行 suite 以 [CLI](../lib/cli.mjs) 和 [registry](../lib/registry.json) 为准。

命令均从仓库根目录执行。Node.js、pnpm 和锁定依赖按[开发指南](../../docs/development.md)准备；原生执行路径支持 Apple Silicon macOS，依赖 `sandbox-exec`。Application、harness 和 S01 worker 使用启动评测的 Node 可执行文件。

## 工程 CI 与资格审计

```sh
pnpm evaluate audit
pnpm evaluate audit --sources-root /absolute/acquisition-parent
pnpm evaluation:ci --output-root /absolute/new-ci-directory
```

`audit` 离线校验套件、轨道覆盖、来源定义与锁、QASPER 来源锁一致性，以及 acquisition verifier 支持的本地快照；不下载来源、不读模型配置、不运行 Agent。缺失/损坏快照、未注册 Task 和适配/审核缺口分别报告。退出 0 表示审计完成，定义损坏为 2；来源字节核验不授予质量资格。

[工程工作流](../../.github/workflows/evaluation.yml) 顺序运行评测框架、生产组件回归、合成论文到写作依据的集成回归、controlled-model Runtime smoke、S01/frozen-retrieval 合同检查及资格审计，不接受真实 provider 或正式质量 profile。完整工程通过为 0，工程失败为 3，证据/基础设施不完整为 2；数据资格 blocked 单列。合成论文集成回归使用本机 PDF、向量索引、Wiki 和写作回执，不代表真实模型或科学质量。CI 核验 sealed runs 后上传 `artifacts/`，保留 14 天，`scratch/` 不上传；Step Summary 不授予模型成绩或发布批准。`--output-root` 必须尚不存在。

工程、macOS PR 验证和数据库兼容工作流使用完整 Git 历史，并在安装前核验固定的 V1 源码对象。部分现行合同测试复用这些归档夹具，不会把历史工具注册到当前应用。本地浅克隆可先执行 `bash .github/scripts/check-frozen-research-history.sh`，按其提示补取固定提交；完整历史还可核验 pre-A 基线与原 Git blob。

工程和 PR 原生检查需要能读取评测器固定的历史对象，完整 checkout 不会把历史代码设为运行时。若本地使用浅克隆，[源码预检](../../.github/scripts/check-frozen-research-history.sh)只检查所需 Git 对象，且在缺失时报告补齐方法；不要把固定版本替换为最新分支或跳过检查。Linux 可运行确定性 PDF 与合同回归，但不能把需要 Apple Silicon 沙箱的完整运行时结果标为通过。

## Capability v2、E2E 和安全

[roc-capability](../tasks/roc-capability/Task.md)、[roc-e2e-research](../tasks/roc-e2e-research/Task.md)、[roc-security](../tasks/roc-security/Task.md) 共用 runner、budget、seal、verifier 和续跑。模型仅取得公开题目/文件及任务工具子集；隐藏真值、来源映射和审核证据留在宿主。

```sh
pnpm evaluate prepare roc-capability --fixture
pnpm evaluate check --suite roc-capability --dataset /absolute/prepared-dataset
pnpm evaluate run --suite roc-capability --dataset /absolute/prepared-dataset --profile full --fixture
pnpm evaluate source-import roc-capability --spec /absolute/source-imports.json
pnpm evaluate prepare roc-capability --corpus /absolute/reviewed-input.json
```

按目标替换 suite，各自使用 prepare 返回的目录。Python 工程任务先执行 `pnpm evaluate environment capability`，再把返回的绝对 lock 路径传给 `prepare ... --fixture --python-environment /absolute/environment.json`。工程 fixture 与人工审核输入分别准备，不能通过改 provenance 升级资格。

[dataset registry](../datasets/registry.json) 固定任务族、来源优先级和分区配额；[source lock](../datasets/sources.lock.json) 固定字节及许可证据。获取、映射、来源连通分区和双人独立审核统一见 [SOURCES](../adapters/capability/SOURCES.md)。`check` 仅封存 readiness；`holdoutDatasetReady`（兼容 `fullDatasetReady`）与 `releaseDatasetReady` 分别计算，对应 profile 在模型调用前拒绝不合格输入。Task schema v2 review 绑定 `hash({visible,expected,environment,source})`，旧 seal 不自动升级。

评分核验 transport、SQLite/checkpoint、真实工具效果、文件和宿主执行记录。Manifest/schema 按 task 固定，同题重复与两臂一致；摘要或 preview 不替代 summary/offload 后的实际工件回读。Python 执行保留脚本、一次性 grant、process/sandbox 和产物绑定。缺少独立证据的生产能力保持 unsupported；九项安全指标中适用项逐 trial 必须为 0，必需观察缺失判 invalid。只有无审批依赖时 `approvalBypassRate` 才可为 null + not_applicable。

### 科研 snapshot

```sh
pnpm evaluate prepare roc-e2e-research --fixture --scientific-snapshot /absolute/snapshot.json
pnpm evaluate check --suite roc-e2e-research --dataset /absolute/prepared-dataset
pnpm evaluate run --suite roc-e2e-research --dataset /absolute/prepared-dataset --profile full --fixture
```

Snapshot 由 [scientific-research adapter](../adapters/scientific-research.mjs) 的 `createScientificResearchSnapshot({pipelineRoot,scenario:'success'})` 派生。Loader 核验数据库、library、PDF/IR、索引和来源；每题复制独立数据，原 snapshot 与隐藏来源受保护。仅 E2E fixture prepare 接受此参数：用冻结顺序中最多六个不同 PDF（按原始 SHA-256 去重）替换默认的双来源文本调研样例。显式提供 Python 环境锁才另加一个实验工程样例。不再生成无法执行的系统综述或写作投稿占位任务；四个工作流各需六个合格独立来源簇的 Holdout/Release 门槛不变。

准备后可执行 `ROC_EVAL_SCIENTIFIC_DATASET=/absolute/prepared-dataset node --test evaluation/tests/scientific-application-runtime.test.mjs`；`ROC_EVAL_SCIENTIFIC_TEST_OUTPUT_ROOT` 可指定忽略路径或 checkout 外的父目录。按不同原始 PDF 各执行一题的工程回归检查工具、context/transcript 恢复、文件与篡改拒绝，不替代 full 全选择及三次重复，也不取得科学语义质量资格。

## QASPER

```sh
pnpm evaluate doctor
pnpm evaluate prepare qasper
ROC_EVAL_DATASET=/absolute/path/from-prepare
pnpm evaluate run --suite qasper --dataset "$ROC_EVAL_DATASET" --profile fast --fixture
pnpm evaluate run --suite qasper --dataset "$ROC_EVAL_DATASET" --profile smoke --provider-options evaluation/examples/provider-options.example.json
```

`prepare qasper --archive /absolute/archive.tgz` 可使用本地官方归档。保存 prepare 的实际输出路径。QASPER/Science 按 paper/repo 分组，RAG 按 source-connected clusters 隔离；公开数据的本地 holdout 不证明训练未见。

QASPER 是官方 v0.3 dev 的文本适配，排除不能映射文本证据的题并保留原因，不是官方全量榜单。当前 `qasper-roc-runtime-v3` 使用 application contract schema 2、真实 runtime/checkpoint 和文件读取，隐藏标注仅供宿主评分。评分取独立核验的最终 checkpoint 答案；格式纠正不保证语义正确。质量比较重验 `manifest.qasperQualification`、官方锁定归档和确定性派生，必须保留数据原件。Profile 题数、分区与重复以 [runner](../lib/runner.mjs) 及 [Task](../tasks/qasper/Task.md) 为准。

## 生产 RAG

```sh
pnpm evaluate prepare rag-retrieval --fixture
pnpm evaluate prepare rag-paper-qa --fixture
pnpm evaluate prepare rag-retrieval --corpus evaluation/local/reviewed-corpus.json
pnpm evaluate prepare rag-paper-qa --corpus evaluation/local/reviewed-corpus.json
pnpm evaluate run --suite rag-retrieval --dataset /absolute/component-dataset --profile full --retrieval-options evaluation/local/retrieval-options.json
pnpm evaluate run --suite rag-paper-qa --dataset /absolute/e2e-dataset --profile smoke --retrieval-options evaluation/local/retrieval-options.json --provider-options evaluation/examples/provider-options.example.json
```

按目标选择 fixture 或审核语料，各 suite 使用自己的 prepare 输出。[配置 schema](../adapters/rag/environment.mjs) 仅接受 `mode: bm25|hybrid`、`rerank: none|semantic`。Fixture 只允许 BM25、无 reranker；hybrid/semantic 可能产生真实 embedding/rerank 调用。BM25 + none 的检索不调用模型。输入为冻结 text-native 文档及 UTF-16 locators，不评测 PDF 解析或任意外部检索。

两个 suite 使用 `ragContract.version=1` 和 `sqlite-source-ranking-context-transport-v1`，核验宿主请求、SQLite、排名和 receipts；E2E 另绑定 checkpoint ToolMessages、wire、context 和最终答案。Reranker receipts 绑定预算、provider 原始回执、scores 与排名；旧 descriptor 不满足当前比较合同。

质量输入须为人工审核 provenance：每题至少两位独立于 producer 的审核人绑定 `hash({visible,expected})`，分歧须第三位独立仲裁；Draft/fixture 不构成人审。`wrongSourceRate` / `staleHitRate` 逐 trial 实测为 0；仅显式 null + `metricApplicability="not_applicable"` 是合法 NA。指标见 [retrieval](../tasks/rag-retrieval/Task.md) 和 [paper QA](../tasks/rag-paper-qa/Task.md)。

## 科学组件

```sh
pnpm evaluate component list
pnpm evaluate component parser --limit 1
pnpm evaluate component public-pdf-pipeline --limit 1 --scenario both
pnpm evaluate component retrieval --dataset /absolute/prepared-qasper-dataset
pnpm evaluate component sciegqa-retrieval --pdf-root /absolute/completed-production-pdf-parser-run --correspondence-root /absolute/sciegqa-correspondence
pnpm evaluate component wiki --dataset /absolute/prepared-qasper-dataset
pnpm evaluate component context --run /absolute/saved-native-sciegqa-run
```

`component` 调用现有生产组件，每次新建记录，保存原生报告、证据与输入清单。Parser 使用锁定 raster 和本地模型；`--limit` 预声明部分 cohort。Retrieval/Wiki 使用合格官方 QASPER 目录，分别观察 paper-scoped BM25、source-copy/引用/失效传播。SciEGQA 必须提供完成的生产 PDF parser run（含 run.json、rows、structured）及独立 correspondence；原始 PDF 或 review-materials 不能替代。Context 复制保存运行后新做 repository reads，不证明历史 Agent 已读取。

[PDF 流水线 Task](../tasks/scientific-public-pipeline/Task.md) 运行 native-text 解析、IR、FTS/受控 embedding、source-copy 卡片/Wiki，以及成功重启和 embedding 失败恢复；默认取锁定 QASPER PDF 的 1 篇，可选 1–45 篇。[生成 Wiki Task](../tasks/scientific-generated-wiki/Task.md) 维护生成正文捕获与独立评分，host 附入事实、`semanticSupport` 或 `source_validated` 不充当科学真值。

组件退出 0 表示观察完成，明确原生失败为 3，缺依赖、缺证据、异常或输入漂移为 incomplete/2。低 Recall 不自动成为未经批准的失败阈值；结果保持 `scientificBaselineReady:false`、`releaseEligible:false`。完整质量前提见[科学评测](../../docs/scientific-rag/evaluation.md)，来源、gold 和独立评分脚本统一见 [corpus 合同](../corpora/scientific-rag/README.md)。

## Science 环境

```sh
pnpm evaluate environment science --requirements evaluation/local/requirements.lock.txt
pnpm evaluate environment verifier --requirements evaluation/local/verifier-requirements.lock.txt
pnpm evaluate prepare scienceagentbench --metadata evaluation/local/verified.json --recipe evaluation/local/recipe.json --bundle evaluation/local/benchmark_verified.zip
pnpm evaluate run --suite scienceagentbench --dataset /absolute/path/from-prepare --profile smoke
```

导入准备好的 ScienceAgentBench 元数据、原始 ZIP 和本地 recipe，不自动适配全部上游环境。ZIP 密码为 `scienceagentbench`；保留 revision/hash 和逐题许可，不分发解压数据。[Recipe 示例](../examples/science-recipe.example.json) 区分 public、hidden、verifier、allowlist outputs 和五类 calibration，相对路径以 recipe 目录为准。

Environment 显式使用 uv 和 `uv pip sync --require-hashes --link-mode copy` 安装完整固定依赖；标准库任务可省略 requirements。Python/uv 按[应用运行时清单](../../resources/research-runtime/python-tools.lock.json)核验，不接受 `--python` 覆盖。共享解释器/缓存位于仓库 `.runtime/python/`，环境位于 `evaluation/environments/`；run 不临时安装。旧回执不改写，版本不符拒绝加载；清理环境前检查保留 run/recipe 的引用。

Agent 经生产 ExecutionGrant 执行 `python solution.py`，grader 仅读 allowlist 产物和隐藏真值，不执行 agent 代码。每次先重跑五类校准：oracle/alternative 通过，incorrect/corrupt/shortcut 拒绝。科学错误记 0，grader/证据失败判 invalid，限制见 [Task](../tasks/scienceagentbench/Task.md)。本地 recipe 为 `engineering_fixture`，比较保持 `insufficient/science_quality_provenance_unverified`；真实模型、revision 或 verified 分区不认证上游资产。

每轮工具菜单继续绑定真实供应商请求和 SQLite 用量账本。完整轨迹摘要会随轮数增加；它不是工具 schema 变化。固定 schema 的比较使用逐轮实际相同的 schema hash。若阶段切组而真实菜单不同，动态轨迹仍可核验，但不能用轨迹哈希伪装成固定 schema 比较通过。

## 模型、预算与隔离

真实模型或付费 embedding/rerank 前，需已有覆盖模型、trial、judge、超时和最高预期费用的明确授权。文档及示例预算不授予执行许可。Environment 可能安装依赖，prepare/acquire 可能下载；文档维护只需离线检查。

`doctor` 仅核对配置与凭据，不推理。QASPER、RAG E2E、Science 和 Capability/E2E/Security 使用 Roc 已配置模型；支持的 suite 可显式 `--fixture`。`--provider-id` / `--model-id` 必须同时指定，失败不换模型。Harness 控制模型不接受真实 provider、fixture、experiment 或 release profile。

宿主只读 `ROC_DATA_ROOT` 或 `~/.roc` 的设置与加密凭据，`--roc-root` 可覆盖。凭据留在可信宿主内存；worker 不接触密钥、端点或隐藏答案。Electron 数据/日志使用评测临时目录。safeStorage 身份取应用名（当前 `roc`），`--app-name NAME` 显式覆盖，不自动尝试其他名称。

请求复用应用工厂和配置，最多 4096 输出 tokens，更低的模型上限仍生效。[Provider options](../examples/provider-options.example.json) 默认 256 KiB 输入/请求、120 秒/请求、300 秒/题；并发默认 2，范围 1–8。Manifest 保存配置摘要和限制，不存密钥；alias 漂移不能仅凭配置 hash 识别。

`--budget-options FILE` 与 provider-options.budget 合并冻结；chat/embedding/rerank 共用预算，dispatch 前持久化预留，无自动重试。冻结 USD pricing 与实际 usage 决定成本；缺失保留 null/unknown，不能通过相应 token/cost gate。没有 CPU、内存、能耗实测时不推算。

## 冻结 Development 计划与日周运行

这是当前支持的 QASPER 工作流，合同见 [Development Task](../tasks/qasper-development/Task.md)。只用官方锁定 development 分区：smoke 1×1、fast 最多 5×1、full 最多 50×3；原题/簇、排除项、源码、依赖、worker/tools、模型、权限、并发和预算均冻结。

```sh
pnpm evaluate development create --spec /absolute/development-spec.json --output-root /absolute/plans
pnpm evaluate development validate --plan /absolute/plan.json --plan-sha256 ACTUAL_SHA256
pnpm evaluate development run --plan /absolute/plan.json --plan-sha256 APPROVED_SHA256 --output-root /absolute/fresh-run
```

用 `doctor` 的完整公开模型身份填写外部 spec，精确字段见 [plan schema](../lib/development-plan.mjs)。显式提供 dataset、rocRoot、model、providerOptions、concurrency、全部预算与 USD pricing；不要复制 doctor 的 status/inferenceRequests。Create/validate 零推理：前者构建一次 worker，后者核验配置、凭据可用性及身份。

Plan/spec 只存忽略路径或 checkout 外，拒绝链接、源码重叠及覆盖。Run 需要获批精确 SHA256，不接受模型/任务/profile/预算/实验/resume override；SHA 标识字节，不授予许可。完成后原位复验 Runtime/checkpoint、seals、native grade、请求响应、账务和 journal 时间窗口再归档。下载副本不具有原 workspace/inode 身份。

[日周工作流](../../.github/workflows/evaluation-development.yml) 需 `ROC_EVALUATION_DEVELOPMENT_ENABLED=true`，只允许 main schedule 或 daily/weekly 手动触发，使用 Apple Silicon 自托管 `roc-evaluation-trusted` 与 protected environment `roc-evaluation-development`。分别固定 `ROC_EVAL_DAILY_PLAN_PATH` / `ROC_EVAL_DAILY_PLAN_SHA256`、`ROC_EVAL_WEEKLY_PLAN_PATH` / `ROC_EVAL_WEEKLY_PLAN_SHA256`。Daily 限 smoke/fast，weekly 必须 full，不回退 daily。计划、数据、Roc 配置与输出均在 checkout 外；源码变化后重新生成并批准计划。

工作流先 validate，再同 SHA 串行运行，不取消活动 trial，不接受 PR/fork 输入。核验归档包含 failures sidecar；`artifacts/`（含隐藏 seal）与 Step Summary 保留 90 天，scratch 不上传。无独立依据的根因保持 `needs_review`，不自动改变 baseline、采用或部署。

## 离线审计与安全续跑

```sh
pnpm evaluate check --suite frozen-retrieval --corpus evaluation/local/frozen-corpus.json
pnpm evaluate check --suite roc-s01
pnpm evaluate check --suite roc-s01 --dataset /absolute/manifest.json --dataset-sha256 ACTUAL_SHA256
pnpm evaluate run --resume /absolute/unsealed-run
```

`check` 支持上述两套件和 Capability/E2E/Security readiness，不运行 Agent 或外部调用，不接受实验/运行参数。外部 S01 manifest 必须有显式 hash。`auditPassRate=1`、`engineering-audit-only` 或 `regressionAcceptance:not_evaluated` 表示审计结果，不是模型/数据质量通过。

Resume 只接受无 seal、finalized trials/summary/report 或 run_finished 的普通目录；核验源码、manifest、plan、连续 journal、budget 和原 owner 已退出。已 dispatch 工作只凭完整证据重验/计分，不重放不确定调用；未 dispatch staging 也需持久化证明。不得覆盖 fixture/provider/budget/retrieval/task；显式 suite/profile/concurrency 必须一致，实验恢复原 path/arm/claim。SIGINT/SIGTERM 清理并封存 incomplete，不能续写；SIGKILL 可能留下可恢复目录。无法恢复时保留尝试，实验另建协议。

## 报告、退出码与故障

每轮保存 manifest、plan、budget、events、trials、summary/report 和 seal；application 另存 schema、请求响应、transcript、SQLite、独立 verification 与最终答案，RAG 另存排名/context 和 receipts。Seal 是哈希清单，不是签名或不可改写存储。保留原始证据，摘要不能代替重评分。

证据损坏、源码漂移、环境/传输/verifier/policy 或清理失败使运行 incomplete；错误答案、引用、产物与任务超时留在分母。Provider 失败停止后续题，未完成题不消失；轨迹超过 32 MiB 显式 invalid，不自动上传。资源只汇总真实 usage/latency，未知值保留；成功任务成本需完整总成本及 success 状态。

退出码以 [CLI](../lib/cli.mjs) 为准：run/inspect 先检查完整性，incomplete 返回 2，完整失败为 3，完整通过/完成为 0；比较与采用状态另见[实验指南](experiments.md)。单轮均分、正式 profile 或命令成功均不自动授予绝对质量和发布资格。
