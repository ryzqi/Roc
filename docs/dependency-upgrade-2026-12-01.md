# Roc 依赖升级记录 — 2026-12-01

本次以 macOS arm64、最新稳定版和现有产品契约为边界，检查所有现行依赖入口。逐项版本、约束、变更和锁文件 SHA-256 见 [机器可读清单](dependency-audit-2026-12-01.json)。执行工作目录均为 `/Users/Apple_501/Desktop/Roc/Roc`；基线提交 `bb3212939077ae8583c815680015d7931b3db2b6`，开始时工作区干净。

依赖升级与用法迁移已完成，版本与锁文件覆盖已交叉核验。交付状态：`Changed, unverified`，表示全仓验收未全绿。完整评估、最终构建、隔离安装包启动及真实旧包数据恢复通过。全量界面套件1199通过、62失败，完整助手验收还存在1项既有静态规则失败；具体证据与归因限制见下文。

## 覆盖范围

| 依赖入口 | 结果 |
| --- | --- |
| npm 生产、开发、可选依赖 | 90 个直接依赖逐项查 npm；26 个升级，新增独立 XML validator；其余已是稳定最新版 |
| pnpm 与传递依赖 | pnpm12.25.1；完整解析882项；隔离副本无限深度更新锁文件无差异 |
| Python | 三份 requirements 与两份 PEP723 锁覆盖114个唯一包、183处依赖引用；OCR67项全部为稳定最新版，PyTorch40项、evaluator74项按真实平台与上游约束解析 |
| 原生/下载工具 | Node、uv、CPython、ripgrep、RTK、Vale、Tectonic、Typst、Pandoc及TeX bundle均核对上游 |
| evaluator 私有环境 | 93个conda包完整构建/hash锁，TeX Live2026及155个TeX包；解释器PBS20261124 |
| CI | 5种Actions的当前稳定tag与固定SHA一致，无需修改 |
| 内置资源 | 2个外部技能快照刷新；6个CSL文件字节已是最新，刷新来源提交；7个模型资产现有字节仍为最新 |
| 本地审计脚本 | 原skill快照与license核实；没有上游revision/remote，不能宣称已升级到上游最新版；修正现有Roc改动的来源记录 |

历史评估数据、旧性能报告和旧运行回执保留其真实版本。项目自有 process-guard 和11项 research skill 内容按源码/资产校验处理。

## npm 与工具变更

| 依赖 | 原版本 | 新版本 |
| --- | --- | --- |
| `@langchain/anthropic` | 1.6.5 | 1.6.6 |
| `@langchain/core` | 1.4.1 | 1.5.1 |
| `@langchain/openai` | 1.8.4 | 1.8.5 |
| `@napi-rs/canvas` | 1.1.1 | 1.2.1 |
| `@retorquere/bibtex-parser` | 14.0.6 | 14.0.8 |
| `deepagents` | 1.17.0 | 1.17.1 |
| `langchain` | 1.6.6 | 1.6.8 |
| `@babel/parser` | 8.1.2 | 8.1.3 |
| `@codemirror/commands` | 6.11.1 | 6.11.2 |
| `@codemirror/search` | 6.7.2 | 6.7.3 |
| `@codemirror/view` | 6.43.15 | 6.44.2 |
| `@tiptap/extension-mathematics` | 3.34.0 | 3.35.1 |
| `@tiptap/extension-placeholder` | 3.34.0 | 3.35.1 |
| `@tiptap/extension-table` | 3.34.0 | 3.35.1 |
| `@tiptap/markdown` | 3.34.0 | 3.35.1 |
| `@tiptap/pm` | 3.34.0 | 3.35.1 |
| `@tiptap/react` | 3.34.0 | 3.35.1 |
| `@tiptap/starter-kit` | 3.34.0 | 3.35.1 |
| `@types/node` | 26.6.6 | 26.6.11 |
| `@types/react` | 19.3.0 | 19.3.3 |
| `electron` | 45.3.4 | 45.5.0 |
| `lucide-react` | 1.75.0 | 1.85.0 |
| `mermaid` | 12.3.0 | 12.4.0 |
| `react-virtuoso` | 4.18.23 | 4.18.24 |
| `streamdown` | 2.8.0 | 2.8.1 |
| `vite` | 8.3.8 | 8.4.0 |
| `pnpm` | 12.21.0 | 12.25.1 |
| `fast-xml-validator` | 新增 | 1.4.4 |

