# macOS 性能与内存优化 · 2026-12-01

本轮处理主进程启动依赖、图像资源释放、渲染层数据生命周期、无效轮询和文件监听热点。三种历史规模下，启动就绪 P50 缩短 **10.7%–11.3%**，主进程 RSS P50 减少 **22.3–24.0 MiB（4.6%–5.0%）**。状态：**Verified passing（本轮性能专项）**。构建、专项回归、生产 dist 冒烟和首次 PDF 按需加载验证通过；完整套件仍有既存失败和复跑未重现的失败，未发现仅本轮改动后出现的失败，不能将完整套件写为通过。

工作目录：`/Users/Apple_501/Desktop/Roc/Roc`。基线提交为 `7e43fe28faa68047b18f198eb360dfaa1a7bf156`，基线构建包含任务开始时已有的界面修改。测试使用隔离合成数据根。

## 已修复的热点

| 热点 | 改动与证据 |
| --- | --- |
| 启动即初始化 PDF/图形引擎 | 六处调用边界改为按需加载；实际 Rolldown 产物的静态依赖闭包不再包含 `@napi-rs/canvas`、`pdfjs-dist`、`pdf-lib`。首次使用相关功能仍会加载。 |
| 图像处理资源生命周期 | 小型推理图片复用原始字节时不再加载 native canvas；缩放画布在成功、失败、取消路径都释放 backing store。新增回归覆盖动态加载与清理。 |
| 停用资源仍保留旧数据 | `useAsyncResource` 切换 key 或停用时清除旧 snapshot，同作用域刷新保留当前结果。Chromium WeakRef/GC 回归中，原来不可回收的 8 MiB payload 已可回收；此证据不等于应用 RSS 减少 8 MiB。 |
| 非消费页面每 5 秒重建 Wiki 快照 | 周期刷新限定为文献/知识视图；保留首次读取、项目切换、事件、显式修改、窗口恢复与搜索入口刷新。概览页模拟 30 秒请求数从 7 降至 1。 |
| 文件变更逐项扫描缓存路径 | 保持原建议顺序，另存路径排序引用并二分查找。20,000 路径、1,000 次内容变更的事件处理 P50 从 **304.291 ms 降至 0.882 ms**。 |

文件监听微基准直接经过生产 snapshot builder 和 watcher 回调，预热 1 轮、采样 5 轮，不包含原生 FSEvents、磁盘写入和目录扫描。构建快照单次观察为 47.24 → 50.75 ms；排序引用数组增加至多 20,000 个引用/工作区，最多缓存 4 个工作区，不复制路径字符串。引用存储估计约 80–160 KiB/工作区，实际堆增量未测。

主进程改动：

- `src/main/plugins/research/{toolchain,figure-runner,submission-service,scientific-context-image,document-import-metadata,feedback-parser}.ts`
- `src/main/services/file-service.ts`

渲染层改动：

- `src/renderer/app/{use-async-resource,workspace-controller,panel-controller}.ts`
- `src/renderer/literature/use-literature-store.ts`

回归用例：`tests/unit/{main-lazy-graphics,file-name-search-snapshot}.test.mjs`、`tests/renderer/{async-resource-identity,workspace-data-activity}.test.mjs`。

## 应用基准

设备：Apple M1 Pro，10 逻辑核心，32 GiB，macOS 27.2.1 / arm64；Electron 45.3.4，Node 26.13.1，pnpm 12.21.0。普通生产构建；窗口内容 1440×900；0/1,000/10,000 条合成历史消息各 5 次独立启动，文件系统缓存未清空。

每格为「优化前 → 优化后」的 P50；前后各 15/15 启动完成。

| 历史消息数 | 启动就绪 ms | 主进程 RSS MiB | 主进程 private MiB | 各进程 working set 之和 MiB |
| --- | ---: | ---: | ---: | ---: |
| 0 | 1,319.1 → **1,173.2** | 484.0 → **460.1** | 320.1 → **299.3** | 796.5 → **772.5** |
| 1,000 | 1,308.4 → **1,160.3** | 483.6 → **461.3** | 318.3 → **300.9** | 809.4 → **788.9** |
| 10,000 | 1,317.6 → **1,177.2** | 487.8 → **464.6** | 324.5 → **304.7** | 813.3 → **789.5** |

