# 脚本索引

从仓库根目录运行命令。常用入口见 [package.json](../package.json)。部分评测脚本需要本地语料、模型或网络，运行前先查看对应文档。

| 任务 | 入口 |
| --- | --- |
| 开发与构建 | `pnpm dev`、`pnpm build`。打包钩子在 [builder-hooks/](builder-hooks/) |
| 桌面验收 | `pnpm verify:p3-workspace`、`pnpm verify:p4-assistant`、`pnpm verify:p5-literature`、`pnpm verify:p8-settings`、`pnpm verify:p9-management` |
| 界面审计 | [ui-layout-audit.mjs](ui-layout-audit.mjs) 和 [ui-audit/](ui-audit/) |
| 性能测试 | [performance/](performance/) 和根目录的 `benchmark-*.mjs`。参见[研究性能测试](../docs/research-performance.md) |
| 文献检索与获取 | `pnpm research:retrieval-eval`、`pnpm research:acquisition-eval`。参见[文献评测](../docs/literature-evaluation.md) |
| 科学文档评测 | `pnpm evaluation:scientific-rag:check` 校验语料。准备、跑分和复核步骤见[评测说明](../docs/scientific-rag/evaluation.md) |
| 研究运行时 | [research/](research/) 包含资源准备、进程保护和 Ovis 验证工具 |
| 数据库迁移 | [database/](database/) 包含迁移、校验与发布脚本。[schemas/](database/schemas/) 中的历史版本用于验证迁移源库 |

[lib/](lib/) 存放脚本共用的模块。调整脚本路径时也要检查文档中的手动命令，以及评测脚本记录源码哈希时使用的路径。
