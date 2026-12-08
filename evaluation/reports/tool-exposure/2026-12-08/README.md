# Wave H 工程评测：2026-12-08

工程检查通过；真实模型质量验收 **未通过**，`releaseEligible: false`。
本报告不包含模型推理、工具执行或任务完成率证据。

在仓库根目录运行：

```sh
pnpm evaluation:tool-exposure --output /tmp/roc-tool-exposure-final-g-20261208-01 --repeats 3
```

实际生产代码为 G 提交 `d39735959e2351a6b461f4dba214faa6c1139b92`。
H 评测模块当时尚未提交，其逐文件哈希保存在 `integrity.json`；C/D/E 实际生产打包代码的
SHA256 是 `0ddfd960598b659a122ee098a3094768d623ff17e6a5ae9fbb9cfc6fd1331aa1`。
22 个任务覆盖 11 类场景，calibration 与 holdout 各 11 个；A–E 各重复三次，
共 330 个 trial，全部 scored。重复用于验证确定性，不增加独立任务样本量。

## 结果

以下为全部任务的均值 / 最差值；召回和路径取最小值，暴露数量和字节取最大值。
Schema 计量为实际函数定义的 UTF-8 字节，**不是 token**。

| 方案 | 必要工具召回率 | 路径可用率 | 暴露工具数 | Schema 字节 |
| --- | --- | --- | --- | --- |
| A 当前已注册且授权工具 | 1.000 / 1.000 | 1.000 / 1.000 | 48.55 / 80 | 94027.05 / 157675 |
| B 冻结的改前 Regex | 0.975 / 0.500 | 0.750 / 0.000 | 41.45 / 80 | 77426.77 / 157675 |
| C 生产检索 | 0.4083 / 0.000 | 0.000 / 0.000 | 4.86 / 5 | 8846.27 / 18143 |
| D 生产检索与依赖规划 | 0.575 / 0.000 | 0.500 / 0.000 | 8.68 / 16 | 14308.14 / 27773 |
| E D 加生产角色策略 | 0.575 / 0.000 | 0.500 / 0.000 | 8.68 / 16 | 14308.14 / 27773 |

| Holdout | 必要工具召回率 | 路径可用率 | 平均暴露工具数 | 平均 Schema 字节 |
| --- | --- | --- | --- | --- |
| A | 1.000 | 1.000 | 43.82 | 83199.09 |
| B | 1.000 | 1.000 | 39.36 | 72559.55 |
| C | 0.5167 | 0.000 | 5.00 | 9358.48 |
| D | 0.700 | 0.500 | 9.36 | 15643.09 |
| E | 0.700 | 0.500 | 9.36 | 15643.09 |

每个方案有 66 个 trial。召回指标有 60 个适用观测，路径有 12 个；holdout 分别有
30 和 6 个。其余为不适用/null，不按零计入均值。完整报告保留各任务、类别、split
的均值、最差值和缺失数。禁止工具暴露数为 0；实际未授权副作用次数仍是未知。

D/E 菜单更小，但本次固定轮次下的工具和路径可用率低于 A/B，不能据此判定质量提升。
最终报告中可复查的遗漏包括：

- `hold-local-read`：C 找到 `read_file`，D/E 召回为 0；聚合置信度为 low，菜单保留导航及搜索入口。
- `hold-scientific-chain`：C 召回 2/3、路径为 0，缺首步搜索；D/E 三轮均为 low，只暴露导航入口。
- `hold-schedule-preview`：C/D/E 均遗漏 `propose_background_task`；自然语言中的 `task` 命中同名工具，D/E 报告 exact 且 `needsToolSearch: false`。

这些是观测菜单的遗漏，不是实际模型任务失败。未根据 holdout 调整提示、标签、参数或生产实现。

## 实验边界

- A–E 使用同一当前权限、实际 ToolNode 注册和 Schema。所有子代理候选已受 E 角色约束，
  所以 D/E 相同；本报告无法衡量历史继承权限改为角色权限的收益。
- B 只冻结原始 `a22511de0e6b4cfedd2b291b3ac634445677630d` 的 Regex 代码，
  仍作用于相同的当前候选。`baseline.ts.txt` 原文与 Git blob 的 SHA256 一致。