启动后主进程 JS heap P50 减少 3.0–3.7 MiB；Renderer heap 基本不变。助手输入就绪仍约 640–654 ms；1,000 / 10,000 条历史读取分别为 146.1 → 141.4 ms、140.1 → 142.5 ms，没有一致的历史读取加速。该工作负载并未携带大型 Wiki snapshot，不能用它量化修复旧 snapshot 持有后的真实项目收益。

前后为串行批次，各场景只有 5 次，未随机交错运行；未清空系统文件缓存。优化后测量单独运行，没有并行构建或测试，主机 load average 仍受其他应用影响。完整样本、统计值、构建身份和限制保存在 [机器可读数据](mac-performance-2026-12-01.json)。

`mainRssBytes` 是单进程驻留内存；`private` 是 Electron 提供的压缩前私有内存指标；所有进程 working set 相加包含共享页，均不能代替 Instruments 的独占物理 footprint。内存采样发生于项目/助手或历史加载完成后，启动就绪时间计至门户可用。首次安装技能包的临时分配包含在启动样本内。

基线有效启动报告为 `.artifacts/mac-performance-2026-12-01/app-before-original-path.json`，15/15 完成。原始首次运行 `app-before.json` 在第 5 次启动时意外关闭，保留其故障与空闲样本，不把该整轮算作通过。曾从 `before-dist` 副本启动的重试因相对资源路径不同，**完全排除其性能比较数据**。冻结副本只用于检查实际构建身份与依赖闭包；报告中的编译产物 hash 是识别基线的依据，部分源码 hash 记录时间晚于基线构建。

## 可见与隐藏空闲

| 1 分钟观察 | 主进程 RSS MiB | 主进程 private MiB | Renderer heap MiB | 主进程 CPU（单核） |
| --- | ---: | ---: | ---: | ---: |
| 窗口可见 | 357.0 → **341.9** | 143.9 → 132.6 | 11.17 → 9.91 | 2.82% → 2.62% |
| 原生关闭到隐藏 | 357.3 → **345.7** | 148.6 → 137.0 | 12.09 → 10.39 | 2.81% → 2.17% |

重新打开窗口并显示输入框为 51.9 → 45.8 ms，均只观察一次。空闲内存比首次启动明显下降，与首次技能安装的临时 buffer 回收相符；本轮样本中的 CPU 也下降，但样本量不足以给出稳定的整机 CPU 或续航提升结论。

每种状态仅观察 1 分钟，顺序为可见、原生关闭到隐藏；同时断言 BrowserWindow 可见性及传给 Renderer 的状态，再验证重新打开。CPU 是主进程 `cpuUsage` 增量除以墙钟时间，100% 表示一个逻辑核心。空闲基线来自上述未完整完成的首次运行，观察本身有记录，但不构成长时间泄漏或电量结论。诊断 CPU profile 另有采样开销，不纳入前后耗时比较。

## 验证

以下命令均从仓库根目录执行。

| 检查 | 结果 |
| --- | --- |
| `pnpm build` | 优化前后均通过，含类型检查、技能检查、Renderer chunk 预算。优化后 eager JS 720,624 bytes，36 文件；单个 JS chunk 均不超过 500,000 bytes。 |
| 新增 main 懒加载/图像生命周期回归 | 3/3 通过，修复前 3 项失败。 |
| 受影响 PDF、图片、投稿、反馈等现有单测 | 87/87 通过。 |
| 文件搜索、snapshot、workspace 单测 | 46/46 通过，包含原先退化为 2,000,000 次路径读取的事件回归。 |
| Renderer 数据生命周期、活动轮询、文献保留 | 12/12 通过。 |
| 普通生产 dist 的 Electron smoke | 23/23 通过，覆盖启动、项目、文件、Git、终端、本地模型 stub、设置与窗口交互；已检查实际截图。 |
| 普通生产 dist 的 PDF 首次使用 | 2/2 自动导入通过；真实 IPC 读出已知嵌入标题和作者，验证首次与后续动态加载，源字节 hash 保持一致。 |
| macOS 应用基准 | 15/15 优化后启动通过；可见/隐藏各 1 分钟及原生重新打开通过。 |
| 全量单测 | **3,179 项：3,164 通过、14 失败、1 跳过**；955.5 秒。14 项全部在隔离 HEAD 同点复现。 |
| 完整 Renderer 套件 | **1,262 项：1,187 通过、75 失败**，无跳过/取消；3,778.83 秒。74 个具名用例与 1 个清理钩子失败均完成对照核验，详见下方归因；完整套件未通过。 |
| `git diff --check` | 通过。 |

