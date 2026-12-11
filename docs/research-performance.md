# 科研性能测量

本页维护测量方法与解释范围。生产行为见各功能专题；检查选择见[开发指南](development.md)，科学质量评估见[评测指南](../evaluation/README.md)。

## 整体速度验收

在同一台 Apple Silicon Mac、同一电源模式和同一份隔离资料上，用相同工具链分别构建基线和候选。按用户路径逐项对比 P50/P95，分别报告，不把倍数相加或取最快项作为全局结论。

| 用户路径 | 从哪里开始、量到哪里 | 验证方法 |
| --- | --- | --- |
| 启动 | 进程启动到首次绘制、助手输入可交互；冷启动与重复启动分开 | `bench-macos-app.mjs` 的启动指标；测试夹具若跳过真实登录 shell，额外记录 Finder 正常启动 |
| 文献检索 | 输入已定的查询到第一屏渲染；翻页单独计时 | `bench-ui-workloads.mjs` 与 `bench-library-search.mjs`；前者看真实应用 IPC、滚动，后者单独覆盖冷查询/重复查询和精确游标 |
| 论文处理 | 相同 PDF 从提交到可读、可检索；分别测正文、OCR 和发布，不拿缓存命中替代首次解析 | `benchmark-pdf-document-parser.mjs` 与相应 OCR 模型夹具；核对块顺序、原文、页码和来源 |
| 助手 | 点击发送到首个可见增量以及完成；固定本地 SSE 与真实供应商分开报告 | `bench-ui-workloads.mjs` 的真实助手界面；本地计数用 `bench-local-core.mjs` 复核 |

典型路径至少五组顺序交错的前后样本，冷、热及失败重试分列；响应内容、检索排序、引用、权限和恢复行为是前置验收。外部等待要单列：如果不变的串行等待占完整操作的 5%，其余工作即使变成零，该操作也不可能超过 20 倍。未在目标 Mac 测得的字段标为未测。

## 测量入口

在仓库根目录运行，显式指定新的报告路径。部分脚本会覆盖同名文件，不能复用已有基线的输出路径。报告保存协议、源码摘要、环境及样本；比较前须核对这些条件。

检索规模、查询和阈值使用脚本直接读取的[性能协议](research-performance-protocol.json)。UX 动作与状态测量见[采样协议](ux-motion/benchmark-protocol.md)。原始报告保存到本次独立输出目录；旧结果不能代表当前构建通过。

