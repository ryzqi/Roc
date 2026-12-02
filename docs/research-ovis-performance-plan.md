# 完整解析的推理、并发与设备调度

文献库和项目索引可以共用一次正在进行的完整解析。同一份原件只需一次模型加载和一遍逐页生成，两个入口各有自己的产物与回执。处理不同文档时，Roc 根据设备状态决定是否让 CPU 准备或收尾与另一篇的 GPU 推理重叠。生产解码保留单 Worker 逐页执行。适用范围为支持完整后端的 Apple Silicon Mac（macOS 15 或更新版本）。[工具链](../src/main/plugins/research/toolchain.ts) · [隔离编排](../src/main/plugins/research/ovis-isolated-parser.ts)

## 双入口实机结果

在 M1 Pro、32 GiB 上，把同一篇 21 页 PDF 复制到两个授权目录，同时从文献库和项目索引的生产工具链入口请求完整解析。最终复测中，两个入口在 **320.80 秒**内都拿到结果，随后文献库独立采集用时 0.91 秒。项目也通过自身的产物采集校验。向量索引、Wiki 和 UI 使用各自的完成时刻。

| 同一份 PDF、相同模型和页段 | 历史同时请求 | 启用在途共享的实测 |
| --- | ---: | ---: |
| GPU 推理进程 / 模型加载次数 | 2 | 1 |
| 实际渲染及生成的页数 | 42 | 21 |
| 实际生成的 token（含 EOS） | 68,680 | 34,340 |

| 双入口独立验证 | 两边都拿到解析结果 | Worker 获准至退出 | Worker 模型加载 | 主进程领取租约与全量校验 |
| --- | ---: | ---: | ---: | ---: |
| 首轮在途共享 | 323.19 秒 | 312.89 秒 | 0.98 秒 | 4.00 秒 |
| 最终源码复测 | 320.80 秒 | 312.81 秒 | 0.90 秒 | 2.64 秒 |

两轮均只发生一次模型校验准入、一次 GPU 推理和一次跨入口等待。两个入口的清单与坐标快照相同，21 份逐页证据均与同一安装代次的历史输出相符，包括输入图像哈希、原始文本、完整 token 序列、结束原因及版面块。历史任务来自使用中的应用，两轮复测各用独立验证目录。可直接比较实际生成量，跨轮耗时受系统负载及计时边界影响。[实机验证](../tests/integration/research-ovis-shared-live.test.mjs)

## 21 页 PDF 的历史基线

2026-12-02 在 M1 Pro、32 GiB、macOS 27.2.1 上，只读观察正在运行的 Roc 发布包。源码基线为 `46822f6`。两个入口的来源哈希相同，21 张输入页图的 SHA-256 也逐页相同。下表取自历史文献库 Worker 的逐页指标和完成报告，以及应用记录两个入口耗时的 `research_processing_stage` 事件。样本是一篇 PDF，机器同时承担日常负载。

| 测量边界 | 观测值 |
| --- | ---: |
| 文献库 `document_parse`，含模型校验、准备、推理、重建与采集 | 453.53 秒 |
| Worker 内严格加载模型与处理器，等 GPU 同步 | 1.01 秒 |
| 21 页推理合计，含视觉处理、提示词预填充和逐 token 解码 | 430.85 秒，占文献库解析的 95.0% |
| 单页推理中位数 / P95，P95 取最近秩 | 20.93 / 29.92 秒 |
| 生成量、页段有效吞吐 | 34,340 个输出 token，79.7 token/秒 |
| 单页 MLX 分配峰值 / 受监督进程组采样 RSS 峰值 | 2.24 / 1.57 GiB |
| 同时到达的项目索引任务等待 GPU 准入 | 438.21 秒 |
| 同一份 PDF 的项目索引 `document_parse`，含上述等待 | 849.91 秒 |

项目索引在获准使用 GPU 后重新生成了全部 21 页。两份完成清单中的来源、模型和页段一致，逐页核对的实际图像哈希、原始输出字节、token ID、结束原因及版面块也全部一致。同日上午，同一来源的另一对解析记录分别为 325.33 和 633.86 秒，后者包含 311.69 秒准入等待。合并请求可以省去第二次整篇生成，两方仍需等首份结果完成。表内 1.01 秒只覆盖模型与处理器加载，安装校验、Python 导入和 Metal 首次执行另有开销。两种内存指标口径不同。

