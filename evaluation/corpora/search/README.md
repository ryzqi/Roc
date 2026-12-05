# 搜索质量语料

`queries.json` 固定 60 条查询，中文与英文各 30 条，覆盖技术文档、最新动态、学术论文、官方资料、精确名称与自然语言检索各 10 条。每条提供稳定 ID、意图、语言、类别及人工判定指南。学术查询应走文献服务；不要为填充评测数据把学术搜索改走普通网页 Provider。

## 离线观察格式

在明确选择的模型/配置、日期和免费预算下采集结果，人工复核 URL 与内容。观察文件是 JSON 数组，每项表示一个最终搜索结果，可记录独立 Provider 或完整路由的名称：

```json
[
  {
    "queryId": "search-001",
    "provider": "tavily",
    "ok": true,
    "fallbackAttempted": false,
    "cacheHit": false,
    "latencyMs": 520,
    "results": [
      {
        "url": "https://example.org/documentation",
        "title": "Observed title",
        "snippet": "Observed snippet",
        "reachable": null,
        "relevance": null
      }
    ]
  }
]
```

示例仅说明格式，`queryId` 必须匹配语料中的真实 ID；标题、摘要和 URL 必须来自被评测调用。无需网络核验时省略 `reachable` 或填 `null`。未人工标注时省略 `relevance` 或填 `null`；0 表示不相关或误导，1 表示部分满足查询，2 表示准确且直接满足查询。新闻需要核对时间，官方资料需要核对机构归属，学术结果需要核对论文身份与来源。每条依据 `relevanceGuidance` 独立标注；争议项由另一名评审复核并在外部标注记录中保留理由。

```sh
node scripts/evaluate-search-quality.mjs --check
node scripts/evaluate-search-quality.mjs observations.json
```

评测器只做离线计算，输出总体与逐 Provider 的非空有效结果成功率、降级成功率、URL 语法有效率、重复比例、人工相关率、已核验 URL 可达率、缓存命中率和 P95 延迟。失败的 HTTP 请求不能冒充空结果成功，单个 HTTP 200 也不算质量通过。没有观察或没有标注的指标为 `null`；语法有效不能代替实际可达。关注覆盖查询数、样本量及采集条件，不以这组静态语料宣称达到 98% / 95% 的线上目标。

## 可选真实接口冒烟

CI 使用固定响应与 Mock HTTP，不依赖真实 Key。以下测试默认跳过：

```sh
node --test tests/integration/search-providers-live.test.mjs
```

需要真实验证时，在当前进程环境设置 `ROC_SEARCH_LIVE=1`、`ROC_SEARCH_FREE_ACCOUNT_CONFIRMED=1`，以及要测试的 `ROC_SEARCH_TAVILY_KEY`、`ROC_SEARCH_FIRECRAWL_KEY`、`ROC_SEARCH_EXA_KEY`，再执行同一命令。不要把 Key 写入仓库、观察文件或命令历史。测试不读取 Roc 已存凭据；未提供的 Provider 跳过。仅在确认账户未开启付费、仍有免费额度时运行。

每个提供 Key 的服务执行一次最小搜索，无自动重试：Tavily 预估 1 credit、Firecrawl 最多 2 credits、Exa Lite 预估 $0.004。此独立适配器冒烟消耗真实免费额度，不记入 Roc 应用的本地用量，也不等同于整组语料的质量评测。输出不包含 Key 或上游错误正文。
