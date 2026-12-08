# 搜索与网络

Roc 在主进程内统一管理网页搜索、网页读取和学术接口的凭据、预算与健康状态。设置入口为「科研与知识库 → 搜索与网络」。Agent 使用内置 `web_search` / `web_read`，由 Search Platform 选择服务与 Key；外部故障返回可恢复的工具结果，用户取消仍正常终止请求。

## 领域边界

| 能力 | 实现与默认路径 |
| --- | --- |
| 普通网页、新闻、文档搜索 | Tavily → Firecrawl → Exa；按启用状态、优先级及健康状态选择 |
| 语义搜索 | Exa Lite 优先，其后使用其他可用搜索服务 |
| 网页与 PDF 读取 | Direct Reader → Firecrawl 单页 Scrape → 可选 Jina Reader |
| 学术检索 | `LiteratureSearchService` 保留来源分页、论文身份、融合、缓存、覆盖率与 Evidence Ledger |
| 论文获取 | 原 PDF 候选解析与获取流程保留领域证据；来源元数据请求共享学术凭据与预算 |

OpenAlex、Crossref、arXiv、Semantic Scholar、PubMed / NCBI、Europe PMC 保持学术接口，不作为通用网页搜索后备。没有 Key 时可以使用公开学术数据源；Tavily / Firecrawl 官方匿名模式仅作受限尝试，不承诺普通互联网搜索可用性。SearXNG 预留为后续自托管接入，当前不参与路由，也不会选择随机公共实例。Jina 默认关闭，并在设置中提示免费 Token 的非商业用途与一次性赠送边界。

## 凭据和设置

每个 Key 独立加密保存于 `<data>/secrets/search/`。加密、系统密钥轮转及重加密保护复用 `SecretService` 的异步 safeStorage。密文以 `0600` 权限原子写入；删除只作用于对应凭据，初始化清理本命名空间内的孤立密文。

`<data>/config/search-config.json` 是独立、严格校验的版本化文档，只保存引用与非敏感配置。未知字段、版本不匹配或损坏明确报错，不修改模型设置文档的版本。设置保存采用 revision 检查，防止旧窗口覆盖新配置。使用状态和预算记录独立持久化。

设置支持添加、命名、停用、启用、删除、独立验证和 Key 优先级。明文仅保留在录入草稿中，成功保存后立即清空，不支持再次读取完整 Key。保存不触发验证；测试按钮显示预计消耗并只测试选定对象。更换 Key 采用添加新 Key、验证、切换启用状态、删除旧 Key 的流程。OpenAlex、Semantic Scholar 和 NCBI 最多启用一个 Key；已有活动 Key 时，新录入的替换 Key 默认停用。

申请与文档链接由主进程的固定 Provider Catalog 提供，IPC 只接受 Provider ID 与链接种类，不接收任意 URL。Crossref 可设置联系邮箱。服务目录同时维护免费政策链接、核对时间、认证范围、账户额度范围与允许的请求档位；免费说明不构成永久额度承诺。

## 免费额度与可靠性

系统仅支持 `free_only`。Tavily 固定 Basic，Firecrawl 搜索不附带抓取、读取只取单页 Markdown，Exa 固定 Lite，不启用 Deep、Agent、自动购买、套餐升级或额外 AI Summary。

默认本地上限为 Tavily / Firecrawl 各 800 credits / 日历月、Exa $8 / 日历月、OpenAlex $0.8 / UTC 日、Jina 800 万 tokens / 累计。上限是 Roc 的保守预算，不是供应商确认余额；其他公开接口使用请求数预算。设置分别展示本地估算与供应商确认值，没有可靠确认值时显示「尚未查询」。同一供应商的 Key 共享额度组，增加 Key 不增加预算。

请求发出前持久化预留预算，并发请求也受同一上限约束。响应丢失、取消或进程退出后保留不确定消耗，不因重试退还额度。供应商账期与本地周期可能不同；额度耗尽需要周期边界或用户确认供应商恢复后进行受预算约束的探测，探测不会清零本地用量。Roc 无法控制其他应用的用量及供应商账户中已经开启的自动充值，使用前应关闭 PAYG、自动充值和付费升级。