| 范围 | 命令 | 测量边界 |
| --- | --- | --- |
| SQLite FTS / 精确向量检索 | `pnpm research:retrieval-bench <新报告.json>` | 隔离合成 chunk 与向量的吞吐，包含项目过滤；不测 embedding 质量 |
| 文献库搜索与翻页 | `node scripts/performance/bench-library-search.mjs <新报告.json> [基线提交]` | 真实 SQLite、200 条生产分页大小；首读、稳定快照的重复查询和拼音续页分开报告，每场景交替配对并校验完整结果；不测 IPC 或屏幕渲染 |
| 本地核心路径配对 | `node scripts/performance/bench-local-core.mjs <新报告.json> <基线提交>` | 论文阅读顺序和原生/OCR 融合、并发助手 token 计数、搜索模块冷载入；九组交替配对，含典型页及高密度页，不替代 macOS 端到端测量 |
| PDF 原生解析 / 页面代理复用 | `node scripts/benchmark-pdf-document-parser.mjs <新报告.json>` | 原生文本长文档、单页、取消与页面生命周期；缺模型路径不构成 OCR 吞吐测量 |
| 图谱邻域 | `pnpm research:graph-bench <新报告.json>` | 已记录关系与共享证据的邻域展开、分页；不测力导向布局 |
| 原生进程准入 | `pnpm research:admission-bench <新报告.json>` | macOS 原生探针的排队、容量、取消与清理；不测计算引擎吞吐 |
| 网络请求治理 | `pnpm research:network-bench <新报告.json>` | 注入响应下的缓存、退避、限流和取消；不访问真实服务 |
| 管理存储盘点 | `pnpm research:storage-bench <新报告.json>` | 隔离生成目录的扫描、计数及只读行为；不测真实用户库 |
| 上下文 token 计数 | `node scripts/performance/bench-context-counting.mjs <新报告.json> [基线提交]` | 默认基线 HEAD；同进程交替对比基线与工作区计数源码，使用真实分词器，覆盖 32/128/256/512 条重复历史、追加、修改、首次计数与字节估算；每场景 10 轮并断言输出一致 |
| 科学证据上下文组装 | `node scripts/performance/bench-scientific-context.mjs <新报告.json> [基线提交]` | 默认基线 HEAD；在真实隔离夹具的内存 IR 中增加 0/1,000/10,000/50,000 个合成段落，同进程交替对比组装源码，每规模 7 轮并断言完整结果一致 |
| Skill 文件预览 | `node scripts/performance/bench-skill-file-preview.mjs <新报告.json> [基线提交]` | 8/64 MiB 文本的默认 64 KiB 预览；每规模 5 对交替独立进程，验证完整返回值，记录实际读取量、耗时与读取边界的 RSS / ArrayBuffers |
| 文件名查询排序 | `node scripts/performance/bench-file-name-ranking.mjs <新报告.json> [基线提交]` | 真实隔离目录建立 20,000 项快照后，每场景 20 对交替查询；覆盖默认 20、稀疏命中、大结果窗、无命中和空查询，核对完整输出 |
| 数据库备份 / 恢复哈希 | `node scripts/performance/bench-database-backup-hashing.mjs <新报告.json> [基线提交]` | 256 MiB 合成文件，5 对交替独立进程；调用生产 SHA helper，验证完整摘要，记录缓冲区、RSS / ArrayBuffers、耗时与预定 timer 的等待 |
| 历史保留清理 | `node scripts/performance/bench-database-retention.mjs <基线提交> [归档 run 数] [样本对数]` | 相同内存 SQLite 夹具交替调用生产清理函数，核对删除计数和活动 run；不测冷盘、启动耗时或全应用内存 |
| macOS UI 启动与历史加载 | `node scripts/performance/bench-macos-app.mjs <新报告.json> --samples 5 --idle-minutes 0` | 0/1,000/10,000 条合成用户消息，各启动 5 次；1440×900 实际 CSS 视口；主壳、首次绘制、助手输入与历史就绪，进程内存、CDP JS heap/DOM |
| macOS 可见 / 隐藏长期空闲 | `ROC_PERF_IDLE_VISIBILITY=both node scripts/performance/bench-macos-app.mjs <新报告.json> --samples 5 --idle-minutes 30` | 先可见 30 分钟，再原生隐藏窗口 30 分钟；各采样 0/5/30 分钟，记录真实窗口状态、Renderer 转发状态、heap/DOM、进程内存与主进程 CPU |
| UI 大规模交互 | `node scripts/performance/bench-ui-workloads.mjs <新报告.json> --samples 5` | 已构建普通 production 应用独立运行 5 轮，每轮覆盖 7 场景；真实应用与 IPC：100 项目搜索；100/2,000/10,000 文献逐页加载后滚动；20 次画布切换；500/5,000 历史消息上接收本地 SSE 500/5,000 个流式增量 |
| UX 动作窗口 | `node scripts/performance/bench-ui-motion.mjs <新报告.json> --samples 5` | 普通 production 构建的抽屉、菜单、分栏拖动、项目重排和流式完成；RAF、输入反馈代理、主线程 trace、布局存储写入分别记录，协议见 [UX 采样](ux-motion/benchmark-protocol.md) |
| 持续 30 分钟流式 | `ROC_PERF_UI_WORKLOADS=1 ROC_PERF_STREAM_MINUTES=30 node scripts/performance/bench-macos-app.mjs <新报告.json> --samples 5 --idle-minutes 0` | 完成上述交互后，在 5,000 条种子历史所在会话持续接收真实本地 SSE；0/5/15/30 分钟各采样 3 秒，检查增量持续推进、Composer 草稿、窗口化消息、heap/DOM 与长任务 |
| PDF 连续翻页 | `ROC_PERF_PDF_PAGE_TURNS=200 node scripts/performance/bench-pdf-reader.mjs <新报告.json> --samples 5` | 固定 400 页真实 PDF，连续点击下一页 200 次；每次验证目标页、新 canvas 分配和栅格完成，随后沿用原有后台解析 / IPC 竞争测试 |
| 长流与可见 / 隐藏空闲各五轮 | `node scripts/performance/bench-repeated-workloads.mjs <新报告.json> --workload endurance --samples 5` | 严格串行重复整个底层脚本；每轮可见空闲 30 分钟、隐藏空闲 30 分钟、持续流式 30 分钟，各命名检查点取得 5 个独立进程样本 |
| PDF 连续翻页五轮 | `node scripts/performance/bench-repeated-workloads.mjs <新报告.json> --workload pdf --samples 5` | 每轮独立进程和资料根，固定 400 页 PDF 连续翻页 200 次；保留每轮完整报告，跨轮汇总整体耗时及各轮页内分位 |
| React 渲染热区 / Renderer IPC | `node scripts/performance/bench-react-profiler.mjs <新报告.json> --samples 5` | 专用 profiling 构建，完整 UI 大规模交互独立运行 5 轮；10 个静态 React 边界与 preload invoke 精确计数；不与普通构建的耗时混用 |

