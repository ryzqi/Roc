# 文档解析隔离与有界处理

2026-12-01。此记录覆盖解析工程审查后的 P1/P2 修复，与 [PDF 管线性能记录](pdf-pipeline-performance.md) 中更早的优化区分。数据库 schema、已发布 structured/middle 工件、持久回执和 parser fingerprint 规则未改变。

## 实现位置

| 修复部分 | 主要修改文件 |
| --- | --- |
| P1 解析和元数据隔离 | [ovis-isolated-parser.ts](../src/main/plugins/research/ovis-isolated-parser.ts)、[document-import-worker.ts](../src/main/plugins/research/document-import-worker.ts)、[toolchain.ts](../src/main/plugins/research/toolchain.ts) |
| P1 有界结果回执 | [document-result-receipt.ts](../src/main/plugins/research/document-result-receipt.ts)、[research-job-cli.ts](../src/main/plugins/research/research-job-cli.ts) |
| P2 原生文本性能与预算 | [pdf-layout-merge.ts](../src/main/plugins/research/pdf-layout-merge.ts)、[pdf-native-stream.ts](../src/main/plugins/research/pdf-native-stream.ts)、[pdf-work-budget.ts](../src/main/plugins/research/pdf-work-budget.ts) |
| P2 发布校验隔离 | [document-publication-worker.ts](../src/main/plugins/research/document-publication-worker.ts)、[document-publication-transfer.ts](../src/main/plugins/research/document-publication-transfer.ts)、[document-service.ts](../src/main/plugins/research/document-service.ts)、[document-files.ts](../src/main/plugins/research/document-files.ts) |
| P2 权限与栅格预算 | [toolchain.ts](../src/main/plugins/research/toolchain.ts)、[research-raster-headers.ts](../src/main/plugins/research/research-raster-headers.ts)、[research-raster-budget.ts](../src/main/plugins/research/research-raster-budget.ts)、[research-raster.ts](../src/main/plugins/research/research-raster.ts)、[pdf-render.ts](../src/main/plugins/research/pdf-render.ts) |

## 执行边界

导入 PDF 元数据在独立受监督进程中提取，绑定暂存源文件哈希。complete 使用分别准入的三个阶段：Node capture → Python Ovis inference → Node finish。模型租约覆盖整条链，各阶段不嵌套占用同一计算槽位。未能证明进程退出时保留输入、输出和租约；普通失败与取消在确认退出后清理。

compact parser 和 Ovis finish 的 stdout 只返回小回执，绑定源哈希、parser fingerprint、engine、输出目录 device/inode，以及既有 `artifacts/structured.json` 的大小和哈希。下游不信任自报哈希，仍独立校验工件与原始科学证据。真实监督进程已覆盖约 18.9 MB 的合法结果，stdout 小于 1 KiB，消除了原 16 MiB stdout 与 128 MiB 工件上限的冲突。

文档服务在 parser 退出后启动独立 publication collector，读取 parser 的只读输出，在不重叠的临时目录生成分片传输。collector 完整执行 schema 规范化、工件验证、表格/公式/视觉对象重建和坐标验证。规范化同时修复 raw blocks 与 schema 输出键顺序不同导致的误拒绝。

Main 只读取最终内容及坐标，不接收原始页面识别证据。临时 NDJSON 有大小、记录、节点、深度和字符串预算，每条最大 64 KiB，字符串分片最多 8,192 个 UTF-16 单元，总量最大 512 MiB；每 128 项或 8 ms 让出事件循环。接收端验证请求、源、工件和目录身份，拒绝重复/原型键、非法枚举顺序、损坏或超额记录，并逐项验证科学字段形状、资源和坐标绑定。章节父节点必须先出现且层级更低，章节来源与每个 block 的章节链也须匹配，避免接收后遍历损坏图。内容哈希按记录增量计算，保持既有 JSON 哈希语义。

`buildPaperIR` 与 repository 仍执行严格的科学关系、schema 和事务验证。其同步对象处理、哈希、序列化与 SQLite 工作仍是后续需要测量的 Main 瓶颈；本次没有把全部发布过程变成短事务。