Key 调度支持轮询、故障切换与优先级。401 隔离当前 Key；只有上游明确的 Key 级限流才允许立即换 Key。未知范围的 429 保守按账户冷却，402 / Tavily 432 暂停账户额度组，5xx 与网络问题切换服务。优先使用 `Retry-After`，再使用退避；连续三次可重试服务故障触发 60 秒熔断，恢复时只允许一次探测。Key 与服务状态分离，取消不会把健康 Key 标成失效。

Search Platform 负责重试、冷却和降级，Agent 通用网络重试中间件不会再次重放 `web_search` / `web_read`。学术请求保留已有 FIFO / 页预算治理，六个纳管学术来源必须注入共享传输，不存在绕过凭据、预算或健康状态的旧直连入口，也不进行重复重试。未纳管的领域来源仍由文献服务处理。NCBI Key 仅发送给 NCBI，OpenAlex 使用认证头，凭据不会进入来源 URL、缓存键或领域回执。

每次 Provider 执行最多四次实际尝试（初次加三次重试），每次重新预留预算并记录使用量与事件。退避、Retry-After 和健康冷却共同决定等待时间；取消、截止、预算或准入限制可提前结束。实现见 [Provider Executor](../src/main/services/search/providers/provider-executor.ts)。公共读取器嵌套在该执行器中时只执行单次读取，独立使用时才自行重试，避免重试次数相乘。

## 内容、缓存与诊断

Direct Reader 与论文下载共用公网地址判定：校验 DNS 公网地址、固定解析结果、逐次重定向校验、限制响应体与超时，并传播取消。HTML 本地提取，PDF 使用随包的 pdfjs。读取结果包含来源、Provider、时间、SHA-256、内容类型、告警和 `untrusted: true`。

`web_read` 仅接受 `url`、`responseMode`（`markdown` / `html` / `text`）、`timeoutSeconds`、`noCache`、`cacheToleranceSeconds`、`targetSelector` 和 `removeSelector`。旧 `content` 别名及 Jina 专属参数已删除，严格校验会在联网、预留预算前拒绝它们。选择器等合法参数若当前 Provider 不支持，则明确降级到支持该参数的服务；Jina 使用固定免费档位和 Token 上限。

MCP 仅接收显式的自定义服务配置，不再提供搜索预设、自动创建 Exa Hosted 服务或保存 `preset` 字段。含旧 `preset` 的配置（包括 `null`）会明确报错，须手动删除该字段；不自动迁移、忽略或改写原文件。

搜索结果保留原 URL、Provider 与原始排名，按规范化 URL 去重，RRF 只使用排名，不比较上游分数。正常搜索依次选择一个 Provider，RRF 模块也可用于明确组织的多列表融合。普通搜索缓存 15 分钟、新闻 5 分钟、失败 30 秒；网页读取 24 小时。学术缓存由文献服务按领域与项目作用域管理。配置修订改变会使相关缓存失效。

结构化事件记录请求、选 Key、结果、故障切换、额度和缓存命中；请求关联使用查询哈希。日志不记录明文 Key、完整搜索词或上游原始异常。设置显示本次启动的成功/失败次数、空结果、平均/P95 延迟及故障切换；持久化健康和预算用于重启恢复。

## 开发与验证

核心入口为 [`services/search`](../src/main/services/search/index.ts)、[IPC 合同](../src/shared/search.ts)、[搜索工具合同](../src/shared/search-request.ts)与[设置页面](../src/renderer/settings/sections/SearchSection.tsx)。新增 Provider 先扩展目录和适配器，在主进程统一约束端点、请求档位、错误分类与消耗；无需让 Agent 了解供应商。

```sh
node --test tests/unit/search/
node --test tests/renderer/search-settings.test.mjs
node scripts/evaluate-search-quality.mjs --check
pnpm check:ipc
pnpm audit:motion
pnpm build
```

固定 60 条中英文查询与人工相关性标注协议见[搜索评测语料](../evaluation/corpora/search/README.md)。质量目标须通过实际观察与人工标注验证，单元测试通过和 HTTP 200 均不能证明线上成功率或相关性达标。
