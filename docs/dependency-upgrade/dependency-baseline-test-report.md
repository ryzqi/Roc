# 依赖升级：阶段 0 基线

状态：**Verified passing（基线采集）**。现有应用的全量测试不是全绿；下列失败均在修改依赖之前采集，不能作为发布通过证据。

基线提交：`4a26bd20c6de5034d2af4e87b67b2d02840677f8`，分支 `main`。采集开始时唯一未跟踪文件为用户提供的 `依赖升级.md`，没有已跟踪文件的未提交改动。所有命令工作目录为仓库根目录。采集时间为 2026-12-11 UTC（本地跨至 12 月 12 日）。

## 环境与可恢复性

- macOS 27.2.1，Apple ARM64。
- 实际开发 Node `26.15.0`，仓库 `.node-version` 为 `26.14.0`；pnpm `12.25.1`。
- Electron `45.5.0` 内嵌 Node `24.22.3`，与开发 Node 分开记录。
- 原始生产和开发依赖均为精确版本。完整声明、92 项 Registry 查询（包含包管理器）、777 个已安装包的版本汇总、52 组多版本包及资源锁 SHA256 见 `dependency-baseline.json`。多版本数量本身不代表不兼容；`@langchain/core`、React、PDF.js 均只有一条版本线。
- 原始锁文件保存在基线 Git 提交中，另有本地副本 `.artifacts/dependency-upgrade/baseline/pnpm-lock.yaml`。采集完成后确认 `package.json`、`pnpm-lock.yaml`、workspace 配置和 Node pin 都没有改变。
- Electron 性能和功能测试使用临时应用数据目录；没有迁移或修改用户数据库、Checkpoint、论文或工作区。

## 实测检查

| 命令 | 结果 | 耗时 |
|---|---|---:|
| `pnpm install --frozen-lockfile` | 通过，原生准备脚本执行成功 | 5.18 秒 |
| `pnpm build` | 通过，含类型检查、Main、Preload、Renderer、分块边界检查 | 12.22 秒 |
| `pnpm test` | 单元测试 4,724 项：通过 4,697、失败 25、跳过 2；后续 renderer 和 smoke 因 `&&` 未执行 | 483.19 秒 |
| `pnpm test:property` | 142 项：通过 136、失败 6；139 个性质、105 个活跃修复的覆盖映射检查通过 | 377.30 秒 |
| `pnpm smoke:performance` | 通过；真实 Electron、3 个数据规模、20 个历史加载样本 | 14.27 秒 |
| `pnpm report:renderer-eager` | 通过，记录首屏依赖归因 | 0.52 秒 |
| `pnpm verify:native-packaging` | 通过，真实 Electron SQLite 加载、ripgrep 和 ONNX 校验 | — |
| `pnpm verify:arm64-only` | 通过 | — |
| `pnpm verify:paths` | 通过 | — |
| `pnpm audit --json` | 失败：构建依赖 tar 7.5.24，21 项高危、1 项中危，0 项严重 | — |
| `pnpm outdated --json` | 按设计返回 1；已记录可升级依赖 | — |

完整本地日志位于 `.artifacts/dependency-upgrade/baseline/`，不加入版本控制。附加 renderer 检查在工具的 50 秒运行限制下中断，未取得完整结论；已关闭该次检查遗留的临时 Electron，后续阶段需要完整重跑。

## 失败分类及后续处理

开发环境先发现 `uv 0.13.14` 与锁定的 `0.13.13` 不符。使用现有 `.github/scripts/install-developer-uv.sh` 安装到项目 `.runtime/dependency-upgrade/`，归档和可执行文件 SHA256 均通过。将该目录加到子进程 PATH 后，`research-python-controls.test.mjs` 6 项及 `research-notebook-python-source.test.mjs` 6 项通过；没有替换系统工具。UI 审计相关失败也报告相同 uv 版本问题，仍需在最终全量重跑中确认。

另一项 Python 性质测试直接调用系统 `python3`，实际低于 3.11，导致 `hashlib.file_digest` 缺失；需要统一使用仓库锁定的开发 Python。

已独立复现、不能归因于 uv 的失败包括：

- 文献处理回执文案与断言不一致（“不是全文完成数”与“不是完成数”）。
- 向量搜索的手写旧表结构未包含当前检索条件，实际返回空结果。
- Kernel 启动性质测试遇到 `kernel_runtime_cleanup_pending`。
- 历史 Schema 性质测试预期 79，实际 80。
- 部分研究能力清单性质测试缺少 `research_wiki_search`。
- 取消任务的手写 run fixture 被当前能力清单校验拒绝。
- 写作上下文测试查找的工具不存在。

这些失败保留为基线债务，后续按所属阶段定位；不得删测试或跳过类型检查来获得绿色结果。

## 性能基线与限制

原始测量的精简结构见 `dependency-baseline-performance.json`。空数据首屏就绪 1,357.63 ms、FCP 148 ms；1,000/10,000 事件恢复交互分别 156.66/161.66 ms。主进程 RSS 分别为 478.6/479.0/482.8 MB；Electron 全进程 Working Set 分别为 812.2/831.5/834.4 MB。

这是同机单次 smoke 采样，不能推断统计显著性。当前 Electron/macOS 不提供 private bytes，性能闸门使用实测 Working Set 相对预算。未测 OCR 推理质量、真实模型供应商质量、完整安装升级或 PDF 固定语料处理速度；不能把这些标为通过。

## 复现与回滚

先使用 `.node-version` 和 `packageManager` 对应工具安装锁文件，再按上表运行。需要 Python 的检查应先按 CI 脚本安装锁定 uv，并将输出到 `GITHUB_PATH` 的目录加入本次检查的 PATH。性能前后均使用 `ROC_SMOKE_TARGET=dist` 和相同测试脚本、硬件、种子数据。

原始锁文件可只读恢复到任意新文件：`git show 4a26bd20c6de5034d2af4e87b67b2d02840677f8:pnpm-lock.yaml > /tmp/roc-baseline-pnpm-lock.yaml`。代码回滚和用户数据恢复分别处理；此阶段没有用户数据迁移，也未执行 Git reset、清理用户文件或远程发布。
