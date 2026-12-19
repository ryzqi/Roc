# Roc 评测

**Draft / agent-reviewed**：Task Specs 与质量阈值需独立人审。统一入口为 `pnpm evaluate`，沿用项目原生 runner。可运行套件以 [CLI](lib/cli.mjs) 和 [suite registry](lib/registry.json) 为准；Task 文档存在不代表已经注册、执行或具备质量资格。

评测使用隔离目录和数据库，不启动 Roc 界面。工程回归由 PR、main 更新或手动 CI 触发；真实模型 Development 运行使用已批准的冻结计划，可手动执行或在受保护环境中启用日周工作流。

## 文档导航

| 需要做什么 | 维护入口 |
| --- | --- |
| 准备数据、运行套件、配置模型与预算、CI、续跑、排查报告 | [运行指南](guides/running.md) |
| 配对比较、incident、预登记、消融、采用、失败归因和历史 | [实验指南](guides/experiments.md) |
| 查看精确任务输入、评分及验收要求 | 下方套件索引及各 Task Spec |
| 准备来源、语料与人工审核 | [Capability 来源](adapters/capability/SOURCES.md)、[科学 corpus](corpora/scientific-rag/README.md)、[OCR corpus](corpora/ovis-ocr/README.md)、[搜索 corpus](corpora/search/README.md) |
| 理解科研组件与完整科学质量的边界 | [Scientific RAG 索引](../docs/scientific-rag/README.md)、[科学评测资格](../docs/scientific-rag/evaluation.md) |
| 查看生产工具注册、暴露菜单与离线策略基准 | [工具 inventory](lib/tool-exposure/README.md)、[tool-exposure benchmark](tasks/tool-exposure/README.md) |
| 查看 Ovis 生产解析与验证入口 | [来源合同](../docs/research-ovis-source-contract.md)、[安装生命周期](../docs/research-ovis-lifecycle.md) |
| 保留证据、清理产物和验证改动 | [保留与验证](#保留与验证)、[验证方法](#验证方法) |

## 入口与覆盖

从仓库根目录执行，环境按[开发指南](../docs/development.md)准备：

```sh
pnpm evaluate list
pnpm evaluate audit
pnpm evaluate run                         # 默认 roc-harness / fast，本地控制模型
pnpm evaluate inspect /absolute/run-directory
```

| 轨道 | 套件与 Task Spec | 范围 |
| --- | --- | --- |
| runtime | [roc-harness](tasks/roc-harness/Task.md)（默认） | 真实生命周期与工具效果；本地控制模型，无推理请求 |
| runtime | [roc-native](tasks/roc-native/Task.md) | 确定性服务合同回归，含合成 pilot |
| capability | [roc-capability](tasks/roc-capability/Task.md) | v2 十一任务族、200 题 Holdout 目标；生产工具与独立状态/文件/来源评分 |
| capability | [frozen-retrieval](adapters/frozen-retrieval/) | 冻结向量及排名离线审计 |
| capability | [rag-retrieval](tasks/rag-retrieval/Task.md) | 生产索引、BM25、embedding、RRF、reranking；host component |
| capability | [rag-paper-qa](tasks/rag-paper-qa/Task.md) | 真实 Agent 与 research tools；检索、context、答案证据 |
| capability | [qasper](tasks/qasper/Task.md) | 官方 v0.3 dev 的文本适配与答案/证据 F1；非官方全量榜单 |
| capability | [roc-s01](adapters/s01/Task.md) | 原 Task 合同与数据准备度审计；旧 fixture 不升级为 v2 质量证据 |
| e2e | [roc-e2e-research](tasks/roc-e2e-research/Task.md) | 文献调研、系统综述、实验复现、写作投稿，各六个独立来源簇目标 |
| e2e | [scienceagentbench](tasks/scienceagentbench/Task.md) | 本机 Python、执行授权、独立 grader 与校准；来源/环境未认证，仅作工程诊断 |
| security | [roc-security](tasks/roc-security/Task.md) | 注入、权限与效果；九个逐 trial 安全硬闸门 |

Harness 的 smoke 为关键恢复子集各一次，fast 为全部案例各一次，full 为全部案例各三次，选择以 [case catalog](lib/harness-cases.mjs) 为准。`--task` 仅缩小诊断范围，通过须满足各案例全部条件。

科学组件由 `pnpm evaluate component list` 索引；完整 scientific-* Task 的输入、参考和可用脚本见[科学评测](../docs/scientific-rag/evaluation.md)。工程 fixture、公开来源及组件观测均不替代人工 gold 或完整科学基线。工具暴露 benchmark 使用独立的[离线 CLI](tasks/tool-exposure/README.md)，未注册为上述 suite。

## 怎样读评测结果

| 证据 | 当前用途 | 不能据此宣称 |
| --- | --- | --- |
| 工程 CI | 评测框架、生产组件、运行恢复与人工审批，及 PDF → 向量索引 → Wiki → 原文支撑的写作贯通 | 线上模型质量达标、已发布、覆盖所有科研课题 |
| S01、冻结向量与历史对照 | 校验原合同、来源与可复现性；锁定向量基线用来发现排名回归 | 历史菜单或 fixture 仍是当前产品行为 |
| 合格语料上的真实模型评测 | 在明确批准的模型、预算、分区和协议下衡量任务质量 | 低覆盖诊断、旧成绩或无原始证据的运行可替代正式质量评测 |

遇到失效的工具名或入参，要把现行场景改成生产合同；能力本身已删除的场景不再执行。仍能检测撤权、来源漂移、原文回读、故障恢复和重复效果的断言继续保留。历史源和封存结果只用于可复现的旧对照，不拿来填充当前样本数。工作区验收是独立证据，不用模型自述或指标摘要替代。

## 实验比较与采用

完整操作与统计合同集中在[实验指南](guides/experiments.md)：[普通比较](guides/experiments.md#比较)、[预登记流程](guides/experiments.md#预登记流程)、[工具与检索消融](guides/experiments.md#工具与检索消融)、[fresh arms 与采用](guides/experiments.md#两个-fresh-arms-与采用)。

比较须使用当前合同匹配且原始证据可读取的运行；相对非劣、开发采用和发布批准分别判断。真实模型、付费调用及冻结计划的执行授权见[模型、预算与隔离](guides/running.md#模型预算与隔离)。

## 目录与产物

| 路径 | 内容与管理方式 |
| --- | --- |
| `lib/`、`adapters/`、`runtime/`、`graders/`、`analysis/`、`tests/` | 评测实现、运行环境、评分、诊断与合同回归 |
| [examples/](examples/) | 实验、审核、模型参数与 ScienceAgentBench 配置示例 |
| `tasks/`、`guides/`、`corpora/` | 任务、操作与来源合同；各脚本的 `.py.lock` 保留 |
| `datasets/registry.json`、`datasets/sources.lock.json` | 跟踪入库的来源与数据定义 |
| `reports/tool-inventory.json` | 当前工具注册基线，由生成器 `--check` 和单测读取，保留原字节 |
| `local/sources/`、`local/corpora/`、`local/review-materials/` | 被忽略的来源快照、语料与审核输入，按下方保留规则管理 |
| `datasets/` 其余内容、`environments/`、`runs/`、`results/`、`comparisons/`、`.runtime/` | 本地准备或运行产物，由所属命令按需创建；被忽略不等于可丢弃 |

`reports/` 仅跟踪维护中的工具 inventory 基线。开发、验收报告及 trial 输出由所属命令写入忽略目录；失效且无现行消费者的文档、归档和配套工具直接清理。有效运行按原始证据与引用关系保留，文字摘要不能替代重评分。

## 保留与验证

`evaluation/local/sources/`、`local/corpora/`、`local/review-materials/` 是评测输入，不能当作运行缓存批量清空。QASPER 的锁定原始归档、来源锁、人工审核和 Python 依赖锁须与可复现流程一起保留。

`evaluation/results/` 由 Git 忽略，全新克隆不包含这些记录。保留当前流程使用的 `baseline/sciegqa-correspondence.json`，以及 `baseline/sciegqa-export.json`、`baseline/scidqa-export.json`、`baseline/sciegqa-review-materials.json` 来源与审核记录。保留原始字节，不改写路径、哈希或字段；缺少时先运行对应来源准备、对齐和审核流程。

SciEGQA 审核材料的 `sourcePins` 和原文链接还依赖 `.artifacts/scientific-rag/sciegqa-evidence-01/` 中的对应观测。该批次属于审核输入，须一起保留；缺失时不能仅凭 baseline 摘要完成 `--verify`，须重新生成对应证据并核对固定哈希。

每轮保留 manifest、plan、budget、journal、trials、summary/report、seal 及 Task 所需原始证据，明细见[报告与故障](guides/running.md#报告退出码与故障)。运行中不要修改源码与依赖，结束时复核源码身份；seal 是哈希清单，不是签名或不可改写存储。旧摘要或正式 profile 不能证明当前质量通过。

清理须有覆盖具体目标的删除授权，先预览路径、inventory/hash 与 owner，再应用同一计划：

```sh
pnpm evaluate clean --include-datasets --include-legacy
pnpm evaluate clean --apply --plan /absolute/preview/plan.json
```

默认预览 runs/comparisons/incident/experiment；`--include-datasets` 仅纳入已知套件的内容寻址缓存，`--include-legacy` 仅纳入[清理模块](lib/cleanup.mjs)列明的历史报告。计划变更、活动 owner、新引用或路径/链接异常会拒绝删除。QASPER 原始归档先复制并核验至 `local/sources`，再移除可再生缓存；其他下载、导入和环境按归属与引用单独管理。用户配置、凭据、生产数据库及无关产物不在范围内，测试仅回收自己拥有的临时目录。

## 验证方法

从仓库根目录按受影响合同选择检查。文档整理核对本地链接与锚点、命令及源码路径，并执行 `git diff --check`；以下运行检查用于对应实现变更，不由文档维护自动触发。

| 验证范围 | 命令 |
| --- | --- |
| 评测器的数据、来源、预算、恢复、评分和证据回归 | `pnpm evaluation:check` |
| S01 消费者 | `node --test tests/unit/quality-dataset.test.mjs tests/unit/quality-evaluation.test.mjs tests/unit/quality-runner.test.mjs tests/unit/quality-application-adapter.test.mjs` |
| MCP 消费者 | `node --test tests/unit/mcp-session-lifetime.test.mjs tests/unit/run-capability-manifest.test.mjs` |
| Context offload/summary/recovery | `node --test evaluation/tests/application-context.test.mjs` |
| 比较协议离线反例 | `node --test --test-concurrency=1 evaluation/tests/model-comparison.test.mjs evaluation/tests/comparison-protocol.test.mjs evaluation/tests/comparison-eligibility.test.mjs` |
| PDF、索引、Wiki 和写作贯通 | `node --test tests/integration/literature-auto-ingestion.test.mjs tests/integration/literature-writing-handoff.test.mjs` |
| 工具 inventory 基线 | `node scripts/generate-tool-inventory.mjs --check` |
| TypeScript | `pnpm typecheck` |
| CLI 可用性（需已安装锁定运行时） | `pnpm evaluate --help`、`pnpm evaluate list` |

完整工程验收需正式 prepare/check、full fixture run、inspect、逐 trial 原始证据回读和独立重评分。记录定义数量、supported 选择、dispatch、repeats、独立通过项及 unsupported 原因；不能缩小选择或减少重复来取得完整验收。分别验证不合格 holdout/release 在读取模型配置及调用模型前拒绝。Harness 须全部案例逐项满足条件；其他消费者按各 Task Spec 检查。

每次检查记录命令、cwd、退出码、源码身份及实际证据路径。来源、数据 seal、环境 lock、运行 seal 和独立评分须可回读；缺来源先 acquire，缺派生数据先 prepare，环境缺失或变化须显式 environment，run 不临时安装。真实模型质量、生产 UI、外部服务互操作、盲审和正式基准资格需各自验收；原生隔离依赖 Apple Silicon macOS 的 `sandbox-exec`，尚无总内存/磁盘硬配额。
