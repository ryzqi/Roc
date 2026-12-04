# UX 与动效合同

动效生命周期和状态反馈见 [Motion Contract](motion-contract.md)。视觉决策见 [ADR 0023](../adr/0023-visual-and-motion-spec.md)，页面入口见[科研工作台](../research-workbench.md)。

| 文档 | 用途 |
| --- | --- |
| [界面清单](surface-inventory.md) | 状态编号与验收要求，供 AST 交互审计引用 |
| [交互矩阵](interaction-matrix.csv) | 静态控件索引，关联正常、失败、中断、焦点与减少动态效果要求 |
| [Motion Contract](motion-contract.md) | CSS、Motion 和原生交互的共同生命周期 |
| [连续性验收矩阵](continuity-verification.md) | 可复用验收标准、回归入口、证据要求与 Chromium 升级复核 |
| [采样协议](benchmark-protocol.md) | 生产构建动作采样、环境、报告要求和实机验收限制 |

本目录维护现行合同和复跑方法。历史执行记录通过 Git 历史查阅；静态索引不代表运行验收通过。