## 文件权限与解码预算

`parse_document`、`inspect_document_metadata`、`prepare_ovis_source`、`finish_ovis_source`、`render_pdf` 的文档输入读取权限收敛到当前源文件；`collect_document_publication` 只读取 parser 输出证据。另按阶段授予安装代码、运行时依赖、模型、捕获工件或推理输出的读取权限，以及本任务目录的写入权限。真实 Toolchain + Seatbelt 探针验证六类操作均不能读取同目录其他文档或写入源文件；正常 PDF 预览、元数据、Ovis capture/finish 与大结果发布仍通过。compact 模型租约也会在无法证明进程退出时保留，避免仍存活的进程失去模型文件。

PNG/JPEG/WebP/BMP 在调用 native `loadImage` 前检查格式、声明尺寸和元数据预算，解码后核对实际尺寸。TIFF 在导入 UTIF 前检查 IFD 链、偏移、标签数量、样本位深、条带/瓦片布局和解码工作量；Deflate 额外执行一次限制输出长度的预解压，PackBits/Thunder 先计数压缩输入与输出，不分配像素。嵌入 JPEG 也校验尺寸与条带/瓦片声明一致。

| 预算 | 上限与作用范围 |
| --- | --- |
| 单页像素 | 25,000,000；PDF 在创建 canvas 前计入 |
| 文档累计栅格像素 | 1,000,000,000；PDF 只计实际渲染页，原生文本页不消耗；TIFF 检查完整源的声明总量，即使只选部分页 |
| 解码次数 / 解析选页数 | 每文档最多 500；TIFF 默认全选超额会在模型校验和创建会话前拒绝 |
| TIFF 目录 / 标签 | 最多 10,000 页、每 IFD 4,096 项、总标签值 1,000,000、元数据嵌套深度 4；拒绝环 |
| 图像源 / 元数据 | 源最多 512 MiB、元数据最多 16 MiB；PNG 压缩元数据计入展开大小；PNG/JPEG/WebP 最多 16,384 chunks/segments |
| TIFF 解码缓冲预算 | 每页/瓦片工作缓冲最多 256 MiB，全源累计声明解码量最多 4,000,000,000 bytes；不代表进程峰值 RSS |

**兼容性收紧：** APNG、动画 WebP、BigTIFF、TIFF SubIFD/vendor/RAW 递归元数据和不支持的编码变体会显式失败。TIFF compression 3/4/5（CCITT G3/G4/LZW）在 UTIF 前拒绝：最小复现分别暴露了未受声明尺寸约束的运行长度扩张或不终止循环。保留受检查的未压缩、JPEG、Deflate、PackBits 和 Thunder 路径；合法像素回归覆盖这些编码，不承诺所有历史 TIFF 变体。超额或不支持均返回错误，不截断内容。

这些检查约束输入和已知分配路径，进程监督仍覆盖剩余 decoder 内部行为。CPU、RSS 和磁盘仍是采样监控阈值：此次真实子进程组回归中，CPU 阈值 150 ms 时采样到 160 ms；RSS 阈值 8 MiB 时观察到 70,008,832 bytes（约 66.8 MiB）；单文件阈值 16 KiB 的探针写到 131,072 bytes 后被终止。确认进程组退出，但这些数字是该次探针观测值，不能当作最坏情况或硬上限。

## 原生文本工作预算

行 bbox 增量维护，行文本末尾一次拼接，区域分配使用原地追加；保留区域归属顺序、跨行 caption 判断与最终内容。剩余成对比较和字符串比较有显式工作预算，PDF.js 文本以可取消的 stream 分批消费。

- 每页最多 100,000 items、8 MiB 文本；每文档最多 500,000 items、64 MiB 文本。
- 每页融合最多 4,000,000 次比较、64 MiB 被比较文本单元。
- 超额报错，不静默截断科学内容。