各脚本内的协议定义规模、样本数、分位数算法和阈值。SQLite 新连接只重置连接缓存，不清除操作系统缓存；少量 nearest-rank 样本中的 P95 可能就是最大值。进程 RSS 可能包含导入、数据生成及前序样本，数据库文件大小不等于瞬时 WAL 或 APFS 独占占用。

文件预览、文件名排序与数据库哈希的基线参数默认 `HEAD`，只替换对应生产模块的基线源码，两组都使用当前依赖与其他模块。预览保留前 `min(文件大小, max(maxBytes, 4096))` 字节，默认 `maxBytes` 为 64 KiB；4096 字节用于二进制检测，图片沿用完整 base64 返回合同。文件名查询在小结果窗保留最佳候选，保持 basename 优先、路径长度、localeCompare 和稳定相等次序；快照本身仍最多保留 20,000 项。数据库哈希逐次复用 1 MiB 缓冲区并在成功 / 失败时关闭文件；恢复仍先按 manifest 顺序完成全部校验，再创建 staging 和移动原数据。缓冲区上限不等于整个进程的内存上限。

上述三个基准使用预写文件与暖文件系统缓存，未测冷盘、整个应用的端到端吞吐、安装体积或用户满意度。读取边界的内存观察有采样开销，RSS 与 ArrayBuffers 不可相加。每个命令都要求新的报告路径，保留原始样本、源码与依赖锁身份及输出一致性，不能用单个组件的倍数代替整体提升。

上下文计数基准包含消息序列化和缓存查询，预热模型分词器后计时；首次计数场景每轮创建新 counter，其余场景复用 counter。只从基线提交读取 `context-capacity.ts`，两组使用当前依赖。报告保留每轮 token 总量、耗时、源码摘要和 P50 加速比。512 条场景可能超过模型窗口，代表压缩前检查；结果不代表网络请求、模型推理或整个应用的加速。缓存最多保留 8 MiB UTF-8 文本、1,024 项，单项不超过 128 KiB；超出限制仍可能重新分词，文本预算不等于进程内存上限。

科学证据上下文基准计时公共 `assembleScientificContext` 调用，包含候选校验、内容策略、来源信息、预算、token 计数和结果校验。表格两侧的合成段落交替具有实验条件、局限和结果角色；大规模场景用于压力测试，不代表真实论文分布。夹具构建、源码编译、解析、索引、快照文件校验、检索、图片解码与模型调用不在计时内。只从基线提交读取 `scientific-context-assembler.ts`，两组使用当前依赖；每规模先预热一次，报告保留原始样本、完整结果摘要和 P50 比值，不能外推整个应用的加速。

PDF 原生提取事件、解析发布和 Electron 首次绘制是不同计时边界。解析版本以[运行时合同](../resources/research-runtime/README.md)为准。扫描件、混合 PDF、真实模型缓存与阅读器帧率需要各自的样本和运行。