Node26.13.1→26.14.0、uv0.13.9→0.13.10、Vale3.28.1→3.29.0、ripgrep15.2.0→16.0.0、RTK OSS1.2.1→1.3.0。Tectonic0.17.0、Typst0.15.1、Pandoc3.14已是最新版。Tectonic的旧年份bundle名称仍是当前上游默认下载目标，实际下载并核验了完整归档。

Npm overrides统一KaTeX0.19.1，升级electron-builder的asar/get与minimatch传递链，移除过时的发布时间豁免。Tiptap数学扩展的peer范围补充0.19，真实公式布局、分数线和渲染测试通过，未放宽运行检查。

## 用法迁移

- LangChain消息类型迁移至 `.type` 和 `AIMessage.isInstance`；清理所有旧 `getType()`、`_getType()`、`isAIMessage` 消费者。
- `XMLValidator` 已弃用；六个XML消费者改用 `fast-xml-validator`，统一单根验证和异常转换，保留原实体/DOCTYPE拒绝和领域错误。
- Deep Agents1.17.1拒绝同轮对同一路径的第二次修改。工具说明改为每轮每文件最多一次变更；评估保留初始并发提案，要求真实拒绝且无派发，下一轮完成剩余独立编辑，并检查持久回执的版本hash链。冲突场景只允许第一笔发布。
- Mermaid12.4构建AST适配新增grid/layered布局，保留dagre/swimlane/ELK，只移除不支持的Cose。8类图表实际SVG/PNG/PDF导出通过。
- Vite8.4的独立Worker manifest纳入产物检查；配置使用`.ts`导入与`import.meta.dirname`，测试统一`rolldownOptions`。保持500KB单chunk门槛及重依赖懒加载规则。
- Electron45延迟下载二进制；现有postinstall显式调用官方校验安装器，代理设置仅传给子进程，使用仓库内cache并保留用户显式设置。全新下载与断网cache复用已验证。
- RTK调用改为 `rewrite -- <command>`，继续支持已文档化的成功exit3。
- Python新运行环境按version+specHash发布，保留精确allowlist中的旧runtime/venv及旧version-only指针。历史pin只允许复用，禁止新装；验证完整receipt、解释器、路径、inventory与hash，不放宽损坏/未知版本拒绝。
- 生产下载器、Ovis wheel字节总数、toolchain smoke的DocumentResultReceipt与相关fixture同步当前契约。Ovis转换manifest的最低系统从误写的14.0纠正为15.0，与已有生产检查、wheel选择器和README一致。

升级验证另发现两个既有问题并作局部修复：JSON脱敏先拒绝数组导致模型持久回执丢失消息，现按数组先处理并新增真实SQLite/hash回归；Streamdown默认段落间距与最终Markdown相差7px，现统一现有prose token，长回答完成时665px跳动降至0。它们不被归因成升级新引入的问题。

保留的兼容代码有明确消费者：用户配置的旧MCP SSE端点仍需 `SSEClientTransport`，HTTP端点已用StreamableHTTP；`additional_kwargs`包含现有checkpoint/provider元数据；SDK仍包含须打包修正的`.pnpm/p-retry`路径。导入符号声明审计只剩上述SSE弃用项，结合成员搜索和实际测试；全量编译器符号审计曾超出4GB内存，不能声称所有第三方内部API已被穷举证明。

## 未升至最高版本的约束

