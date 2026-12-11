# Roc 工具设计：Pi 与 Codex 源码对照

本文对照 Pi `dac1893` 与开源 Codex CLI `114057a`。这是对指定提交源码的观察，不代表所有版本、供应商或插件的行为。

| 维度 | Pi | Codex CLI | 对 Roc 的取舍 |
| --- | --- | --- | --- |
| 把什么交给模型 | 默认编码组合只有 `read`、`bash`、`edit`、`write`；另设只读组合。已注册、工具内部可调用、模型可见并不等价。见 [默认工具组](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/coding-agent/src/core/tools/index.ts#L164-L193) 与 [active/callable](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/coding-agent/src/core/agent-session.ts#L1599-L1679)。 | 运行时实现、当前步骤的暴露方式、模型 schema 与审批策略分别记录；延迟工具进入索引，结果按当前工具策略过滤后再取上限。见 [Registry](https://github.com/openai/codex/blob/114057a7ca29f3681e617087c4952d063706b546/codex-rs/core/src/tools/registry.rs#L435-L493) 与 [工具搜索](https://github.com/openai/codex/blob/114057a7ca29f3681e617087c4952d063706b546/codex-rs/core/src/tools/handlers/tool_search.rs#L246-L376)。 | 保持 Roc 的稳定导航核心和角色约束；延迟发现得到一组有界、可替换的工具，而不是把每次搜索都追加到工具表。不靠可见性授予权限。 |
| 工具调用的一致性 | 组合工具可通过 `runToolCall` 复用参数准备、schema、前后钩子和取消路径。见 [Agent Loop](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/agent/src/agent-loop.ts#L802-L823)。 | 注册工具记录当前步骤的审查策略及是否允许并行；路由不是授权替代品。见 [Registry 的并行判断](https://github.com/openai/codex/blob/114057a7ca29f3681e617087c4952d063706b546/codex-rs/core/src/tools/registry.rs#L780-L803)。 | Roc 的有界批读和人工审批继续走原工具身份、授权和效果记录。没有复制 shell、引入通用执行器，也不把科研结论核验并进通用文件读写。 |
| 输出应该怎样结束 | `read` 分块读取、限制字节与行数，说明下一页偏移，避免把单条超长行全存内存。见 [分块读取](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/coding-agent/src/core/tools/read.ts#L138-L184) 与 [续读提示](https://github.com/badlogic/pi-mono/blob/dac18937fc0a9d72e05bfad7900aeec835ca9241/packages/coding-agent/src/core/tools/read.ts#L312-L339)。 | 搜索返回可加载的注册定义，而不是把伪造的工具名或无边界注册表直接交给模型。见 [搜索结果构造](https://github.com/openai/codex/blob/114057a7ca29f3681e617087c4952d063706b546/codex-rs/core/src/tools/handlers/tool_search.rs#L362-L376)。 | 搜索卡片过大时保留确切工具名并标记详细信息省略；上下文工件按真实 UTF-8 JSON 字节控制分页，继续使用原 UTF-16 偏移及 scoped SHA-256 校验。这里只限制工具返回，不声称 SQLite 工件实现也改成流式。 |

## Roc 新合同

1. **普通发现与显式发现分开计量。** 普通候选保留原本的 16 项 / 32 KiB 输入 schema 预算。显式搜索最多提示 32 个候选，单次最多载入 10 个工具 / 48 KiB 输入 schema（包括其依赖）；整条依赖链全进或全不进。JSON 搜索结果最多 8 KiB，省略的卡片或依赖诊断有计数。单个闭包本身超限时提示找更窄的工具，而不是无限重复搜索。
2. **搜索回执不产生授权。** 模型可见的搜索选择以最近一组成功且非空的配对回执为准；同一个并行调用组按发起顺序决定，不由完成先后决定。查不到工具不会清空已有选择。目录版本变了、回执未配对或不再授权时不加载。后续真正用过的工具仍按原策略保留；Wiki 草稿与变更提案仍要求本轮精准发现。若上下文压缩后回执未保留，可重新搜索。
3. **恢复重要原文不等于把整份结果塞回模型。** 每次最多 12,000 UTF-16 单元、16 KiB 序列化 JSON，先到者为准。续读必须使用 `nextOffset`；拒绝从代理对中间起读，或以 1 单元截断不可拆的字符。工件内容、哈希、过期策略和项目边界不变。
4. 以上字节数均为指定输入 schema 或输出 JSON 的 UTF-8 字节数，不是模型 token、计费或完整 HTTP 消息大小。受控模型与本地工具回归验证边界，不推断线上命中率或 macOS 沙箱通过。

对应回归：[动态工具菜单](../tests/unit/dynamic-tool-menu.test.mjs)、[上下文工件](../tests/unit/context-compaction-pipeline.test.mjs)。

受控边界样例（对照 `afb1366`）：20 个工具携带刻意放大的描述和参数，宽搜结果从 556,595 字节降到 4,990 字节，载入从 20 个降到 5 个。混合汉字、emoji 与 JSON 控制字符的工件，首个 12,000 单元请求从 36,284 字节降到 16,379 字节；按 `nextOffset` 拼接后与原文完全相同。它们是压力样例，不是日常请求平均值。