解析 trace 的 `parse_admission_wait.activeDurationMs` 记录进程准入等待，`pdf_page_render` 记录逐页渲染与 PNG 写入，`pdf_page_routes` 的输入和输出计数分别是已处理总页数和 OCR 页数。`ocr_model_init` 记录 PaddleOCR 服务初始化，`ocr_session_create` 按页汇总 ONNX session 创建次数与活动时间。`embedding_wait` 和 `embedding_request` 分别记录等待请求槽和调用 provider 的耗时。索引生成最多预取下一批完整输入，服务最多同时执行两次 Embedding 请求，超长文本的分片仍按顺序处理。

已准备 compact 模型时，可运行 `node scripts/benchmark-pdf-document-parser.mjs <新报告.json> --ocr-models-root <模型目录>`，比较分阶段释放和单文档内复用的 CPU 解析。夹具包含三页扫描文本和版面，每组运行三次独立进程，记录 session 创建、耗时和进程峰值 RSS，并核对两组解析结果的哈希。复用策略仅在此对照入口启用。生产启用前需在 Apple Silicon 上核对长扫描件、混合 PDF、内存上限和取消后的资源回收。

UI 基线先执行 `pnpm build`，随后串行量测，期间不并行运行 Electron 回归或构建。两个 UI 基准默认只保留 JSON 与 Markdown 报告；隔离数据根、数据库、诊断截图与 HTML 在结束时清理。需要检查失败现场时显式设 `ROC_PERF_KEEP_ARTIFACTS=1`，诊断目录会写入报告，复核后由执行者清理。报告保留构建 manifest 与脚本摘要；`trackedDirty` 必须连同具体变更范围解释。新 profile 不代表冷磁盘；助手首次懒加载就绪不等于热输入到绘制延迟。CDP heap/DOM 为采样点瞬时值，挂载消息只计用户/助手消息行，不能将总 DOM、控件或状态计数当消息数。`--idle-minutes 0` 不测长期空闲。

普通 UI、React Profiler 与重复工作负载的上层入口统一清除继承的 `ROC_PERF_*`、`ELECTRON_RENDERER_URL` 和 `ELECTRON_RUN_AS_NODE`，再显式指定本轮模式、构建目录及清理策略，防止工作站开发服务或上一轮选项改变实际被测对象。需要自选原始 trace 等选项时，使用相应底层入口。子报告读取采用共同的容错路径：缺失报告保留 null；截断或无效 JSON 保留解析错误及原始内容，不因再次解析失败跳过最终失败状态保存。

上述正式入口使用的 macOS 应用、PDF Reader 及配对启动脚本统一限制启动至界面就绪为 30 秒、正常关闭为 15 秒。启动预算包括首次窗口、Main 初始化观察器和 Renderer 就绪，不改变原始启动计时起止点，也不覆盖长期空闲或流式工作负载。关闭超时或失败只终止本次 Playwright 返回的进程，等待其退出后再清理资料根；不枚举或终止其他 Electron 进程。失败报告保留已采样场景、场景名、`startup` / `close` / `workload` 阶段及清理异常，JSON 和 Markdown 均标记 `failed`；成功状态须在正常关闭后才能写入。回归入口为 `node --test tests/unit/performance-electron-lifecycle.test.mjs`，使用真实 Node 子进程模拟挂住和旁路进程，不能替代真实 Electron 预检。

`ROC_PERF_IDLE_VISIBILITY` 可选 `visible`、`hidden`、`both`，默认 `hidden` 兼容已有协议。`both` 总计观察两段独立空闲时长。空闲期间不启用 tracing 或 RAF 循环；每个检查点同时验证原生窗口可见性与 Renderer 收到的 hidden 状态。`mainCpuOneCorePercent` 为 `process.cpuUsage()` 差值 / 墙钟时长，100% 表示占满一个逻辑核；它不除以逻辑核数，也不等同 Electron 各进程自己的采样区间 CPU 百分比。检查点能证明采样状态，不能证明两个点之间没有任何活动。