- 生产CPython保留3.14.10、更新PBS至20261124：最新Torchvision0.29.2尚无macOS cp315/abi3 wheel。PyTorch的mpmath1.3受SymPy `<1.4` 约束。
- 官方OmniDocBench仍要求Python`>=3.10,<3.12`及17个精确依赖，私有环境使用3.11.18/PBS20261124。支持库已升级至可运行最新版。scikit-image0.24受SciPy1.10.1约束；PyArrow25.0.1是与NumPy1.24.4实测兼容的新版本，26导入失败。NetworkX/ContourPy/tifffile受Python3.11/NumPy1.24约束。每项保留版本在JSON清单中逐一注明。
- evaluator源revision保留0ff4f3：最新main3b9b0新增5提交只改2份README；完整Git tree比对和94项执行/配置文件hash表明实际代码相同，上游无release/tag。
- ImageMagick7.1.2-31是既有conda-forge渠道最新osx-arm64构建；源代码7.1.2-36尚无匹配包。93项native和TeX更新dry-run均无可更新项。
- 模型的检测/识别仓库HEAD虽前移，锁定的ONNX大小/LFS SHA与最新相同，保留科学身份；其余模型HEAD仍一致。

## 验证

所有Node命令使用任务私有新版Node，没有修改全局安装：

```sh
export PATH="$PWD/.runtime/dependency-upgrade/node/node-v26.14.0-darwin-arm64/bin:$PATH"
```

| 命令/检查 | 结果 |
| --- | --- |
| `pnpm outdated --format json` | `{}` |
| `pnpm audit --json` | 882项图，0漏洞 |
| peer/deprecated与隔离无限深度lock更新 | 无peer冲突、无deprecated包、lock无变化 |
| `pnpm typecheck` | 通过 |
| `pnpm check:ipc`、`pnpm verify:paths`、`pnpm verify:arm64-only` | 通过；架构检查13/13 |
| `pnpm test:unit` | 首次完整最终锁运行3261项：3257通过、3失败、1跳过。3项为过时prompt/installer私有参数fixture，修复后相关11+8项全部通过；未将原全套日志改写为全绿 |
| `pnpm evaluation:check` | 冻结源码后1060项：1056通过、4跳过、0失败；包含22个真实graph受控场景及新增反作弊回归 |
| `node --test tests/unit/framework-capability-middleware.test.mjs tests/unit/memory-mutations.test.mjs evaluation/tests/roc-harness-verifier.test.mjs` | 33/33通过 |
| XML消费者回归 | 24/24通过 |
| 历史数据库、schema、paper-card、scientific-generations等受影响回归 | 71/71通过 |
| `pnpm verify:native-packaging` | Electron SQLite、ripgrep、ONNX实际运行通过 |
| `node --test tests/integration/research-diagram-runtime.test.mjs` | 8布局及SVG/PNG/PDF和窗口清理通过 |
| `node --test tests/renderer/reading-note-guards.test.mjs` | 13/13通过，含KaTeX0.19布局 |
| `node --test tests/renderer/markdown-renderers.test.mjs` | 10/10通过，完成时高度/锚点偏移均0 |
| `pnpm test:renderer` | 1261项：1199通过、62失败、0跳过；失败归因见下文 |
| `pnpm build` | 最终构建通过，含skills/typecheck/产物门槛；eager JS719850 bytes，最大应用chunk494710 bytes，低于原500000门槛；ELK Worker1634903 bytes独立资产hash通过 |
| 隔离 `electron-builder --mac --dir --arm64 --publish never` | 通过；包内36项直接运行依赖版本、350份最终构建文件hash一致，签名通过 |
| `node scripts/smoke-mac.mjs .runtime/mac-verify-VjNlhm/package/mac-arm64/Roc.app` | 通过；冷启动2657ms，SQLite/vec/PTY/ONNX/RTK、文件预览、BibTeX导入、10000片段Worker检索、窗口和外观检查均通过，renderer errors为空 |
| `ROC_SMOKE_TARGET=dist node scripts/smoke-electron.mjs --full` | exit1；基础壳层23/23通过，P4前60项运行时断言通过，第61项原有静态定时器白名单失败，详情见下文 |
| 真实旧包创建数据→新包历史runtime恢复 | 两阶段exit0；旧项目、文献、文档、环境回执恢复，旧venv复用及新runtime独立发布通过，原14份文件和13行DB记录保持 |