## 模型加载与产物交付

- **谁能共享。** 两个入口先在各自授权根目录校验原件 SHA-256。来源哈希、文件扩展名、规范化页选择、当前模型和脚本身份（含提示词与安装收据）全部相符，才能加入同一工具链实例上的在途任务。整篇或各页段分别匹配，显式强制重解析走独立任务。最后一位订阅者离开后回收私有工作目录。跨次启动的命中仍走各业务原有的缓存。[共享实现](../src/main/plugins/research/ovis-shared-parse.ts)
- **加载几次。** 合并前仅通过轻量状态读取当前代次。生产者独占一份工作副本，领取安装租约并在主进程全量校验文件，随后由受监督的 Python 再独立验证，加载一次 8-bit 语言权重和 BF16 视觉权重，处理全部选中页。本机安装包含 16,591 项、约 1.74 GB。校验、加载和 GPU 排队分别计时。新版脚本可接收同一 Python 进程已经完成的校验结果。已有安装继续使用自己收据绑定的脚本。[安装生命周期](research-ovis-lifecycle.md)
- **谁拥有结果。** 每个订阅者有独立目录。交付时复核其原件、目录身份和结构化结果的哈希，最后发布完成清单。支持文件克隆的卷可通过写时复制交付。文献库和项目分别校验、采集并发布自己的业务数据。单方取消只解除其订阅，最后一方取消会等待子进程退出。[解析回执](../src/main/plugins/research/document-result-receipt.ts) · [产物合同](research-ovis-source-contract.md)

主进程全量校验的主要开销来自大量小文件。已安装代次的 14,556 个普通文件中，13,768 个不超过 64 KiB。新版每次检查复用一个 1 MiB 缓冲区，逐文件计算完整 SHA-256，核对打开的文件与路径的身份、大小、权限及修改记录。收据直接从已经计算 SHA-256 的字节解析。现有安装可直接使用此优化。[校验实现](../src/main/plugins/research/ovis-model-store.ts)