大规模交互与连续 PDF 翻页使用短窗口 CDP `devtools.timeline,toplevel,blink.user_timing` trace。报告保留事件总数、Renderer 主线程标识、顶层任务总耗时、≥50ms 长任务数量/耗时、Layout/Paint 各自的嵌套耗时，以及 RAF 间隔分位和输入事件到第二次 RAF 的代理延迟。Layout/Paint 不再累加进顶层 busy 时间，避免重复计量。RAF 频率不是合成器 FPS，第二次 RAF 是绘制机会代理，不能当作显示器呈现延迟；tracing/RAF 观察器本身有开销。默认只保留上述摘要；显式设置 `ROC_PERF_RAW_TRACE_DIR=<本次临时目录>` 可输出完整 Chrome trace JSON，使用独占创建防止覆盖已有 trace，复核后删除该临时目录。

列表样本通过真实搜索和“加载更多”取得全部页面，再验证末条与窗口化 DOM。流式样本将 500/5,000 条持久化用户消息与 500/5,000 个本地受控 SSE 增量分开记录，并在流式期间编辑真实 Composer；它不代表 500/5,000 次模型 run、真实远端吞吐或持续 30 分钟流式。底层 `bench-macos-app.mjs` 的 `--samples` 仅控制独立启动次数，其大规模交互和持续流式在一次脚本调用中各执行一次；连续 PDF 翻页也在对应底层脚本中执行一次。普通 `bench-ui-workloads.mjs --samples 5` 为每轮重新启动底层脚本，取得 7 个交互场景各 5 个独立样本；使用已有 `dist`，不构建、不启用 profiling、不执行长期空闲或持续流式。每轮隔离用户资料与中间 JSON/Markdown 自动清理，最终报告保留全部原始子报告和跨轮 P50/P95。汇总不把轮内 20 次切换当 20 轮；RAF/输入分位列是各轮分位值的统计，不是合并事件分布，缺少输入样本保留 null 和缺失次数，不补零。源码、构建、协议、fixture、主机或场景覆盖变化时拒绝合并。

持续流式须显式设 `ROC_PERF_STREAM_MINUTES=30`，并同时启用 `ROC_PERF_UI_WORKLOADS=1`；可设 `1` 先验证流程，`0`（默认）不运行。该场景沿用已经跑过一轮短流的 5,000 条历史会话，种子历史数与先前短流次数分别记录。Provider 通过实际 HTTP SSE 每 360ms 发送一块，生产模型适配、IPC 与 Renderer 正常处理；末个检查点后预留 15 秒余量，并验证首尾文本增量的实际间隔至少达到请求时长、同一 run 正常完成及末块已渲染。不能用提前完成后等到 30 分钟替代持续流式。0/5/15/30 分钟各启用约 3 秒 tracing/RAF，窗外仅每分钟读取有界的事件计数与最新接收时间，确认流未停止；不全程积累事件正文或 trace。失败时主动断开此隔离 Provider 的活连接，清理等待定时器与临时资料根。工程脚本存在不等于当前版本实测通过；只有保存的正式报告可以支持对应运行结论。

正式收集长流、可见空闲、隐藏空闲或连续翻页的 5 个独立样本，使用 `bench-repeated-workloads.mjs`；其 `--samples` 默认 5，控制完整子进程轮数。该入口要求已有普通 `dist`，拒绝 profiling 构建标记，不构建应用；清除继承的 profiling、原始 trace、PDF 参考版本和成对对比选项，并强制清理模式。每轮底层 `--samples 1`，等待子进程及其输出关闭后才开始下一轮，不与其他 Electron 检查或构建并行。`endurance` 保留原场景顺序：空项目资料根可见 30 分钟后隐藏 30 分钟，随后在另一隔离资料根执行 UI 场景及 30 分钟流式；它不是同一会话连续运行 90 分钟。五轮至少需要 7.5 小时，再加启动、交互、结束验证与清理时间；`--samples 1` 仍执行完整时长。`pdf` 每轮沿用既有打开 / 关闭、200 次连续翻页、后台解析与 IPC 竞争流程。

