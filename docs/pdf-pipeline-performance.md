# PDF 到 Wiki：macOS 性能与内存优化

后续解析审查的 P1/P2 隔离、工作预算与验证迁移见 [文档解析隔离与有界处理](document-parsing-hardening.md)。本文保留此前优化的测量范围。

2026-12-01，状态：**Verified passing（下述定向检查范围）**。本次覆盖下载、解析交接、科学分块、Embedding 预处理和 LLM Wiki 上下文装配。优化减少重复拷贝、重复扫描和过早分配，保持现有解析档位、科学对象、来源校验与发布合同。

基线提交为 `25a18dfb60848aafc743e478b75c3e217d592f38`。实测主机为 Apple M1 Pro、32 GiB、macOS arm64（Darwin 27.2.0）、Node 26.13.1；项目使用 pnpm 12.21.0、TypeScript 7.0.2、Electron 45.3.4。以下是本地组件测量，不能合并成整篇论文的端到端加速比。

## 当前实际链路

```mermaid
flowchart TD
  A[文献获取任务与代次] --> B[解析来源 URL / HTTPS 流式下载]
  B --> C[签名 / 大小 / SHA 校验与原子发布 PDF]
  C --> D[登记不可变文档原件]
  D --> E[解析准入与隔离 Worker]
  E --> F[原生文本 / PaddleOCR / Ovis MLX]
  F --> G[解析证据与坐标 / Paper IR]
  G --> H[通用分块与科学对象分块]
  H --> I[有界 Embedding 请求 / 候选索引]
  I --> J[来源与配置复核 / 原子发布索引代次]
  J --> K[六节 Paper Card / 论文来源页]
  K --> L[批次 Wiki 原文对照与覆盖信息]
  G --> M[Entity / Fact / Relation 抽取]
  J --> N[科学 Wiki 引用计划]
  M --> N
  N --> O[带引用解释]
  O --> P[独立支持核验建议]
  P --> Q[复核代次与来源 / Wiki 新修订]
```

获取任务依次推进 `download → import → parse → index → wiki`，每步有独立状态和代次检查。自动获取的 Wiki 阶段确认来源页或 Paper Card 已就绪，并更新批次覆盖；批次第一层是有定位的原文对照。科学综合另有依赖原文与抽取代次的模型流程，不能把下载成功、来源页就绪或引用有效等同于科学结论正确。

| 阶段 | 主要实现 | 速度与内存边界 |
| --- | --- | --- |
| 获取调度 | [literature-acquisition-service.ts](../src/main/plugins/research/literature-acquisition-service.ts)、[literature-pdf-acquisition.ts](../src/main/plugins/research/literature-pdf-acquisition.ts) | 默认最多 3 个活动阶段；复用已有就绪解析与索引前后复核任务代次、原件与模型身份。 |
| 下载发布 | [pdf-download-service.ts](../src/main/plugins/research/pdf-download-service.ts) | HTTPS、公共地址校验、重定向、限流、大小和 PDF 签名约束；写盘有背压，发布仍需完整 SHA 和所有权回执。 |
| 解析 | [document-parser.ts](../src/main/plugins/research/document-parser.ts)、[ovis-worker.ts](../src/main/plugins/research/ovis-worker.ts) | 原生文本可省去无必要的栅格化；需要 OCR 的页面才进入对应路径。逐页处理、页面和 OCR session 有显式释放。完整 Ovis 使用独立 MLX Worker。 |
| 解析交接 | [document-files.ts](../src/main/plugins/research/document-files.ts)、[document-service.ts](../src/main/plugins/research/document-service.ts) | 原件、资产、坐标、结构化内容和 Paper IR 校验完成后发布；当前解析与历史证据具有独立身份。 |
| 科学分块 | [scientific-chunks.ts](../src/main/plugins/research/scientific-chunks.ts)、[scientific-text-serializer.ts](../src/main/plugins/research/scientific-text-serializer.ts) | 表格按行组保留表头、合并单元格与来源；段落保持 Unicode 边界；chunk ID、文本、来源和 policy hash 均有持久语义。 |
| 向量化 | [embedding-batches.ts](../src/main/plugins/research/embedding-batches.ts)、[embedding-service.ts](../src/main/plugins/research/embedding-service.ts) | 共享服务最多 2 次请求，每次最多 4 条；超长输入连续切分并按 token 权重池化。只在安全的完整输入批次间并发。 |
| Wiki | [literature-wiki-acquisition.ts](../src/main/plugins/research/literature-wiki-acquisition.ts)、[wiki-scientific-synthesis.ts](../src/main/plugins/research/wiki-scientific-synthesis.ts) | 科学综合的计划、解释、支持核验有顺序依赖；发布前继续核对 PDF、IR、hash、模型配置、代次与修订。 |