```sh
pnpm build

node --test tests/unit/main-lazy-graphics.test.mjs

node --test --test-concurrency=1 \
  tests/unit/research-plugin-lazy.test.mjs \
  tests/unit/research-figure-integration.test.mjs \
  tests/unit/research-submission-preflight.test.mjs \
  tests/unit/research-submission-profile.test.mjs \
  tests/unit/research-ovis-document-parser.test.mjs \
  tests/unit/research-ovis-pdf-artifact.test.mjs \
  tests/unit/scientific-context.test.mjs \
  tests/unit/figure-understanding.test.mjs \
  tests/unit/research-document-auto-import.test.mjs \
  tests/unit/research-feedback.test.mjs

node --test tests/unit/file-name-search-snapshot.test.mjs \
  tests/unit/ripgrep-search.test.mjs tests/unit/research-workspace-files.test.mjs

node --test --test-concurrency=1 \
  tests/renderer/async-resource-identity.test.mjs \
  tests/renderer/workspace-data-activity.test.mjs \
  tests/renderer/visible-polling.test.mjs \
  tests/renderer/literature-retention.test.mjs

ROC_SMOKE_TARGET=dist \
  ROC_SMOKE_ARTIFACT_DIR=.artifacts/mac-performance-2026-12-01/smoke \
  node scripts/smoke-electron.mjs

node .artifacts/mac-performance-2026-12-01/check-compiled-pdf.mjs

node --test --test-concurrency=2 tests/unit/
pnpm test:renderer
git diff --check

# 完整启动基线：使用改动前构建，保留在原始 dist 位置
ROC_PERF_KEEP_ARTIFACTS=1 DEBUG=pw:browser \
  node scripts/performance/bench-macos-app.mjs \
  .artifacts/mac-performance-2026-12-01/app-before-original-path.json \
  --samples 5 --idle-minutes 0

# 优化后：同样从原始 dist 位置启动
ROC_PERF_IDLE_VISIBILITY=both ROC_PERF_KEEP_ARTIFACTS=1 DEBUG=pw:browser \
  node scripts/performance/bench-macos-app.mjs \
  .artifacts/mac-performance-2026-12-01/app-after.json \
  --samples 5 --idle-minutes 1

python3 .artifacts/mac-performance-2026-12-01/summarize-results.py
```

全量单测中的既存失败已分别在独立 `git archive HEAD` 源码 fixture 与当前工作树运行，相同断言、相同错误；这些验证使用相同已安装依赖，没有重建 dist 或改变校验规则。

| 用例文件 | 失败数 | HEAD 对照 |
| --- | ---: | --- |
| `architecture-repair-corpus.test.mjs` | 1 | 缺模型时提前退出，测试仍期待后续 OCR raster 路由事件。 |
| `context-prompt-policy.test.mjs` | 1 | 旧 redaction 顺序拒绝数组，worker envelope 缺少 messages，严格绑定校验失败。 |
| `research-index-text.test.mjs`、`research-paper-card-versions.test.mjs` | 2 | fixture 期待 `roc-paper-cl100k-2`，现有实现已为 `-3`。 |
| `research-ovis-project-index.test.mjs` | 3 | `research_index_parser_changed`；fixture identity 与 tier 解析不一致。 |
| `research-pdf-caption-link.test.mjs` | 1 | 视觉 chunk 检索断言失败；仅完成既存性核验。 |
| `research-pdf-table-publication.test.mjs` | 1 | 原始工件读取触发 `research_document_coordinate_artifact_mismatch`。 |
| `research-review-tools.test.mjs`、`run-usage-observer.test.mjs` | 3 | 与 context-policy 相同的数组 redaction 问题，投影丢失 `reviewLinks` / `messages`。 |
| `ui-audit.test.mjs` | 2 | 审计脚本与登记 hash 不一致；测试仍期待当前 WARNING 规则以错误码退出。 |

对应证据位于 `.artifacts/mac-performance-2026-12-01/`：`unit-suite-summary.json`、`unit-failure-context-head.json`、`unit-failure-audit.json`、`unit-table-audit.json`、`unit-redaction-head-isolation.json`、`unit-ui-audit-head-isolation.json` 及其引用日志。完整套件结论不能写为全绿。