重复入口按相同命名检查点分别汇总跨轮 P50/P95；不混合 0/5/15/30 分钟，也不把一轮 200 页当作 200 个独立样本。页内栅格耗时 P95、RAF / 输入 / 事件循环分位是先在每轮取得数值，再比较这些数值，不代表合并后的事件分布。空闲起点没有 CPU 差分区间，保持 null 和缺失计数。源码、构建、fixture、协议、主机或场景覆盖不一致，或流式终态、持续时长、空闲可见性、页码序列缺失时，不接受该轮进入汇总。最终 JSON 的 `runs` 嵌入每轮原报告；失败立即停止后续轮次，明确记录 `failed` / `not_run`、退出状态、可用的部分报告和有界 stderr。JSON 与 Markdown 都显示整体状态及完成轮数；已有成功样本可保留汇总，但不足 5 轮不构成五轮验收。子报告 JSON/Markdown 在 `finally` 清理，资料根仍由底层脚本清理，正式报告保留。

长流和空闲检查点另记录 `rendererProcessCount`、`rendererAppMetricsCpuPercentSum` 与 `rendererWorkingSetBytesSum`，按 `app.getAppMetrics()` 的 `type: Tab` 筛选 Renderer 并求和。CPU 保留 Electron 原 `cpuPercent` 的采样区间与比例，不把它解释为主进程 `mainCpuOneCorePercent`，也不额外声称已按单核归一化。缺少 Tab 进程时，计数为 0，CPU 与工作集为 null 并计入缺失样本，不写成零占用；工作集仍可能包含共享页。

React 专用入口要求已有普通 `pnpm build` 产物。它以 `electron.profiling.config.ts` 在仓库根的临时 `.roc-profile-*` 目录构建，将 `react-dom/client` 精确映射到 `react-dom/profiling`，并在构建时为 root、shell、canvas、sidebar、assistant、transcript、composer、library、reader、graph 注入稳定的 Profiler 包装。构建证明校验实际进入 bundle 的 profiling reconciler、全部边界，以及普通 dist 的摘要前后一致且没有 profiling API；普通配置和组件源码不包含这些观察器。临时构建、每轮中间报告及隔离用户资料在结束时清理，正式 JSON/Markdown 保留源码与构建摘要、各轮样本和汇总。跨轮汇总拒绝源码、依赖锁、构建、协议、fixture 或主机变化，以及失败、不完整和非 profiling 的子报告。普通 UI、Profiler 与重复工作负载的 Markdown 均在测量表之前显示整体状态、完成轮数和失败原因，失败轮次从 1 开始；保留的部分汇总不能充当完整五轮验收。`--samples 1` 只用于预检，不能充当 5 次样本。

`actualRenderMs` 来自 React `Profiler.onRender` 的 `actualDuration`，是子树包含式渲染耗时，不是 commit 阶段耗时；嵌套边界不能相加。`commits` 是该边界收到的回调次数，`baseDuration` 是 React 估计值。每个边界只保留最慢 8 次数值诊断，不能据此计算所有 commit 的 p95；报告 P50/P95 基于各独立运行的总渲染耗时和次数。Renderer IPC 通过专用 preload 统计窗口内每次 `invoke` 开始，按 channel 保留调用数、完成/拒绝数、应用层失败数、未决数及已完成往返耗时；不读取消息正文、不估算字节，不包含主进程事件和回调推送。主进程已有的 500 条环形采样不能代替这一完整窗口计数。专用 reconciler、边界和计数器均有测量开销，因此 profiling 报告仅用于定位热区与重复调用，不替代普通生产构建的性能验收。

`research.getStorageUsage({projectId})` 只盘点配置的受管目录。逻辑字节、按 inode 去重的分配块、索引 payload 与数据库分配各有含义；缺失目录和读取错误必须保留。盘点结果不授予删除权限，合同见[执行资源](research-execution-resources.md)。

## 提示缓存与工具选择

运行 [本地基准脚本](../scripts/benchmark-prompt-cache-pipeline.mjs)：`node scripts/benchmark-prompt-cache-pipeline.mjs`。脚本用合成工具目录和注入的 Embedding 延迟测量普通选工具耗时、向量请求次数及模型可见数量，并测量显式搜索请求数和流式用量更新开销，校验最终计数。脚本只测当前代码并输出到 stdout；做前后对照须在两份代码上运行相同夹具、依赖与配置。