4,000 个同基线重叠 item 的合成热点中位耗时由约 1,214.260 ms 降至 4.107 ms，输出哈希相同；1,000 组确定性混合布局与原实现逐项对照通过。这不代表普通论文或真实 OCR 的同等端到端提速。

## 发布交接测量

Apple M1 Pro / 32 GiB，Electron 45.3.4 内嵌 Node 24.22.3。400 页合成原生 PDF 的 structured 工件为 8,573,943 bytes；实际 supervised collector 加 Main 分片读取三次测量：

| 指标 | 运行 1 | 运行 2 | 运行 3 |
| --- | ---: | ---: | ---: |
| 总耗时 ms | 1152.38 | 799.60 | 833.35 |
| Main CPU ms | 178.65 | 125.13 | 106.13 |
| 心跳最大间隔 ms | 5.97 | 2.22 | 2.43 |

之前在 Node 26.13.1 原地 collector 测得总耗时 52–66 ms、心跳间隔 46–56 ms。运行时版本不同，不能视为严格同运行时速度比；隔离和分片显著增加总成本，目标是隔离解码/重建并改善宿主响应。这里的宿主心跳不是窗口帧率，尚未测真实 CoreML/MLX 模型吞吐或 Electron UI 帧延迟。

## 验证

命令工作目录：仓库根 `/Users/Apple_501/Desktop/Roc/Roc`。各组有重叠，不累计为独立测试总数。

发布服务迁移和生命周期回归 85/85；补齐字段与章节图后，传输、lifecycle、科学发布联合回归 25/25。最终权限与解码部分：栅格/延迟加载/Ovis/架构回归 54/54，PDF 生命周期/模型租约/资源回归 25/25，真实进程集成 9/9，原生资源监督回归 24/24。最新构建包含类型检查、skills 检查与 renderer chunks 检查，路径检查也通过。

```sh
node --test --test-concurrency=1 tests/unit/literature-document-pipeline.test.mjs tests/unit/research-document-auto-import.test.mjs tests/unit/research-document-import-batch.test.mjs tests/unit/research-document-process-lifecycle.test.mjs tests/unit/research-document-status.test.mjs tests/unit/research-grobid-publication.test.mjs tests/unit/research-ovis-downstream.test.mjs tests/unit/research-paper-semantics-publication.test.mjs tests/unit/research-pdf-table-publication.test.mjs tests/unit/research-processing-trace.test.mjs tests/unit/research-scientific-library-publication.test.mjs tests/unit/research-document-publication-worker.test.mjs
node --test --test-concurrency=1 tests/unit/research-document-publication-worker.test.mjs tests/unit/research-document-process-lifecycle.test.mjs tests/unit/research-pdf-table-publication.test.mjs tests/unit/research-paper-semantics-publication.test.mjs tests/unit/research-ovis-downstream.test.mjs tests/unit/research-pdf-equation-publication.test.mjs tests/unit/research-pdf-visual-publication.test.mjs
node --test --test-concurrency=1 tests/unit/research-raster-guards.test.mjs tests/unit/research-parser-lazy-load.test.mjs tests/unit/research-ovis-image-artifact.test.mjs tests/unit/research-ovis-source-stages.test.mjs tests/unit/architecture-repair-corpus.test.mjs
node --test --test-concurrency=1 tests/unit/research-pdf-raster-lifetime.test.mjs tests/unit/research-worker-contract.test.mjs tests/unit/research-parser-lazy-load.test.mjs tests/unit/research-process-resources.test.mjs
node --test tests/integration/research-process-resources.test.mjs
pnpm build
node --test --test-concurrency=1 tests/integration/research-document-sandbox.test.mjs tests/integration/research-document-publication.test.mjs tests/integration/research-document-metadata-worker.test.mjs tests/integration/research-ovis-stages.test.mjs
pnpm verify:paths
git diff --check
git diff a1db932..HEAD --check
```

未运行完整测试套件；更早基线已有 `research-index-text.test.mjs` 对 cl100k 分块版本的过期断言，未改该无关测试。没有更改持久合同，也未进行默认用户资料根的 packaged 启动验收。
