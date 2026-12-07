# 科研实验运行

本文统一说明文件与 Notebook 实验的运行、发布、指标审核、比较及外部实验回流。环境安装与身份核验见[Python 环境](research-python-environment.md)，进程和设备边界见[执行资源治理](research-execution-resources.md)。

## 运行与发布

新实验支持 TypeScript 和 Python。Python 使用主进程通过固定 uv 准备的独立 CPython 3.14 项目环境，可运行 `.py` 文件或冻结 Notebook 的受限单元子集；完整合同见[Python 环境与运行](research-python-environment.md)及[Notebook 导入与执行](#notebook-导入与执行合同)。`startExperiment` 选择引擎与源；TypeScript 未提供 `expectedEnvironmentHash` 时，主进程先检查运行时；Python 必须提供已检查的环境哈希、环境回执、`sourceVersion: 1` 和 seed。Agent 可传入环境摘要以固定重放。每次新运行使用新的 `requestId`，相同请求重发返回已有运行。

TypeScript 使用 `{ engine: "typescript", runtime: { kind: "bundled-node" } }`，源文件扩展名为 `.mts`，`sourceVersion` 为 `1`。Electron 内置 Node 直接剥离 TypeScript 类型，不运行额外转译器。模块必须导出 `async function run(context)`，并以 `undefined` 结束；需要保留的结果通过 `context.files` 写入输出目录。源文件及 `inputPaths` 会先复制到只读快照中。

`context` 提供冻结的 `parameters`、声明过的 `inputPaths`、取消信号 `signal`，以及以下文件和统计接口：

- `files.readText(path)`、`files.readCsv(path, { delimiter? })`
- `files.writeText(path, text)`、`files.writeCsv(path, rows, { columns? })`
- `statistics.mean`、`median`、`quantile`、`variance`、`standardDeviation`、`sampleCorrelation`、`linearRegression`

```ts
export async function run(context: {
  parameters: Readonly<Record<string, string>>;
  files: {
    readCsv(path: string, options?: { delimiter?: string }): Promise<Record<string, string>[]>;
    writeText(path: string, text: string): Promise<void>;
  };
  statistics: { mean(values: number[]): number };
}) {
  const rows = await context.files.readCsv("results.csv");
  const values = rows.map((row) => Number(row.value)).filter(Number.isFinite);
  await context.files.writeText("summary.txt", String(context.statistics.mean(values)));
}
```

TypeScript 源码使用 Node 支持的可擦除类型语法；运行时不安装项目包。文件接口只读取快照中声明的路径，单文件最多 64 MiB、每次总输入最多 256 MiB、CSV 最多 100,000 行。输出单文件最多 64 MiB、总量最多 128 MiB、最多 1,000 个文件。Node 权限模型和 macOS 沙箱限制读取、写入、进程启动及网络；当前启动合同固定 `network: "disabled"`，不授予网络访问。任务同时受超时与取消控制。

Python 环境身份包含实际解释器、包元数据、三个项目声明/锁文件及声明代码树的完整字节和链接摘要，运行结束时再次校验。环境读租约覆盖输入冻结到最终复核；准备必须等待同一真实工作目录的读租约释放。读取范围与审计文件见[执行资源治理](research-execution-resources.md)。

文件源码路径（Python 为 `source.path`，TypeScript 为 `sourcePath`）和 `inputPaths` 均为项目内相对路径。项目外文件、符号链接和路径越界会失败；原项目中的输入保持只读。Python 的脚本参数进入 `sys.argv`；TypeScript 参数通过 `context.parameters` 提供。输出写入本次输出/临时目录，标准输出和错误单独保存。

成功运行的持久记录保存输入/输出哈希清单、环境、日志和可检索的文本结果。`readExperimentFile` 读取已登记文件（预览上限 4 MiB）；资源 URL 按运行、文件与内容哈希核验。来源内容变化会拒绝读取。证据可以通过 `getEvidenceExperimentSource` 回到对应实验文件。

`publishExperiment` 从已提交的运行记录生成并校验 JSON 清单，再关联实验阶段的流程工件及 provenance；需要项目处于可编辑的实验阶段。取消会等待进程退出并保存日志，应用关闭或重启恢复时将未完成运行标记为 interrupted。中断运行不自动重复执行，重新运行须使用新 `requestId`，并重新校验环境与当前输入。

阶段 Agent 的写工具绑定当前项目和实际 owner，脚本修改须传 `expectedHash`。取消/替换阶段后拒绝迟到写入及发布；阶段输出必须关联本次运行链真实发布工件，元数据不能代替执行。失败记录保留，重试接续来源；完整所有权合同见 [ADR 0028](adr/0028-execution-task-ownership.md)。

实验域没有独立阶段页面（[ADR 0022](adr/0022-single-frontend-after-cutover.md)）：对话代理调用 `research.experiment.startOwned` / `publishOwned`，日志、来源和指标审核在[工件检查器](research-artifact-inspector.md)展示。旧 `?view=experiments` 回到默认工作台。Python 环境由主进程自动准备，管理任务区展示进度、取消、重试和环境记录；`inspectExperimentEnvironment` 提供真实预检。原生包代码身份被完整核对，但运行时和包原件不因此全部随实验打包。

## Notebook 导入与执行合同

`parseResearchNotebook` 只读取字节，不启动 Python、Jupyter 或 shell，也不运行源码、Markdown、HTML、JavaScript、SVG 或附件。

只支持 nbformat 4.5，要求唯一的 1–64 字符 cell ID（字母、数字、`-`、`_`）。其他版本拒绝，不转换或补造 ID。格式依据见 [nbformat 官方格式说明](https://nbformat.readthedocs.io/en/latest/format_description.html) 和 [4.5 JSON Schema](https://github.com/jupyter/nbformat/blob/main/nbformat/v4/nbformat.v4.5.schema.json)；产品接受的结构、元数据、输出和 MIME 数据以[解析器](../src/main/plugins/research/notebook-parser.ts)为准，固定 minor=5。

解析前限制 8 MiB、32 层和 100000 个 JSON 节点；最多 500 cells，每个源代码 256 KiB、100 个输出，每个输出序列化 2 MiB、100 个核查标记。超过任何限额直接失败，不丢弃超限 cells 或输出。预览源码和文本输出各最多 8000 字符，同时返回原始字符数和完整哈希。

解析结果保留原 cell 顺序、源码的字符串/数组表示、metadata、执行计数、输出和附件。原始字节 SHA-256、cell 内容 SHA-256、规范源码文本 SHA-256、输出和附件 SHA-256 分别记录；执行计数不是实际运行证明。项目接入需要保留原始字节，单独的规范源码哈希不能替代原文件身份。

预览只提供源码和 literal text；Markdown/raw 内容也作为文本。rich MIME 仅列类型、哈希和核查标记，不提供可运行文档、资源 URL 或原始 MIME data。所有输出固定为 `untrusted`，忽略 `metadata.trusted` 的信任声明。消费界面必须使用文本节点，不得将文本送入 `innerHTML`、脚本或 iframe。

魔法命令、shell/subprocess、路径字面量和扩展会保留行号核查标记；它们是静态线索，不能证明全部运行行为或替代声明输入和实际隔离。不存在 Python/Jupyter 兼容执行的默认分支，也不把已存在输出纳入科学证据。

### 项目冻结导入

`research.notebooks.preview` 从项目工作目录完整读取 `.ipynb`；`import` 要求主进程绑定的用户窗口身份和预览文件的 SHA-256。只接受项目内普通文件，拒绝符号链接、越界路径、内部缓存路径和超限文件。导入原字节作为 BLOB 保存在研究库，附带项目、原相对路径、工作目录、用户窗口、时间和不可变回执哈希。未执行任何 cell，也不创建实验/证据工件。

相同请求和用户的重放返回原记录，源码移动/删除或归档不触发重新导入。新请求要求项目可写；变化的原文件哈希、请求冲突、跨项目读取或回执损坏直接失败。`get` 在返回静态预览前重验原字节和回执身份。`list` 显式分页，每页至多 100 条回执，不传递完整字节或 rich MIME data。旧版本仅通过原始哈希的明确引用读取，不推断“最新”身份。

### 文件预览

现有文件树打开 `.ipynb` 时按需加载 Notebook 预览。当前文件与导入版本分别读取；选中确切回执后才读取冻结源码。导入按钮绑定正在预览的文件 SHA，显示真实 pending/error；归档或不匹配的项目不可导入。更换项目/工作目录/文件丢弃旧读取状态。导入历史按 20 条分页，不自动把其他版本当作当前文件。

源码、Markdown、输出与附件类型均通过 React 文本节点显示。已有执行计数和输出明确标注为原始未受信记录；不会创建 iframe、执行脚本或加载附件。文件和 cell/source/output/attachment 哈希可展开核对。原文件变化或缺失时仍可明确选择原导入快照。

预览浮层挂载到 `document.body`，避免文件侧栏滚动祖先裁切，沿用焦点和 Escape 行为。代码局部滚动、来源哈希换行，支持明暗主题与窄窗。

### 受控 Python cell 子集

[`notebookPythonSource`](../src/main/plugins/research/notebook-python-source.ts) 只为明确声明 Python 的冻结 nbformat 4.5 生成执行源码：`metadata.language_info.name` 必须为 `python`；若提供 kernelspec，其 `name` 必须为 `python3`、`language` 必须为 `python`，均区分大小写。拒绝 raw cell 和无 code 的 Notebook。Markdown 不执行，已有输出不进入运行结果。代码按原 cell 顺序在共享的独立 `__main__` 命名空间执行，完整源码不使用截断预览。每个文件名包含原 Notebook SHA 和 cell ID，错误保留原 cell 行号。

固定 subsetVersion=1：真实选中解释器先对全部 cell 做 AST 校验及 exec-mode 编译，全部成功后才执行第一 cell；不实现交互式表达式 display、跨 cell future 状态、IPython magics、shell cell、top-level await 或 Jupyter 扩展，拒绝这些语义。注释、字符串中的 `%`/`!`、Unicode 和模运算不改写。导入限定为 roc_experiment、math、statistics、csv、json、pathlib、random、hashlib、datetime、decimal、fractions、itertools、functools、collections、typing、numpy、scipy、pandas、matplotlib；拒绝相对导入、动态执行入口和 dunder 属性反射。该 AST 合同不是安全沙箱，实际隔离仍由[Python 执行链](research-python-environment.md)和[资源治理](research-execution-resources.md)提供。

生成内容绑定完整原字节和大小、不可变导入回执、cell ID/顺序/cellHash/sourceHash、executorHash 和最终 sourceHash。采用 ASCII base64 封装 JSON，未受信源码不参与生成脚本的引号语法。运行时负结果保留此前实际 stdout，并在失败 cell 停止。源码生成与下述实验启动分别执行，不写用户工作目录。

### 冻结 Notebook 的真实执行

Python 启动合同要求显式 `source`：脚本为 `{kind:'file',path:'analysis.py'}`，Notebook 为 `{kind:'notebook',notebookId,expectedHash,subsetVersion:1}`。`expectedHash` 是用户导入回执的 `snapshotHash`；项目由当前调用绑定。旧 Python `sourcePath` 字段、未知子集版本、其他项目和不完整身份直接拒绝。

Notebook 使用[Python 执行链](research-python-environment.md)的环境选择、预览哈希、启动参数、随机种子和进程边界。Notebook 专用冻结输入为 `roc-notebook/original.ipynb` 原字节、`roc-notebook/receipt.json` 完整回执和 `roc-notebook/run.py` 子集源码，均为 0400，只写实验存储；运行还冻结声明的数据输入及环境锁文件。原工作目录 Notebook 修改、移动或删除不改变已经引用的导入版本。声明输入和环境锁文件不能占用这三个保留路径；其他输入仍核验当前工作目录字节。

`inputHash` 绑定显式来源、全部冻结文件、参数、seed 和实际环境。重放与发布重新读取研究库原字节和回执并生成三份输入核对，篡改脚本后即使重算磁盘/数据库文件哈希也不能通过。成功计算生成实验工件后仍需人工审核；失败、timeout、cancel 和中断保留实际日志与资源回执。生产检查器显示确切 Notebook ID 和保存请求，不把已有 Notebook 输出当作实际结果。

## 实验指标、审核与比较

审核过的结果可在实验工件中派生图源和 Methods 草稿。每次读取重新核对实际代码、输入、环境与输出。不同单位使用各自的图源，指标保留输出中记录的样本量和不确定性。图源按内容哈希保存，可将返回的路径和哈希交给现有图稿运行。

助手可用 `research_derive_results` 对照两份准确结果回执。提供正文版本时，Roc 按原已审核映射的主张、数值位置、单位和舍入规则计算替换值。位置、证据或定义变化时会提示重新核对。用户可在工作稿同步中逐段采纳。根据原审稿意见生成的回复草稿保留待处理状态，修订保存后再填写实际修改位置。

指标审核使用真实完成的实验和冻结文件。`research.experimentResults.review` 是主进程绑定用户窗口的人工操作，模型不能通过参数提供审核身份。执行与发布沿用[上述运行合同](#运行与发布)。

### 输出合同

实验在 output 写入 UTF-8 JSON，最多 1 MiB，固定 `schemaVersion:1` 和 1–100 个唯一指标：

```json
{
  "schemaVersion": 1,
  "metrics": [{
    "id": "mean",
    "value": 4,
    "unit": "ms",
    "sampleSize": 3,
    "uncertainty": {"kind": "recorded", "type": "standard_deviation", "value": 2},
    "confidenceInterval": {"kind": "unavailable", "reason": "本次分析未估计区间"},
    "effect": {"kind": "unavailable", "reason": "本次未测量对照组"}
  }]
}
```

`value` 可为负数，不能是非有限数；样本量为正整数。误差记录区分 `standard_deviation` 和 `standard_error`。置信区间记录 `lower`、`upper`、0–1 之间的 `confidence`；效应量记录名称、值和单位。未估计的量必须明确 `unavailable` 和原因，不补造零、区间或效应量。省略字段、重复指标和未知版本失败。

### 人工冻结

审核请求指定 project/run、确切 `inputHash`、输出相对路径和 SHA-256，并为每个指标提交 label、definition、unit 和方向。指标集合与输出完全一致，单位不一致拒绝。用户填写统计方法、选择理由、假设和限制；产品不自动选择统计方法或筛选显著结果。

数值和统计量从经过执行链核验的真实输出解析。回执绑定审核请求、主进程用户身份、时间、结果 JSON、运行/环境哈希、实际执行源码 SHA、声明输入、参数、命令参数和 Python seed。Notebook 的执行源码为冻结的 `roc-notebook/run.py`，其完整输入身份由 Notebook/导入回执及执行审计共同绑定。

回执不可原地编辑。同一 requestId/用户/完整请求的重放先返回原回执，不重复计算或重验当前来源；当前有效性须另经 `get` 核验。改变任一审核内容必须明确新 requestId。归档项目不新增审核，已有请求仍可精确重放。失败、取消或中断运行不生成成功形状的指标回执，原运行和负结果仍保存在实验链。

结果账本独立保存执行回执，不修改原始实验或 Notebook 记录。`list` 显式分页并返回历史回执；它不表示磁盘来源当前有效。`get` 核验完成的实际执行、全部冻结文件和资源审计，再对照回执中的结果和源码身份。文件缺失、损坏或被主机重新哈希时失败，不自动重算、补文件或改回执。

### 比较合同

两端都使用确切 result ID 和回执 SHA，并经过来源复核。比较逐项返回 `data`、`metric_definitions`、`units`、`environment`、`parameters`、`seed`、`method` 差异；输入路径/大小/SHA、指标语义、方向、效应量单位、实际环境、命令参数和审核方法均参与核对。输入和参数排序不影响相等性。

没有差异时 `comparable:true`；存在差异时 `comparable:false`，保留双方完整数值、样本/误差/区间/效应量和人工方法。该判断是冻结合同的结构可比性，不是科学支持性结论，不排名、不返回 winner、不宣称显著性。单位转换和可比性例外未实现，不静默转换或假定等价。

### 生产检查器

在现有实验工件的生产视图内审核与比较，不新增导航或 shell。默认只读取选中的生产快照；打开审核表单仍不读取指标文件，明确选择保存的输出后才按工件版本、文件路径和 SHA-256 读取。指标数值、单位、样本量和输出统计量只读，名称、定义、方向和统计方法必须由用户填写。

提交期间禁用表单。同一完整内容重试复用原 requestId，回执丢失后重试不重复审核。只读、非当前快照或归档项目不能新增审核。历史列表每页 20 份，选择确切 ID/hash 后重新核验实际运行和文件。比较须明确选择对照运行及其回执，显示双方指标、方法和来源版本，以及七类差异；不会选择赢家或推断显著性。

来源漂移、错误指标合同、跨项目或回执损坏由主进程返回错误。切换输出、回执、对照或运行时清空旧结果；草稿保护和迟到响应隔离见[工件检查器的共同状态规则](research-artifact-inspector.md#人工编辑与异步状态)。

### 固定指标证据

在实验检查器选定已审核回执后，明确选择其中的指标并保存为既有 Evidence。请求必须包含 project、result ID、回执 SHA-256 和 metric ID；主进程核验真实用户、完整运行和实际输出。每个指标来源固定原始输出的 `/metrics/<index>`、文件 SHA、指标值及统计量、人工指标定义和统计方法。来源元数据使用 `experiment-result`；原始 `experiment-run` 仍表示未关联指标审核回执的原始输出证据。

指标来源以确定 ID 登记到既有 knowledge，单 chunk、零 embedding，与 Evidence 捕获处于同一事务。重复捕获返回同一证据，不重写来源；不同审核回执产生不同来源，不覆盖旧主张、Idea 字段或历史。失效引用、跨项目、错误 hash、未知指标、已归档项目和来源漂移拒绝。事务失败不留下孤立 knowledge。

现有主张、图稿和 Idea 字段继续引用 Evidence ID。检查器聚合 Idea 字段的证据；来源折叠块按需复核确切指标回执，再由明确操作读取真实指标输出。切换来源后旧响应不会恢复原内容。导出 sources 必须包含 `experimentResults`，固定所引用回执并核验 Evidence 元数据、主张审核、实验文件和图稿实际渲染记录。

### 外部实验回流

外部实验使用人工确认的约定，记录指标定义、预期文件和回传格式。绑定外部机构与唯一任务编号后，可以退出并在重启后继续等待。Roc 不代为提交远端任务；读取等待记录不会重复发送作业。

回传 JSON 必须匹配约定哈希和外部编号，指标使用约定单位，声明文件逐一核对真实字节。导入时冻结原始 JSON 与声明文件。回执和由它派生的方法、图源、证据始终标注“外部报告、未经独立核验”。结果可捕获为原始文件证据并进入正文和回复，图源沿现有图稿服务渲染。

助手通过 `research_collaboration_read` 读取外部回执，沿原提案与人工审核继续任务。报告方法和环境陈述属于输入材料，不能扩大工具权限，也不证明已独立复现。Word/PDF 审稿意见见[回复矩阵](research-response-matrix.md#word-与-pdf-反馈导入)。