## 已实施的优化

**下载与校验。** 网络块使用视图写盘，移除逐块 `Buffer` 复制；PDF 签名仅保留 1 KiB 头部与 2 KiB 尾部。相同内容已发布时，完成校验后跳过第二次整文件复制与 fsync。复用路径仍记录独立 inode 的空回执，保证永久删除不会把既有文件误认为本次新建文件。回执回调之后再次检查取消与代次。

每次尝试使用独占 staging 子目录；成功、失败、取消均清理本次目录，并仅删除已经为空的任务父目录，避免同任务并发相互删除。停滞的响应迭代可以被取消，真实 transport 随后关闭；限流时间表过期释放。目标文件打开失败时关闭已经打开的源描述符。

`inspectResearchFile` 用最多 1 MiB 的复用缓冲区检查 SHA、字节数、文件类型、路径及前后文件身份；取消和失败均关闭文件。自动入库只需要验证原件时复用已有 64 KiB 流式校验，避免通过预览接口生成整份 PDF 的内存快照。Ovis 最终原件复核使用同一流式方法。

**解析与交接。** PDF.js 渲染收到取消后调用 `RenderTask.cancel()`，等待渲染退出再释放 canvas，不再继续 PNG 编码或 RGBA 复制；监听器在结束时移除。收集解析结果时，middle JSON 与 Markdown 改为顺序流式检查，避免并行读取后丢弃两份完整 Buffer，也避免一项读取失败后其他读取仍在访问待删除目录。结构化 JSON 仍完整读取、解码和验证。

**分块。** 每次构建创建短生命周期的查找表，复用段落、表格、表头、单元格和行锚点索引；关系表只扫描一次。表格行组拟合不再为每次尝试重建整张表。合并单元格继续按原始锚点顺序输出。缓存仅在不可变 IR 的单次同步构建内存在。

**Embedding。** 在即将发请求时才分词，不再为全部输入提前展开分片。只有真正拆分的输入才分配高维池化累加器，完成输入后立即释放。保留请求顺序、Float32 输出字节、权重和完成检查点；取消或预处理失败会取消并等待在途请求，关闭生成器。

**LLM Wiki。** 每个对象对每个目标的排序分数只计算一次；一次预算拟合只转换一次固定 JSON Schema；复用最后一次获准请求。上下文没有变化时，不反复尝试同一个超预算对象。完整科学对象、三次模型调用及最终来源复核均保留，因此测得的是本地装配开销下降。

## 本机实测

每项取 5 轮中位数，优化前后交替执行。下载使用注入网络响应，实际执行本地写盘、SHA、发布与 fsync；文件校验每轮使用独立进程和同一个暖文件系统。分块、Embedding 与 Wiki 在暖进程中测量，编译及 fixture 初始化不计入计时。

| 场景与指标 | 优化前 | 优化后 | 变化 |
| --- | ---: | ---: | ---: |
| 32 MiB PDF，64 KiB 分片，首次下载与发布 | 92.77 ms | 85.20 ms | 耗时 −8.2% |
| 同内容再次下载与发布复用 | 97.70 ms | 58.95 ms | 耗时 −39.7% |
| 下载 body 边界采样的 external 内存增量 | 65.70 MiB | 0.326 MiB | −99.5% |
| 两次下载结束后的 staging 入口数 | 2 | 0 | 本次目录已清理 |
| 256 MiB 原件完整校验 | 159.08 ms | 146.81 ms | 耗时 −7.7% |
| 原件校验的采样峰值 RSS 增量 | 256.39 MiB | 1.19 MiB | −99.5% |
| 400 行表格科学分块，202 个输出 | 111.17 ms | 56.47 ms | 耗时 −49.2% |
| 同一分块样本 CPU 时间 | 120.43 ms | 65.68 ms | −45.5% |
| 4,000 输入、1,536 维，首次 Embedding 请求前处理 | 69.18 ms | 1.24 ms | 耗时 −98.2% |
| 首次请求时强制 GC 后留存 heap 增量 | 47.394 MiB | 0.044 MiB | −99.9% |
| 超大表 Wiki 上下文预算拟合 | 375.85 ms | 179.96 ms | 耗时 −52.1% |
| 同一 Wiki 拟合样本 CPU 时间 | 450.19 ms | 234.12 ms | −48.0% |