Renderer 全量运行中，`review-dedup-inspector.test.mjs` 的清理钩子抛错，跳过 `app.close()` 并阻塞后续文件。保留断言输出后，仅终止该测试创建的精确 Electron 实例，使 Node 完成该文件并继续；干预记录在 `renderer-suite-interventions.log`。这次完整套件运行需要人工清理，不能宣称自然退出通过。

Renderer 对照副本保留任务开始时已有的界面与测试修改，仅将本轮 11 个生产文件恢复到基线 HEAD；测试从隔离源码重新构建 fixture，使用相同依赖、独立临时目录，不改变当前 `dist`。首次对照覆盖全部 74 个具名失败用例；依赖共享前态的文件保持完整顺序，再对异常差异补查。

| 原全量运行失败 | 数量 | 对照结果 |
| --- | ---: | --- |
| 相同首异常和项目堆栈 | 66 | 改动前源码复现；包含完整 Markdown 前态和两项模型 popover 的复跑。 |
| `review-dedup-inspector` 的 browser-closed 连锁失败 | 7 | 其中 6 项在改动前后复跑均通过；另 1 项在两边均变为同一取消按钮超时。原 browser-closed 现象未再复现，不能视为已修复。 |
| feedback receipt 过期用例 | 1 | 改动前后复跑均通过；原失败未再复现。 |
| `review-dedup-inspector` 清理钩子 | 1 | 复跑未再复现；保留原始失败及人工清理记录。 |

这些对照未发现本轮特有失败，也不证明非确定性问题已经消失。最终计数保存在 `renderer-attribution-summary.json`，逐项记录为 `renderer-attribution-details.json`；两者均位于 `.artifacts/mac-performance-2026-12-01/`。`renderer-before-comparison-manifest.json`、`renderer-followup-manifest.json` 和 `renderer-followups/before-desktop-repeat-command.json` 记录每次实际 argv、cwd 与日志。独立副本已清理，日志与截图已归档，机器可读数据保留最终归因摘要。

以下对照命令从仓库根目录运行，runner 在隔离副本或当前工作树中执行清单内的测试；隔离副本的 11 个源码 hash 与保留输入身份见 `renderer-before-metadata.json`。再次复现前需运行 `renderer-prepare-before.py` 重建并核对隔离副本。

```sh
python3 .artifacts/mac-performance-2026-12-01/renderer-compare-runner.py --run \
  > .artifacts/mac-performance-2026-12-01/renderer-before-comparison-runner.log 2>&1
python3 .artifacts/mac-performance-2026-12-01/renderer-comparison-analysis.py
python3 .artifacts/mac-performance-2026-12-01/renderer-followup-runner.py \
  > .artifacts/mac-performance-2026-12-01/renderer-followup-runner.log 2>&1
```

## 仍需独立测量的边界

本轮也检查了后台任务调度、Agent 初始化与分词资源。Wiki 任务恢复每秒检查一次，Paper Card、Scientific Extraction 和 Wiki Search 每 5 秒检查一次；这些调度承担隐藏窗口期间的任务恢复，不能直接套用前台视图的轮询停用规则。LangChain / DeepAgents 有多个静态入口，`knowledge-chunks.ts` 仍静态加载 cl100k 词表、按需创建 tokenizer。这些是后续 profile 候选，当前没有证据将其判定为严重 CPU 瓶颈或内存泄漏。

首次启动的 Nature 内置技能包约 30.056 MiB gzip / 38.198 MiB tar，当前安装器同时持有压缩与解压字节，形成至少约 68.254 MiB 的临时 buffer；安装版本未变时会跳过解压。后续可用受约束的流式解包缩短这段峰值，但必须保留路径、条目数、大小与原子安装校验。当前空闲样本的 external 自行下降，不能仅凭启动峰值判定泄漏。

本轮没有取得 Instruments footprint、IOSurface/GPU 分配、长时间运行、真实外部 OCR/模型重负载的前后证据。懒加载把首次使用初始化推迟至实际功能调用；生产 dist 的两次真实 PDF 自动导入分别为 1,782 / 454 ms，包含元数据提取与书目标准化，仅作运行证据，没有优化前对照，不能据此计算首个 PDF 的延迟变化。当前验证针对源码生产 dist，未重新打包或替换已有 `.app`。
