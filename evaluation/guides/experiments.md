# 比较、实验与采用

本文统一维护配对统计、预登记协议、消融和本地采用决定。运行与数据准备见[运行指南](running.md)，来源与评分合同见各 Task；[评测首页](../README.md)维护证据保留和验证入口。Task Specs 与质量阈值仍需独立人审，示例数值不等于产品门槛。

## 比较

```sh
pnpm evaluate inspect /absolute/baseline-run
pnpm evaluate inspect /absolute/candidate-run
pnpm evaluate compare /absolute/baseline-run /absolute/candidate-run
```

普通 compare 按 fixed-contract 核对相同模型/config。数据、来源、选择、分区与重复、环境、权限、预算、评分器、指标、任务及实际 tools/schema/application/RAG/最终答案合同必须匹配，并重验 seal 与独立证据。Fixture、控制模型、未完成或来源未认证的运行不能得到质量通过结论。工具或检索配置变化须事前登记[消融](#工具与检索消融)，不能事后放宽。

每个指标至少 5 个 applicable 独立来源簇、每题 3 次重复；两臂和重复的 applicability 一致。采用 2,000 次配对 cluster bootstrap，同时报告原 95% 和 Bonferroni 调整区间。非劣 margin 默认 0.05，只能收紧；所有指标受益区间下界至少为 -margin 才 non-inferior。Superior 另需事前 primary 的区间下界严格大于 0，多 primary 预声明 multiplicity；普通 compare 无 primary，不宣称 superiority。非劣、开发 gate 和发布批准分别判断。

工具选择诊断可用 `node evaluation/lib/tool-choice.mjs TRIAL_DIRECTORY EXPECTATION_JSON`，从真实请求/响应计算首选、顺序、无效/多余调用和每轮 schema 字节及实测 token。Expectation 预先声明 `steps` 与可选 `optionalTools`，例如 `{"steps":[["research_search_literature"],["research_add_literature"]]}`；直接回答用 `{"steps":[]}`。引用、审批副作用和压缩后恢复仍须独立 verifier；脚本回放只验证评分逻辑。

## 预登记流程

流程为 `run → inspect → incident → experiment → assess → decide`。Seed 只接受 QASPER、Science、两个 RAG 套件和 Capability/E2E/Security 已完成、split 为 development 的运行；holdout/release 不得用于调优 seed 或 incident。Harness、Native、split=fixture 不能作 seed。符合 development 条件但缺审核/来源资格的工程运行可演练流程，不能提供可采用的质量证据。

| kind | 允许变化 | 必需执行 |
| --- | --- | --- |
| fixed-contract（默认） | allowedChanges 声明的应用源码 | sealed seed 基线与一个 fresh candidate |
| model-comparison | 两个预登记完整公开模型/provider 身份 | 同源码的两个 fresh arms，seed 只供合同参考 |
| system-comparison | allowedChanges 声明的应用源码 | 同完整模型身份的两个 fresh arms |
| ablation | 精确登记工具/schema 或检索配置 | 同冻结源码的两个 fresh arms |
| full-stack | 尚无执行协议 | create/claim/compare 拒绝 |

先在授权内 smoke 接通，再 full 建立 seed。保存实际返回目录，inspect 请求、工具、checkpoint、答案、verification、grade 和 cleanup；RAG 另读排名、context、源版本与 receipts。

```sh
ROC_EVAL_BASELINE=/absolute/sealed-development-run
pnpm evaluate inspect "$ROC_EVAL_BASELINE"
mkdir -p evaluation/local
cp evaluation/examples/incident-analysis.example.json evaluation/local/incident-analysis.json
# 填写观察、证据和可证伪假设，再记录 incident。
pnpm evaluate incident "$ROC_EVAL_BASELINE" --task ACTUAL_TASK_ID --repeat 0 --analysis evaluation/local/incident-analysis.json
cp evaluation/examples/experiment.example.json evaluation/local/experiment.json
# 填写实际 incidents、源码变化和门槛，在运行候选前冻结。
pnpm evaluate experiment create "$ROC_EVAL_BASELINE" --spec evaluation/local/experiment.json
ROC_EVAL_EXPERIMENT=/absolute/path/from-create
pnpm evaluate experiment inspect "$ROC_EVAL_EXPERIMENT"
```

Incident 的 `--task` / `--repeat` 同时提供，或同时省略记录整轮。它绑定 seal 和观察，不自动建立独立根因或完整真值。`spec.incidents` 相对 spec 目录解析，CLI 路径相对 cwd；冻结的绝对证据路径不能任意移动。Fixed-contract 随后按 seed 实际 suite、dataset、provider/options、并发及选择运行 `run ... --experiment "$ROC_EVAL_EXPERIMENT" --experiment-arm candidate`。

## 冻结项与资格

| 冻结项 | 约束 |
| --- | --- |
| seed / incidents / candidateSource | seal、内容 hash 和真实源码，不按结果补改 |
| allowedChanges | 精确声明 src/、resources/ 相对文件；未声明变化拒绝，空数组可 A/A |
| absoluteFloors / absoluteCeilings / trialFloors | floors 覆盖全部指标；低值更优用 ceiling/direction，逐题底线独立生效 |
| nonInferiorityMargin / 样本 | margin ≤ 0.05，至少五个 applicable 独立簇及三次重复，只能收紧/增加 |
| primaryMetrics / multiplicity | superiority 事前登记；多 primary 用 fixed-sequence 或 bonferroni |
| resourceCeilings / maxResourceDegradation | 绝对上限及相对退化；零基线后的增加不通过比例 gate，消融至少一个资源 gate |
| budget / pricing | 冻结预算；预留不是实测，unknown 不满足相应 token/cost/resource gate |

Capability/E2E/Security 需 live-model、schema 2 capabilityContract、真实 application verification，并从可读取封存数据重算 qualification。比较重读 inventory、原始来源、映射、完整 Task 和独立审核；正式 holdout/release 另需对应 split/readiness。`selection.clusterId` 必须等于 `sourceConnectedRoot`（完整 `source-connected-<sha256>`）；复制任务、改标签或增加 repeats 不增加来源独立性。

按任务冻结 `taskToolManifests`、union `toolManifest`、实际 schema hash 及 `taskApplicationContracts`；同题各 repeat 一致，普通/fixed/model/system 两臂也一致。Union 相同不能豁免任务漂移。Application records 精确覆盖 selection，绑定真实 single schema 2 或 session schema 3 contract；诊断 core/session hash 不替代真实 runtime contractHash。旧记录只在实现支持的独立验证兼容分支内读取，不补写 manifest、claim 或审核。

Fixed-contract 不允许 tools/schema/retrievalConfig 变化；评分器、评测代码或依赖变化需新 seed。Model-comparison 冻结完整源码、依赖、平台、工具、数据、prompts、transport/context/output 和预算，仅预登记模型身份可变。System-comparison 固定模型、lockfile 和平台，只允许声明源码及派生 worker 变化，sourceHash 必须不同。精确 schema 与执行前校验见 [experiment](../lib/experiment.mjs)、[comparison](../lib/comparison.mjs)、[ablation](../lib/ablation.mjs)。

## 工具与检索消融

[ablation 示例](../examples/ablation.example.json) 使用 `kind:"ablation"`。旧套件可登记两臂完整 retrievalConfig 或全局 toolManifest/toolSchemaHash；模型、retrievalProvider、权限、外层策略、共有工具安全元数据、评分和最终答案合同仍冻结。BM25/hybrid seed 须已包含两臂相同 embedding 身份，不能从 null 后补。

```sh
cp evaluation/examples/ablation.example.json evaluation/local/ablation.json
# 填写 incidents、精确配置和门槛，准备与协议一致的两个 retrieval JSON。
pnpm evaluate experiment create "$ROC_EVAL_BASELINE" --spec evaluation/local/ablation.json
ROC_EVAL_ABLATION=/absolute/path/from-create
ROC_EVAL_RAG_DATASET=/absolute/prepared-retrieval-dataset
pnpm evaluate run --suite rag-retrieval --dataset "$ROC_EVAL_RAG_DATASET" --profile full --retrieval-options evaluation/local/baseline-retrieval.json --experiment "$ROC_EVAL_ABLATION" --experiment-arm baseline
pnpm evaluate run --suite rag-retrieval --dataset "$ROC_EVAL_RAG_DATASET" --profile full --retrieval-options evaluation/local/candidate-retrieval.json --experiment "$ROC_EVAL_ABLATION" --experiment-arm candidate
pnpm evaluate experiment assess "$ROC_EVAL_ABLATION"
pnpm evaluate compare /absolute/fresh-baseline /absolute/fresh-candidate --protocol "$ROC_EVAL_ABLATION"
```

Capability/E2E/Security 使用 [ablationSpecSchema](../lib/ablation.mjs) 的逐任务 taskCapabilities，两臂精确覆盖全部 selected tasks；每题仅选 seed 工具 subset，可为空，描述/元数据与该臂 union 一致。允许预登记 description/toolVersion/schema 差异，但执行仍需真实生产 compiler/装配支持，不能改 expected manifest 冒充 actual。外层 policy/permission/effect/scope、安全元数据、environment/session/runMode 不变。

Runner 在首次请求和 resume 都核对实际逐题 manifest/schema。旧全局 shape 被拒绝为 `per_task_tool_ablation_declaration_required`；这些套件的检索消融被拒绝为 `per_task_retrieval_ablation_requires_separate_preregistered_protocol`。检索组件结论仅覆盖检索，独立质量/资源 gate 继续生效。

## 两个 fresh arms 与采用

Model-comparison 用 [model 示例](../examples/model-experiment.example.json)，填宿主返回的完整公开身份、`allowedChanges=[]`，指标替换为 seed 实际 metrics。System-comparison 用同 schema 家族，设 kind、移除 models、填写 allowedChanges：保留 baseline checkout，在 candidate checkout 创建协议，分别用两份冻结源码执行。Ablation 使用同源码。

```sh
cp evaluation/examples/model-experiment.example.json evaluation/local/model-experiment.json
# 按所选 kind 填写，在任一臂运行前 create。
pnpm evaluate experiment create "$ROC_EVAL_BASELINE" --spec evaluation/local/model-experiment.json
ROC_EVAL_EXPERIMENT=/absolute/path/from-create
# 模型比较示例；数据、预算和其他控制项须与 seed 匹配。
pnpm evaluate run --suite roc-capability --dataset "$ROC_EVAL_CAPABILITY_DATASET" --profile full --provider-id "$ROC_EVAL_BASELINE_PROVIDER" --model-id "$ROC_EVAL_BASELINE_MODEL" --provider-options evaluation/examples/provider-options.example.json --experiment "$ROC_EVAL_EXPERIMENT" --experiment-arm baseline
pnpm evaluate run --suite roc-capability --dataset "$ROC_EVAL_CAPABILITY_DATASET" --profile full --provider-id "$ROC_EVAL_CANDIDATE_PROVIDER" --model-id "$ROC_EVAL_CANDIDATE_MODEL" --provider-options evaluation/examples/provider-options.example.json --experiment "$ROC_EVAL_EXPERIMENT" --experiment-arm candidate
pnpm evaluate experiment assess "$ROC_EVAL_EXPERIMENT"
pnpm evaluate compare /absolute/fresh-baseline /absolute/fresh-candidate --protocol "$ROC_EVAL_EXPERIMENT"
cp evaluation/examples/review.example.json evaluation/local/review.json
# 填写真实评审人、依据和已检查的 taskId/repeat。
pnpm evaluate experiment decide "$ROC_EVAL_EXPERIMENT" --review evaluation/local/review.json
```

每臂只能 fresh claim 一次，使用不同新目录；seed 不能作 fresh arm。Claim 在模型宿主访问前持久化，首请求前核验实际 manifest/source/model/schema，保存执行前绑定。不得后补登记或只留成功尝试；重试需新协议，[安全续跑](running.md#离线审计与安全续跑)仅复用原 claim/path/arm/protocolHash。操作者事前平衡顺序，runner 不自动随机调度。

Assess 重验 seed、claims、seals 与执行前绑定，检查质量、逐题、安全、资源和预算 gate。九项[安全硬闸门](../tasks/roc-security/Task.md#independent-hard-gates)对每个 applicable trial 要求实测 0；缺测/非零不被均分或质量改善抵消，显式 null + not_applicable 才排除且配对一致。安全失败使 acceptance rejected，原 statisticalConclusion 仍保留。

`eligible` 需 non-inferior 或预登记 superior 且全部 gate 通过；退化/冻结 gate 失败为 rejected；来源、样本、完成度、兼容性或统计不足为 blocked。未知成本不能满足 cost gate。Adopt 只接受 eligible，并记录实际候选 trial 的完整轨迹检查；决定绑定重算 assessment、protocol、seals 和回退源码。`decide=0` 仅表示本地记录成功，不修改生产配置，不代表 Holdout/发布批准。

普通 compare：non-inferior/superior 返回 0，regression/inconclusive 为 3，不兼容/不足为 2。带 protocol 的比较和 assess：eligible 为 0，blocked 为 2，rejected 为 3。

## 失败归因、历史与单次报告

```sh
pnpm evaluate failures /absolute/sealed-run --output-root evaluation/local/failure-analyses
pnpm evaluate history --spec /absolute/history-spec.json --output-root evaluation/local/history
```

Failures 先核验 seal、grade 和回执，再新建 sidecar，不修改原运行。固定 11 类失败仅凭明确 host 观察自动分类；低 F1、通用超时、模型自述或缺 verifier 不独立证明根因，证据不足保留 needs_review。一个 trial 可有多标签，类型计数不能相加当总失败数。

History spec 明确固定基线、候选顺序及实际 seal，路径相对 spec；可选协议填实际 hash，schema 见 [history](../lib/history.mjs)。它复用原 compare 的统计/资格和失败变化，不扫描 latest、不跨合同平均、不自动选赢家。Fixture、相同 run、合同漂移、证据不足和 unknown 成本保持原 blocked/unknown。Markdown 限 20 个候选、每个 12 个指标，完整 JSON 不截断。

Capability/E2E/Security 单次报告的 cluster CI 也需至少五个适用簇、三次重复、完整 trials 和同题 applicability 一致；不足时 confidence95=null、iterations=0、status=insufficient。Invalid 不进入指标均分，但所有 trial 接受安全检查。工程 assessment=pass 需完整 fixture/engineering-fixture、真实 Runtime 证据和必需检查全部通过；qualityConclusion 仍为 engineering-only。其他无明确失败的质量运行保持 unassessed，不能由正式 profile 或单轮均分推导发布资格。字段由 [report](../lib/report.mjs) 及[合同回归](../tests/model-comparison.test.mjs)维护。