真实供应商冷／暖对照需固定账号、模型、任务、权限和路由，分开记录实际命中 token、首次可见增量（TTFT）、总耗时、输出质量与供应商账单；缓存未上报不补零。工具载入大小按 UTF-8 schema/JSON 字节记录，不与 token 或账单直接换算。工作原理见 [Agent harness](agent-harness.md#提示缓存成本与速度)。

## PDF 到 Wiki 的本地基准

以下命令从仓库根目录执行，仅向 stdout 输出报告；基线参数使用已核对的 Git 提交。比较前核对报告中的源码身份、运行环境和输出一致性，不将本地组件开销外推为远端模型或完整 OCR 的端到端吞吐。

| 范围 | 命令 | 测量边界 |
| --- | --- | --- |
| PDF 下载与发布 | `node scripts/performance/bench-pdf-download.mjs --samples 5 --baseline <基线提交>` | 注入网络响应，实际执行本地写盘、SHA、发布与 fsync；区分首次发布和同内容复用 |
| 原件完整校验 | `node scripts/performance/bench-research-file-inspection.mjs` | 独立进程比较整文件读取与流式校验，记录相同文件系统缓存条件下的耗时和内存采样 |
| 科学分块 | `node scripts/performance/bench-scientific-chunks.mjs <基线提交>` | 固定表格、合并单元格与 Unicode 样本，核对完整 chunk 输出并测量暖进程成本 |
| Embedding 与 Wiki 装配 | `node --expose-gc scripts/performance/bench-embedding-wiki.mjs <基线提交>` | 首次 Embedding 请求前处理和 Wiki 上下文预算拟合；不测真实 provider 延迟或模型回答质量 |

脚本在结束时清理自己创建的 fixture。`external`、heap 和 RSS 是不同指标，不能相加，也不能当作整个 Electron/Metal 的统一内存占用。协议、源码、依赖、样本或运行条件不匹配时，应说明比较限制，不改写旧报告或放宽比较器。

生产解析的隔离、解码预算及发布交接见[PDF 解析与 Paper IR](scientific-rag/parsing.md#隔离执行与发布交接)，进程准入与监测阈值见[执行资源治理](research-execution-resources.md)。原始 PDF、已发布解析证据、IR、索引代次和 Wiki 修订属于正式数据；不能按 `middle`、`runs` 等名字清理。运行产物的清理边界见[开发指南](development.md#运行产物)。

## 冻结向量检索回归

```sh
pnpm evaluation:frozen-retrieval:check \
  --corpus tests/fixtures/local-retrieval-quality-context-role-v2.json \
  --output-root .artifacts/frozen-retrieval
```

`--corpus` 必填，`--output-root` 是新 run 目录的父目录，默认 `evaluation/runs/`。[适配器](../evaluation/adapters/frozen-retrieval/index.mjs)在隔离内存库中使用生产 schema、FTS、sqlite-vec 和 RRF，读取捕获的向量；统一 CLI 封存 manifest、journal、trial audit 和 summary。它不执行 ingestion、embedding 生成或建索引质量评估。

Contract 2 要求来源/chunk 与实际上下文 embedding 输入哈希、向量 provenance、producer/reviewer/split，以及每种策略全部范围内 chunk 的 0–3 相关性标签。输入漂移、无效身份或缺失标签在评分前失败；输入变化须另建版本化 fixture，真实模型向量需要重新嵌入。

仓库的 [context-role fixture](../tests/fixtures/local-retrieval-quality-context-role-v2.json) 使用合成向量，只验证工程排序。Recall@20、nDCG@10、证据链覆盖和无答案问题的非空检索分别报告；证据链覆盖不能证明推理正确，非空检索也不是回答拒答率。完整科学质量需要独立人工审查的数据和真实模型运行。

## 工作台生命周期

消息事件窗口、终态交接缓存、滚动跟随及回归入口统一见[消息交接与滚动](research-workbench.md#消息交接与滚动)；组件保留、草稿保护与隐藏资源释放见[画布宿主保留预算](research-workbench.md#画布宿主保留预算)。生命周期计数只能证明保留与释放行为，不能代替持续流式测量或内存报告。
