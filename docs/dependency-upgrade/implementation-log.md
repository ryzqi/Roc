# 依赖升级实施记录

各阶段只提交已验证的本地改动。阶段 0 的原有失败和测量限制见 `dependency-baseline-test-report.md`。所有检查均在仓库根运行，Python 检查使用通过 SHA256 校验的项目本地 uv 0.13.13。

## 阶段 1：基础设施

状态：**Verified passing**。

| 组件 | 原版本 | 已验证版本 |
| --- | --- | --- |
| 开发 Node pin | 26.14.0 | 26.15.0 LTS |
| pnpm | 12.25.1 | 12.29.0 |
| Electron | 45.5.0 | 45.7.0 |
| Electron 内嵌 Node（实际执行） | 24.22.3 | 24.23.0 |
| electron-builder | 26.18.0 | 26.18.1 |
| Vite | 8.4.0 | 8.4.2 |
| React Vite 插件 | 6.3.0 | 6.3.1 |
| Node 类型 | 26.6.11 | 26.6.12 |

TypeScript 7.0.2、electron-vite 6.0.0、esbuild 0.28.2 保留。新版本均核对 Registry 的精确版本、engines、peer 约束和官方发布记录；electron-builder 26.18.1 位于官方 `v26` dist-tag 和 CHANGELOG 的正常版本线，不能只根据 `latest` 或错误的 `v26.18.1` GitHub tag 判断它不存在。

安全审计发现的 tar 7 漏洞通过两条有限 override 修复：builder 的 promise/file 归档调用使用 tar 8.0.2；`@electron/rebuild` 使用已经完成 tar 8 迁移的 node-gyp 13.2.0。没有全局强换 tar，因为旧 node-gyp 的 Node Stream 接口与 tar 8 不兼容。新增真实归档回归同时覆盖 builder 解包、node-gyp 本地文件解包和 HTTP 流式下载/校验。

已执行并通过：

- `pnpm install`、`pnpm install --frozen-lockfile`。
- 从 Git 文件快照和本阶段清单创建独立、无 node_modules 的临时安装目录，执行 `pnpm install --frozen-lockfile --store-dir <仓库的本地 store>`；815 个包重新链接，原生安装和项目 postinstall 执行成功。复用内容寻址下载缓存不影响隔离安装验证。
- `pnpm build`：11.71 秒，含类型检查、Main、Preload、Renderer 和 chunk 闸门。
- `pnpm verify:native-packaging`、`pnpm verify:arm64-only`、`pnpm verify:paths`。
- `node --test tests/unit/native-packaging.test.mjs tests/unit/renderer-foundations.test.mjs tests/unit/renderer-boundaries.test.mjs tests/unit/main-kernel-startup.test.mjs`。
- `node --test tests/unit/packaging-archive-compatibility.test.mjs`：2 项通过。
- `pnpm smoke:electron`：23/23 应用 smoke 和 64/64 助手断言通过，包含 250 轮真实任务、审批/拒绝、取消、持久化崩溃恢复以及不重复执行工具；耗时 222.95 秒。
- `pnpm audit --json`：退出 0，未发现漏洞；基线的 21 项高危和 1 项中危已消除。

LSP 对本阶段 JSON/YAML/JS 的主动探测返回 0 个诊断，但 3 个文件均为无法确认干净的 silent/push-only 结果；以实际构建、运行和测试为验收依据。pnpm 12 提醒 `ignoredOptionalDependencies` 将在 pnpm 13 弃用，本次不迁移到 13，也不关闭该提示。

本地证据：`.artifacts/dependency-upgrade/infrastructure/`。用户数据未迁移；没有执行远程推送或发布。

依据：

- https://nodejs.org/en/blog/release/v26.15.0
- https://releases.electronjs.org/release/v45.7.0
- https://github.com/pnpm/pnpm/releases/tag/v12.29.0
- https://raw.githubusercontent.com/electron-userland/electron-builder/master/CHANGELOG.md
- https://raw.githubusercontent.com/nodejs/node-gyp/v13.2.0/CHANGELOG.md
- https://github.com/isaacs/node-tar/blob/main/CHANGELOG.md
