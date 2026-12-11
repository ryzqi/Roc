# Roc

Roc 是面向个人研究者的 Apple Silicon macOS 科研工作台。一个项目连接本地工作目录、文献、研究助手、实验和论文。助手通过对话推进研究，工件检查器保留结果、来源、版本和人工决定。

## 快速开始

1. 从 [GitHub Releases](https://github.com/ryzqi/Roc/releases) 下载 macOS arm64 ZIP，解压后打开 `Roc.app`。当前构建使用开发签名，未经 Apple 公证，首次打开可能受 Gatekeeper 限制。完整安装与验证见[发布指南](docs/github-releases.md)。
2. 在项目门户新建项目，填写研究目标和文稿语言，选择本地工作目录。
3. 在设置「模型与路由」中，通过「模型与服务」配置 API 地址和凭据，通过「默认模型」选择运行模型。语义检索需要在「向量与 RAG」另配 Embedding。在「文献与解析」选择并准备本地解析模型。默认使用轻量结构解析，复杂版面可选完整解析。
4. 在「文献与知识」导入 PDF、DOI、书目文件或 Zotero 条目，也可先在线检索，再收录候选。在「文献处理」分别查看 PDF、解析、索引和 Wiki 的就绪状态。批量导入后，等各原件显示已保存再移动或删除它们。
5. 在助手中提出问题或交付要求，按需处理工具审批。写论文时，先让助手按章节准备依据：Wiki 找概念和相关论文，原文检索核对论断、数字与引文。保存稿件后检查依据，再在工件检查器做人工审核。

## 工作台

| 入口 | 主要用途 |
| --- | --- |
| 总览与发现 | 项目目标、待处理任务、近期成果和文献发现 |
| 文献与知识 | 文献库、原文与解析对照、笔记、知识检索、Wiki、监控和系统性综述 |
| 论文写作 | 项目文件、LaTeX 编辑、编译预览和终端 |
| 会话与任务 | 会话历史、任务进度、恢复和运行诊断 |
| 研究助手 | 普通对话、任务执行，以及从发现到导出的十一阶段科研流程 |

工作台从左到右为项目上下文、画布、助手或工件检查器。窗口空间不足时，侧栏以抽屉打开。用 `⌘K` 搜索项目内容，`⌘B` 开关左栏，`⌘L` 开关助手。完整操作见[工作台指南](docs/research-workbench.md)。

[文献入库指南](docs/research-literature-acquisition.md)说明批量导入、阶段状态与重试。科研实验支持 TypeScript 和受控 Python，准备条件见[实验指南](docs/research-experiments.md)。恢复原运行、工具审批与证据保留见 [Agent harness](docs/agent-harness.md)。写作证据与稿件同步见[写作与检查](docs/research-writing-checks.md)。导出规则见[科研交付](docs/research-exports.md)。

## 本地开发

需要 Apple Silicon Mac，Node 版本见 [.node-version](.node-version)，pnpm 版本见 [package.json](package.json) 的 `packageManager`。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm build` 构建应用，`pnpm package:mac` 生成 `release/mac-arm64/Roc.app`。打包前按[科研运行时](resources/research-runtime/README.md#构建与检查)准备原生工具链。测试与隔离 smoke 见[开发指南](docs/development.md)，评测见[评测指南](evaluation/README.md)。

## 数据与维护

应用数据默认保存在 `~/.roc`，项目文件在选定的工作目录。凭据通过 Electron `safeStorage` 异步加密保存。模型、联网检索、MCP 等服务会接收对应操作的请求。数据库升级、备份、恢复和启动排查见[数据库存储](docs/database-storage.md)。

[文档索引](docs/README.md) · [领域术语](CONTEXT.md)

## 许可

仓库尚无单独的代码许可证。随包工具、模型和技能各自适用来源许可，见[第三方资源](resources/research-runtime/licenses/README.md)和[内置技能](docs/builtin-skills.md)。