Python验证包括：OCR28项、wheel选择2项、PyTorch5项、scientific PyArrow6项、evaluator30项、24个重复CDM/TEDS案例、3个完整解析/匹配/评分案例、离线BLEU/METEOR，全部通过。真实MLX Metal和PyTorch tensor运行、完整67-wheel生产离线安装、取消和损坏wheel拒绝通过。最终evaluator运行回执35,042项逐项核实。未执行新的完整模型推理或重授历史模型质量结论。

工具链完整离线smoke通过Vega PNG/SVG/PDF、中文Tectonic、pdf.js、CoreML OCR、native PDF、HTML；Vale、六个CSL/Typst报告及Pandoc DOCX/HTML通过。历史Python真实字节并存升级、旧项目reprepare、receipt/config/source/声明保留及未知/损坏拒绝回归通过。

主要证据保存在 `.artifacts/dependency-upgrade/`、`.runtime/dependency-upgrade/` 和 `.runtime/tmp/dependency-*.log`。详细精确命令分别记录于 `.planning/2026-12-01-dependency-upgrade/{python,bundled,renderer}-findings.md`。核心检查日志已复制至 `.artifacts/dependency-upgrade/checks/`。

最终隔离安装包为 `.runtime/mac-verify-VjNlhm/package/mac-arm64/Roc.app`，`app.asar` SHA-256为 `688e7150a5075845c14f6a9c141e8ab0a0ef681e34865504c5b7a547972dae3e`。以下为该轮命令及输入路径；重新验证时应按[开发指南](development.md)创建新的隔离目录：

```sh
ROC_VERIFY_ROOT="$PWD/.runtime/mac-verify-VjNlhm" \
  ROC_PACKAGING_RUNTIME_DIR="$PWD/.runtime/mac-verify-VjNlhm/build-runtime" \
  node --input-type=module <<'NODE'
import {createPackagingEnvironment, runCommand} from './scripts/lib/native-packaging.mjs';
process.exit(runCommand('pnpm', [
  'exec', 'electron-builder', '--mac', '--dir', '--arm64', '--publish', 'never',
  '--config', 'electron-builder.yml',
  '--config.directories.output=' + process.env.ROC_VERIFY_ROOT + '/package'
], {cwd: process.cwd(), env: createPackagingEnvironment()}));
NODE
ROC_SMOKE_ARTIFACT_DIR="$PWD/.runtime/mac-verify-VjNlhm/smoke" \
  ROC_SMOKE_RUNTIME_DIR="$PWD/.runtime/mac-verify-VjNlhm/smoke-runtime" \
  node scripts/smoke-mac.mjs "$PWD/.runtime/mac-verify-VjNlhm/package/mac-arm64/Roc.app"
ROC_SMOKE_TARGET=dist \
  ROC_SMOKE_ARTIFACT_DIR="$PWD/.artifacts/dependency-upgrade/smoke-electron" \
  node scripts/smoke-electron.mjs --full
node .runtime/dependency-upgrade/packaged-python-upgrade.mjs legacy \
  "$PWD/release/mac-arm64/Roc.app"
node .runtime/dependency-upgrade/packaged-python-upgrade.mjs upgrade \
  "$PWD/.runtime/mac-verify-VjNlhm/package/mac-arm64/Roc.app" \
  "$PWD/.runtime/dependency-upgrade/packaged-runtime-upgrade-H4g0rt"
```

