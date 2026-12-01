# 科研运行时

## 文档解析

[生产工具链](../../src/main/plugins/research/toolchain.ts)按解析档位分流。`compact` 使用 PDF.js、PaddleOCR.js 和 ONNX Runtime，默认 CPU，显式选 CoreML 时记录实际设备和回退。`complete` 使用独立管理的 OvisOCR3 MLX 8-bit。HTML 走轻量路径，处理带文本层的 PDF 可以使用轻量原生文本。任务在隔离子进程执行，模型由用户从设置下载，推理进程无网络。

档位、存储路径、下载量和许可见[模型说明](../research-models/README.md)。输入与版本以 [research-production.ts](../../src/shared/schemas/research-production.ts) 为准，来源与解析物合同见 [Scientific RAG 解析说明](../../docs/scientific-rag/parsing.md)。

## 实验与科研工具

`python-tools.lock.json` 固定 uv 0.13.10 和 CPython 3.14.10 的下载来源及字节身份；应用项目、OCR 与开发脚本统一使用这一 Python 版本，跟随依赖兼容要求，不单独安装更新的次版本。主进程按需下载到私有 runtime/cache，为项目创建独立 `.venv`，包安装通过 uv 完成。实验支持离线 TypeScript 和已准备的 Python 项目环境；新建和重跑均须符合当前协议，旧 `bundled-python` / `uv` 快照没有兼容执行路径。环境、冻结输入与发布合同见[实验运行](../../docs/research-experiments.md)和[Python 环境](../../docs/research-python-environment.md)。

Runtime 发布指针包含完整 pin 的 `specHash`，因此 uv 或 CPython 构建更新会安装到独立目录，保留现有 `.venv` 与冻结实验的绝对解释器路径。`python-tools.legacy-20261110.json` 仅用于校验已发布的上一版 runtime：必须匹配发布指针、收据版本、完整文件清单与精确二进制哈希，才可继续准备已有项目；不能下载该历史 pin 或创建旧版环境。新项目和 OCR 始终使用当前 pin。收据仍为 schemaVersion 2，项目与数据库中的历史记录不改写。

项目删除会在等待任务退出和验证回执后清理其独占 `.venv`；共享 runtime/cache 和源码声明保留。开发工具使用 `pnpm python`，其 uv 下载、缓存和安装目录位于仓库 `.runtime/python/`，随整个仓库目录移除，无全局 Python 安装副作用。

TypeScript 使用 Electron 内置 Node 执行版本化 `.mts` 源码，不额外安装转译器；Python 使用已准备并复核的项目环境。图稿使用本地 Vega-Lite v6 spec 与快照数据隔离渲染；请求显式声明 engine/sourceVersion、输入、尺寸、DPI 和 seed，运行保存实际环境及 pipeline 身份。可选 `expectedEnvironmentHash` 固定已检查环境；合同见[图稿](../../docs/research-figures.md)。

[`tools.lock.json`](tools.lock.json) 固定 Tectonic、Vale、Typst 和 Pandoc。Vale 与本地规则集负责[写作检查](../../docs/research-writing-checks.md)，Typst 生成附带报告，Pandoc 生成可选 DOCX/HTML；LaTeX 正文仍由 Tectonic 编译。六种[CSL 样式](csl/README.md)和 TeX 离线子集随工具链分发，交付合同见[导出](../../docs/research-exports.md)。

## 构建与检查

在仓库根目录准备科研工具链，需要 Apple Silicon macOS、[.node-version](../../.node-version) 指定的 Node 26、按 [package.json](../../package.json) 的 `packageManager` 安装的项目依赖，以及首次下载所需的网络；缓存命中的归档与 TeX bundle 会复用。`prepare.ts` 只接受 `--arch arm64`，不需要先下载 OCR 模型：

```bash
node scripts/research/prepare.ts --arch arm64 --output .runtime/research-toolchain/darwin-arm64
node scripts/research/manifest.ts --root .runtime/research-toolchain/darwin-arm64
pnpm exec tsx scripts/research/smoke.ts --toolchain .runtime/research-toolchain/darwin-arm64 --models .runtime/research-models --output .artifacts/research-toolchain-smoke
```

`prepare.ts` 组装锁定的原生工具、TypeScript 运行器、TeX 子集及[许可证](licenses/README.md)，生成文件完整性清单和源码 `lockHashes`。输出目录须不存在；已存在时仅校验，不覆盖。规则、样式和许可目录中的 README 也参与源码哈希，修改后须使用新的输出目录重新准备工具链。生成物留在 `.runtime/`，不提交到源码仓库。

升级时，原生工具归档按锁定的 SHA-256 和上游文件名缓存在 `.runtime/research-downloads/`。TeX 的 2.88 GB 上游 tar 也始终按锁定 SHA-256 验证（命中缓存时无需重新下载）。派生的 `tex-bundle.zip` 逐项与该 tar 的所选文件大小、解压后 SHA-256 比较，并核对 ZIP 本地／中央目录 CRC 后才可复用；ZIP 内的 `SHA256SUM` 不能单独证明来源。来源内容或文件清单改变、缓存损坏时从已验证的 tar 重建，仅有 ZIP 缓存不能跳过 tar 的下载和校验。由于压缩结果依赖 zlib 版本，不再将派生 ZIP 的压缩字节哈希作为跨环境固定值；打包清单和应用运行时仍验证 ZIP 的实际 SHA-256。

前两条命令使用 Node 26 的原生 TypeScript 支持。第三条使用项目锁定的 `tsx`，离线解析子进程通过 Node 的 `--import` 加载同一版本。

[科研工具链 smoke](../../scripts/research/smoke.ts)要求 `compact` 模型就绪，默认从仓库的 `.runtime/research-models` 读取，也可用 `--models` 指定实际模型目录。该检查覆盖编译、PDF、轻量 OCR／表格和图稿，并要求 OCR 样例实际使用 CoreML。Ovis 完整解析使用独立的[生产验证入口](../../docs/research-ovis-lifecycle.md)。每次检查使用新的输出目录。