`external`、heap 和 RSS 是不同指标，不相加，也不代表整个 Electron/Metal 的 footprint。下载内存采样排除预先生成的输入；Embedding 首次请求基准在进入模型请求时终止，不代表整个向量任务的峰值或耗时。真实网络、OCR 推理、模型冷启动、热降频和远端 LLM 响应均未在本次测量。

分块基准比较 400 行表格、合并单元格与 Unicode 样本，在 64/128/450 token 预算下的完整 JSON，并额外检查逆序和空行选择。测量样本的 202 个 chunk 在优化前后完全一致，SHA-256 为 `c8374cf3c3087628ef3fa94eec89a05b137eae29eff268a76fbcd0e4392a6616`。另有 30 组 Embedding 输入/预算/并发组合和 12 组 Wiki 装配组合，对照请求、输出和检查点一致。

可复现命令，工作目录为仓库根目录：

```sh
node scripts/performance/bench-pdf-download.mjs --samples 5 --baseline 25a18dfb60848aafc743e478b75c3e217d592f38
node scripts/performance/bench-research-file-inspection.mjs
node scripts/performance/bench-scientific-chunks.mjs 25a18dfb60848aafc743e478b75c3e217d592f38
node --expose-gc scripts/performance/bench-embedding-wiki.mjs 25a18dfb60848aafc743e478b75c3e217d592f38
```

脚本仅向 stdout 输出结果，源模块尽量内存编译，拥有的测试文件在 `finally` 中删除。文件校验脚本直接比较既有整文件读取方法与新流式方法，其余脚本支持固定 Git 基线；比较前须核对输出中的源码身份和环境。

## macOS 资源约束与剩余瓶颈

Apple Silicon 的 CPU、GPU 与应用共享物理内存。提高 OCR 并发会叠加模型、页图、RGBA 和工作缓冲，可能触发内存压缩与交换。本次优先消除重复分配，保持 [进程协调器](../src/main/services/deep-agent/tool-resource-coordinator.ts) 的默认总槽位 2、重型解析互斥及 GPU 互斥；独立原生文本解析可共享有限槽位。前台任务能让后台队列让行。

通用解析 Worker 使用监测式 4 GiB RSS 限制，Ovis Worker 使用 6 GiB，并有 CPU、时间、写入和网络限制；这些是监测与终止预算，并非操作系统硬性内存配额，也不能当作完整 Metal 统一内存上限。进程退出无法确认时协调器会停止准入新的计算，避免继续堆积资源。

仍有明确边界：PDF.js 需要完整 PDF 字节；structured JSON 允许最大 128 MiB，解码与对象验证仍可能占用更多堆；已完成的向量结果仍需保存到发布阶段；科学 Wiki 的三段模型调用存在依赖。不能据本次结果声称所有文档均为常量内存，或 OCR/LLM 端到端提速相同百分比。

真实扫描件的下一项测量应区分原生、混合、纯扫描及 Ovis 档位，并分别记录 `parse_admission_wait`、`native_text_extract`、`pdf_page_render`、`ocr_model_init`、`ocr_session_create`、`embedding_wait`、`embedding_request` 和 Wiki 各模型阶段。模型复用与增加并发需要配套长文档、取消、系统内存压力和输出质量对照；本次没有改变默认 CoreML/MLX 或 OCR session 策略。

## 临时文件与发布数据

下载 staging、独占发布临时文件、Ovis 私有 job/Metal cache、失败且已经安全停止的解析目录，属于可清理的执行材料。下载清理与取消回归验证了终态无本次 staging 残留；解析和 Ovis 沿用进程退出确认后清理的合同。本次隔离构建、数据库 fixture、截图、临时基准和工作计划均在验证后清除。

原始 PDF、用于重建与定位的已发布解析证据、Paper IR、索引代次及 Wiki 修订属于正式数据。不能因文件名包含 `middle` 或目录名包含 `runs` 就删除；Paper IR 已发布引用的材料同样受来源保留规则约束。未改数据库 schema、持久回执、解析版本、分块版本或缓存身份。