- 实际清单为 94 个实现、20 种配置。`research_batch_read` 在 chat/task 的 research/full
  配置中向 main 和五个项目 specialist 注册并授权；general-purpose/research 没有该权限。
  注册、授权与当轮可见性独立记录。
- 向量服务未配置：dense=`unavailable/not_configured`。C/D/E 是生产检索的词法回退结果。
- 历史、句柄、失败与 checkpoint 均为脚本输入，不被提升为可信执行事实；未替模型调用
  `tool_search`，也未执行 batch、MCP 或副作用。C 与 D/E 的查询构造也不同，不能视为单变量消融。
- 模型成功率、首选准确率、无效/多余调用、token、延迟、恢复率与副作用违规数均无观测。
  现有 provider runner 尚未绑定 H 的逐轮菜单和独立结果验证；详见
  [评测合同](../../../tasks/tool-exposure/README.md)。验收还需真实模型运行来源、独立执行结果和显式阈值。

## 验证与剩余失败

所有命令的工作目录均为 `/Users/Apple_501/Desktop/Roc/Roc`。

```sh
node --test evaluation/tests/tool-exposure-benchmark.test.mjs evaluation/tests/tool-exposure-strategies.test.mjs evaluation/tests/application-session.test.mjs
pnpm typecheck
node scripts/generate-tool-inventory.mjs --check
git diff --check
```

定向测试 27/27 通过（10887.733375 ms），类型检查及清单一致性通过。
`application-session` 的 Research 只读工具期望更新为实际角色合同中的
`read_context_artifact`，权限断言保留。

全量 `pnpm evaluation:check` 未完成：导入 runner 触发缺少二进制的 Electron 自动安装，
已停止本次评测进程，退出码 143；取消的待运行测试不记作产品回归。
其中 MCP 错误恢复测试先行失败，并在原始 `a22511de` 独立 checkout 复现：

```sh
node --test --test-name-pattern='real AgentRuntime preserves lookup errors' evaluation/tests/capability-mcp-runtime.test.mjs
```

无效 `lookup_record({key:42})` 在发送 RPC 前被 Schema 拒绝，既有 manual_confirmation
策略将 effect 标记为 unknown 并要求对账，fixture 无法继续脚本恢复，报
`application_worker_failed`。保留原安全门控。此前全量单测的既有失败见
[冻结版本的实施记录](https://github.com/ryzqi/Roc/blob/0d3756417522203962de88eede44d8fe6f922ea2/docs/%E5%B7%A5%E5%85%B7%E4%BC%98%E5%8C%96.md#19-实施记录)。该过程文档已从当前文档目录移除，归档证据中的旧路径仍按该版本解释；现行合同见 [Agent harness](../../../../docs/agent-harness.md)。本报告不宣称全量套件通过。

## 归档与复查

- `report.json.gz`：完整 330 个 trial、逐轮工具定义、检索与角色证据、全部指标；原文 57,879,654 字节。
- `inventory.json.gz`：当次实际注册、授权、暴露、Schema 和配置快照；原文 2,068,370 字节。
- `dataset.json`、`baseline.ts.txt`、`baseline-provenance.json`：当次精确输入。
- `summary.json`：可直接阅读的汇总；`validation.json`：检查命令、结果与限制。
- `integrity.json`：压缩和原文的长度/SHA256、canonical hash、评测源码哈希。

两个 gzip 均用固定参数生成，已逐字节验证无损解压。原始五文件清单 hash 为
`86c750f7101c33c3cc7b6103fc5f995afa12902bdef86bd0d0f05cf7854c0143`；
canonical report hash 为
`2748343006b229de16ea81af3f2f648c2534179c9225d2538c9defd87f01dfce`。

```sh
node evaluation/reports/tool-exposure/2026-12-08/verify.mjs
node evaluation/reports/tool-exposure/2026-12-08/verify.mjs --sources
gzip -dc evaluation/reports/tool-exposure/2026-12-08/report.json.gz > /tmp/roc-tool-exposure-report.json
```

第一条检查全部证据原文及汇总一致性；第二条同时检查当前源码与当次源码相同，后续改动后
可能按预期失败。字节完整性不证明模型真实运行。输出目录不可覆盖，后续评测应另存新目录。