历史启动验证由真实旧包（uv0.13.9/PBS20261110）通过preload IPC生成项目、文献、HTML文档及Python环境，正常关闭后保存基线副本；新版使用同一隔离绝对路径启动。旧venv重新准备前后解释器、配置、代码hash和runtime receipt一致；创建新项目后，新uv0.13.10/PBS20261124以独立specHash指针发布。旧、新runtime各1901项完整清单验证通过，两套venv实际计算均返回42。13行历史DB记录包括7行业务记录和6行FTS内部元数据。此夹具没有ready card、科学generation或Wiki历史，不能把对应单元回归说成这些内容的真实历史包恢复证据。两处日志没有error/fatal，renderer pageErrors为空，旧、新应用归档未变。

## 界面失败与范围

此前 `.artifacts/mac-performance-2026-12-01/renderer-suite-results.json`记录1262项、1187通过、75失败（74个用例及1个after-hook）。旧/当前HEAD的原package和lock一致，但旧比较仅还原11个性能文件、复用了当时node_modules/dist，故其作用是证明某些失败早已发生，不能冒充严格旧锁A/B实验。

当前62项失败中，51项与历史记录的错误首行和测试位置一致；另4个历史失败名到达了不同断言：review-dedup与此前单独复跑的超时一致，2个review-receipt-links用例在未变更的portal组件上使用父元素查找`pre`，figure用例复跑回到历史shadow路径断言。

7个新出现的失败名中，6个在完整单文件复跑时通过：management26/26、surface-motion13/13；figure/citation合计16项14通过，剩余2项均为历史shadow路径断言。

最后的copy-receipt取消用例在当前依赖、旧Electron单项对照、旧Vite/Electron相关组合对照均为7通过1失败。进一步在 `.runtime/dependency-upgrade/copy-full-lock` 用原封HEAD的manifest/lock/workspace、pnpm12.21.0、Node26.13.1及Electron45.3.4安装完整旧npm依赖，未改动测试，结果仍为7通过1失败（7.56秒）。该对照固定当前源码和CSS，只切换全部npm依赖及Node，证明升级不是触发该失败的必要条件；它不是完整历史应用快照。

源码分析与观察到的状态支持以下竞态解释：`useDeferredValue(snapshot)`可在store同步更新后暂时返回旧记录，选中项及 `BulkCitationActions.currentSelection` 因而仍为旧identity；export Promise此时完成会进入尚未resolve的clipboard mock，按钮停在“正在复制…”。这条精确时序未在产品代码中插桩确认。相关组件、React和ReactDOM均未变更。完整错误、输入hash和对照边界保存在 `.artifacts/dependency-upgrade/checks/renderer-comparison.json`、`renderer-copy-full-lock.log` 与 `renderer-copy-full-lock-manifest.json`；未修改这些断言来消除失败。

`smoke-electron --full` 的基础23项全部通过，P4的工具流、审批、提问/恢复、取消、崩溃检查点恢复和516条消息虚拟列表等60项运行时断言通过。随后静态扫描拒绝 `src/renderer/assistant/transcript-panel.tsx:226` 的200ms手动滚动结束定时器：其白名单只有另外两个文件。该源文件及 `scripts/verify-p4-assistant.mjs` 均与基线HEAD逐字相同，证据为 `checks/p4-existing-static-gate.json`。脚本在该断言退出，后续BlobURL等检查没有执行；typecheck由最终构建独立通过。这个结果不是完整P4全绿。

## 文件与保留内容

依赖入口主要在 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`.node-version`、`resources/{research-runtime,ovis-ocr,ovis-downloads,ripgrep-binaries,rtk-binaries,builtin-skills}`、`evaluation/ovis-{evaluator,pytorch-reference}`。用法迁移涉及main消息/XML/Python流程、renderer构建/Markdown、native安装/RTK及相关测试和文档。

候选安装包与验证数据均在任务隔离目录；现有`release/`、真实`~/.roc`和历史科学证据未被替换。工作区的`node_modules/`与`dist/`已更新。原toolchain保留在 `.runtime/dependency-upgrade/previous-research-toolchain-darwin-arm64`，新toolchain已通过完整manifest后放入本地打包输入。未提交Git，未推送或发布。