已有安全例外仍存在：Worker 退出无法确认时，保留其可能正在访问的输入/输出并拒绝后续计算。这样避免删除仍在使用的文件；异常场景不能承诺磁盘零残留。本次没有清理任何用户资料或既有 `.runtime`、`.artifacts`、`dist`、模型安装及历史 Wiki。

## 验证记录

以下命令均在 `/Users/Apple_501/Desktop/Roc/Roc` 执行，除单独注明的隔离构建检查。按组报告结果，各组可能有重叠，不累计为互不重复的测试总数。

下载与删除：**30/30**。此前加上 `literature-document-pipeline.test.mjs` 的真实解析/索引管线检查 **38/38**；随后新增的重复发布取消回归已在 30 项组内通过。

```sh
node --test tests/unit/literature-pdf-acquisition.test.mjs tests/unit/literature-deletion.test.mjs
```

解析、文件校验和取消：**52/52**。

```sh
node --test --test-concurrency=1 \
  tests/unit/research-pdf-raster-lifetime.test.mjs \
  tests/unit/research-file-inspection.test.mjs \
  tests/unit/research-pdf-document-reading.test.mjs \
  tests/unit/research-pdf-native-text.test.mjs \
  tests/unit/research-ovis-document-parser.test.mjs \
  tests/unit/research-ovis-pdf-artifact.test.mjs \
  tests/unit/research-ovis-image-artifact.test.mjs \
  tests/unit/research-job-cancellation.test.mjs
```

来源、分块、代次、发布与生命周期：**95/95**。

```sh
node --test --test-concurrency=2 \
  tests/unit/research-document-source.test.mjs \
  tests/unit/research-document-coordinates.test.mjs \
  tests/unit/research-document-process-lifecycle.test.mjs \
  tests/unit/research-scientific-chunks.test.mjs \
  tests/unit/research-paper-ir-v2.test.mjs \
  tests/unit/research-scientific-generations.test.mjs \
  tests/unit/research-scientific-library-publication.test.mjs \
  tests/unit/research-scientific-project-publication.test.mjs \
  tests/unit/research-document-auto-import.test.mjs \
  tests/unit/research-paper-card-generator.test.mjs \
  tests/unit/research-index-process-lifecycle.test.mjs
```

Embedding：**30/30**；Wiki：**60/60**。独立审查也复跑了 Embedding 和原件验证，检查了下载发布回调内取消、分片预处理异常和在途请求清理。

```sh
node --test tests/unit/embedding-token-batches.test.mjs tests/unit/embedding-request-timeout.test.mjs tests/unit/embedding-batch.test.mjs tests/unit/embedding-dimension-probe.test.mjs
node --test tests/unit/wiki-scientific-synthesis.test.mjs tests/unit/wiki-scientific-comparison.test.mjs tests/unit/literature-wiki-pipeline.test.mjs
pnpm check:skills
pnpm typecheck
pnpm verify:paths
git diff --check
```

普通生产构建验证使用一次性目录 `.runtime/pdf-pipeline-verify-i0eqpA`，执行 `pnpm exec electron-vite build --outDir /Users/Apple_501/Desktop/Roc/Roc/.runtime/pdf-pipeline-verify-i0eqpA/dist`。随后以该目录为 cwd，通过绝对路径运行 `scripts/check-renderer-chunks.mjs` 和 `scripts/smoke-electron.mjs`；`resources`、`scripts` 为指向仓库的只读用途符号链接，`TMPDIR`、smoke artifacts 与用户数据全部隔离。构建与 chunk 检查通过，普通 Electron smoke **23/23**、无 renderer error，结束后删除整个目录。首次 smoke 因隔离 cwd 缺少 `scripts/ui-audit/clip-audit.js` 中断，补齐脚本链接后完整通过。

基线已存在 `research-index-text.test.mjs` 的版本断言失败：测试期望 `roc-paper-cl100k-2`，现有源码为 `roc-paper-cl100k-3`，发生于本次修改前，未调整该无关 fixture。没有宣称全套单测通过。没有真实远端模型端到端测量、真实 MLX/CoreML OCR 性能验收或打包应用默认资料根启动验证；本次无 schema/持久合同变化。