在同一台 M1 Pro、Electron 45.5.0 / Node 24.22.3 上，两版各预热一次，再按 ABBA、BAAB 顺序交替检查同一安装。每版四次的中位耗时为 **3.057 → 2.106 秒**，每次校验节省 **0.951 秒（31.1%）**。旧版范围为 3.023–3.065 秒，新版为 2.094–2.158 秒。进程 CPU 时间中位数从 5.093 降到 2.171 秒。十次检查的模型身份、路径、16,591 项及 1,737,793,431 字节计数相符。该实验使用热文件缓存，计时在模型加载和 PDF 推理之前结束。[模型校验 A/B 复现命令](../evaluation/ovis-worker/README.md#full-installation-verification)

## 不同机器如何调度

| 实际运行条件 | 调度结果 |
| --- | --- |
| 窗口可见，主进程 RSS 在预算内，统一内存至少 16 GiB、可用逻辑核数至少 4，一分钟系统负载低于核数的 75%，外接电源、热状态正常且系统 VM 压力正常 | 最多两篇独立文档进入准备、推理、收尾流程。两篇的 CPU / GPU 阶段可以重叠，GPU 同时只运行一个推理任务。 |
| 使用电池、窗口隐藏、内存或温度压力升高、CPU 忙，或系统探测失败 | 新准入收缩到一篇，已启动的工作可以完成。等待中的任务支持取消，前台任务可优先获得槽位。 |
| 机器没有受支持的完整后端 | 完整解析沿用平台和安装检查。轻量档使用自身的解析路径。 |

有 Ovis 工作时，主进程随窗口状态、供电或温度变化重新评估，常规采样间隔为 30 秒。主进程 RSS 预算取 2 GiB 和物理内存八分之一中的较小值，降至预算的 75% 后才从压力状态恢复。16 GiB 是按一个最多 6 GiB 的推理进程组和一个最多 4 GiB 的原生阶段预留余量的初始门槛。两篇的上限同时限制等待 GPU 的已渲染文档数。真实沙箱子进程测试覆盖了重叠执行和收缩后的排队。各款芯片的长期吞吐和阈值仍需跨机实测。[容量探测](../src/main/services/ovis-host-capacity.ts) · [资源协调器](../src/main/services/deep-agent/tool-resource-coordinator.ts) · [并发回归](../tests/integration/research-ovis-admission.test.mjs)

## 两篇不同 PDF 的实机吞吐

在接电的 10 核 M1 Pro、32 GiB 上同时提交两份固定的单页 PDF，一份短文本、一份密集文本。用同一版 Roc 切换串行与阶段重叠，四轮按下表顺序执行，后两轮反转文档的提交顺序。计时从两份请求提交到各自采集完成。运行期间系统 VM 压力正常，各轮起止的一分钟负载为 2.71–3.63。[对照入口](../tests/integration/research-ovis-multidoc-live.test.mjs)

| 轮次与调度 | 首篇完成 | 两篇全部完成 | 跨文档原生阶段与 GPU 重叠 |
| --- | ---: | ---: | ---: |
| 1 · 串行 | 19.980 秒 | 36.553 秒 | 0 秒 |
| 2 · 重叠 | 18.260 秒 | 33.894 秒 | 0.735 秒 |
| 3 · 重叠，反序 | 18.133 秒 | 33.088 秒 | 0.677 秒 |
| 4 · 串行，反序 | 19.241 秒 | 35.991 秒 | 0 秒 |

两篇全部完成的平均耗时从 **36.272 降至 33.491 秒**，节省 **7.67%**。按每对两篇折算，吞吐从 **3.308 升至 3.583 篇/分钟（+8.30%）**。首篇平均从 19.611 降至 18.197 秒。重叠计时只统计原生子进程和另一个文档的 GPU 租约同时持有的时间，整对耗时还包含主进程模型校验、交付及采集。

每轮有两个独立的 GPU 推理进程，最多同时持有一个 GPU 槽位。短文各轮均生成 123 个 token，密集文均为 438 个，末尾均为 EOS 248046。每篇的原始输出、所有 token、页面和裁图哈希、块与引用坐标、结构化内容及模型身份在四轮间逐项相同。每轮也复核了该轮清单和产物之间的哈希绑定。样本覆盖这一台机器与这两种单页输入。

实测还发现两个偶发的写入监控误报，分别来自原生收尾删除临时目录和 Metal 编译器短暂持有缓存索引锁。监控现在核对目录身份、文件预算及锁的释放情况，回归覆盖这两种正常的生命周期。[监控实现](../src/main/plugins/research/process-runner.ts) · [回归](../tests/unit/process-write-scan-parity.test.mjs)

## 单篇推理实测

M1 Pro、32 GiB，MLX 0.32.5、mlx-vlm 0.8.1。实验比较固定短文本页和密集表格页，逐页检查原始 UTF-8、完整 token ID（含 EOS）及坐标。下列结果只适用于相应夹具与本机负载。

| 候选 | 观测 | 生产选择 |
| --- | --- | --- |
| 单行底层 greedy 解码，关闭 logprobs | 两页输出相同。热解码约 91 token/秒，现有生成器约 105 token/秒 | 保留现有单页生成器 |
| 双页解码，混合尺寸 / 相同尺寸 | 两种页形都使密集页的第 15 个 token 从 ID 16 变为 15，标题框从 `[41,48,543,86]` 变为 `[40,48,546,87]`。同尺寸热页对 6.494 → 6.094 秒，首发短页 2.398 → 3.804 秒，MLX 峰值 2.12 → 2.24 GiB | 保留单页生成和原坐标 |
| 合并原始输出刷新 | 4 页的刷新次数从 1,226 降至 122，实测用时 17.313 → 17.361 秒 | 继续及时写出已生成的文本，供取消后诊断 |

2026-12-02 两页真实模型探针记录到首 token 约 6.15 / 1.39 秒，后续解码约 98 / 99 token/秒。新版逐页 `ocr_inference` 记录 Python 时钟下的首 token、后续解码、输入和输出 token 数，以及 MLX 与进程 RSS 峰值。`backendPromptSeconds` 包含视觉编码、提示词前向及首 token。`ovis_document_admission_wait` 测整篇准入，`ovis_model_verify` 测主进程领取并校验安装，`parse_admission_wait` 测推理进程排队，`ovis_shared_wait` 测加入已有运行后的等待。历史脚本可直接受益于共享与调度，逐页新指标来自使用新版解析脚本的安装代次。[实验方法与命令](../evaluation/ovis-worker/README.md#single-model-decode-comparison) · [追踪实现](../src/main/plugins/research/processing-trace.ts)

## 复现与验收

从仓库根目录执行。实机验证需要受支持的 Mac 和该机已准备好的模型。`ROC_OVIS_VERIFY_PDF` 指向验证用 PDF，`ROC_OVIS_VERIFY_MODELS` 指向含 `ovisocr3/` 的模型根目录。可选的 `ROC_OVIS_VERIFY_BASELINE` 指向同一原件、相同解析代次的历史 `output/`。测试在临时目录建立两个原件副本，用文献库和项目各自的工具链入口发起解析，采集两份结果，并对照逐页证据。原件和历史产物仅用作输入。

```sh
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test tests/integration/research-ovis-shared-live.test.mjs
```

在同一个模型根目录上可以复现不同文档的调度对照。该测试生成两份固定的单页 PDF，交替开启和关闭重叠，测量每篇采集完成的时刻、整对吞吐和实际持有的 GPU 槽位。两份文档每次都使用完整解析。

```sh
ROC_OVIS_VERIFY_MULTIDOC=1 ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron --test tests/integration/research-ovis-multidoc-live.test.mjs
```

已有安装继续使用其收据绑定的 Python 脚本。若需新版逐页推理指标，可在新版 Roc 的设置中移除并重新准备完整模型。跨入口共享、主进程校验加速和设备调度在新版应用中直接适用于已有安装。[安装生命周期](research-ovis-lifecycle.md)

从仓库根目录可复现构建、两组 Python 检查、主进程回归、沙箱集成和桌面启动检查。启动检查使用独立资料目录，截图写入新建的临时目录。

```sh
pnpm build
python3 -B -m unittest discover -s resources/ovis-ocr -p 'test_*.py'
python3 -I -B -m unittest discover -s evaluation/ovis-worker -p 'test_compare_decode.py'
node --test --test-concurrency=2 tests/unit/research-ovis*.test.mjs \
  tests/unit/research-process-admission.test.mjs tests/unit/resource-budget.test.mjs \
  tests/unit/research-processing-trace.test.mjs tests/unit/research-index-process-lifecycle.test.mjs \
  tests/unit/research-document-process-lifecycle.test.mjs tests/unit/research-document-auto-import.test.mjs \
  tests/unit/research-document-import-batch.test.mjs tests/unit/resource-background-jobs.test.mjs \
  tests/unit/mcp-session-lifetime.test.mjs tests/unit/embedding-request-timeout.test.mjs \
  tests/unit/process-write-scan-parity.test.mjs tests/unit/tool-resource-coordinator.test.mjs \
  tests/unit/research-index-release.test.mjs tests/unit/research-incremental-index.test.mjs \
  tests/unit/research-scientific-project-publication.test.mjs
node --test --test-concurrency=1 tests/integration/research-ovis-stages.test.mjs \
  tests/integration/research-ovis-admission.test.mjs tests/integration/research-metal-compiler.test.mjs
node --test --test-name-pattern='actual monitored process|CPU limit measures|resident threshold|normal leader exit|actual cancellation and timeout|cancelling during a large live output scan|real process admission|cancelling a queued' \
  tests/integration/research-process-resources.test.mjs
ROC_SMOKE_TARGET=dist ROC_SMOKE_ARTIFACT_DIR="$(mktemp -d /private/tmp/roc-ovis-smoke-artifacts.XXXXXXXX)" node scripts/smoke-electron.mjs
git diff --check
```

2026-12-02 的最终工作树通过 `pnpm build`、227 项相关 Node 单测、36 项 Python 单测、7 项阶段与 Metal 集成、8 项资源限额与取消集成、23 项桌面启动和交互检查，并通过 21 页双入口复测及两篇不同文档的四轮实机对照。全量进程故障注入套件另有一次尝试，在强制结束宿主的用例期间以 137 退出。

回归覆盖授权来源、页段和模型代次隔离、强制重解析、单方及末位取消、目录替换、进程退出异常、资源缩容、整篇产物验证和下游索引。复现解码候选可用仓库内两张合成页。[共享回归](../tests/unit/research-ovis-shared-parse.test.mjs) · [实机对照入口](../tests/integration/research-ovis-shared-live.test.mjs) · [解码夹具](../evaluation/ovis-worker/README.md#single-model-decode-comparison)
