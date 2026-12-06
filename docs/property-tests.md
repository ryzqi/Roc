# 历史 Bug 属性测试

历史修复的行为由 `fast-check` 生成输入和操作序列，通过现有 `node:test` 执行。失败会自动收缩反例，并打印 seed、path 和最小输入。原来的示例回归继续保留；属性测试补充可变化的数据、时序、分块、主题、布局和故障组合。

## 运行

所有命令从仓库根目录执行，使用 `.node-version` 指定的 Node 和 `package.json` 的 `packageManager` 指定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/research/prepare.ts --arch arm64 --output .runtime/research-toolchain/darwin-arm64
node scripts/research/manifest.ts --root .runtime/research-toolchain/darwin-arm64
pnpm test:property
```

完整套件要求 macOS arm64、Electron、Xcode 命令行工具、可用的 Metal 设备、项目锁定的 Python 入口和离线科研工具链。原生属性会实际运行 Metal 内核、签名隔离应用、并发启动进程守卫、编译含 `inputenc` 的 TeX 并读取 PDF。缺少依赖时测试明确失败。已有工具链无需重复准备；`ROC_WRITING_TEST_TOOLCHAIN` 可以指定另一份符合清单的工具链根目录。

`pnpm test:property` 先检查历史修复与属性的双向映射，再串行运行 unit、Electron 和原生属性。它也包含现有启动 IPC 测试中的生成延迟属性。macOS PR 工作流在构建 renderer、准备工具链后执行该命令。`pnpm test:unit` 和 `pnpm test:renderer` 也分别发现各自目录内的属性。

日常只运行受影响的文件即可，例如：

```sh
node --test tests/unit/properties/core-runtime.test.mjs
node --test tests/renderer/properties/historical-ui.test.mjs
pnpm check:properties
```

默认每项属性执行 100 个案例。Electron、真实子进程和编译属性在各自注册处使用较小的默认次数，以控制运行成本；保留的历史反例通过 `examples` 优先执行，并计入运行次数。测试使用隔离目录、数据库或用户资料，并在退出时清理。

## 复跑与扩大样本

使用失败输出中的 seed 和 path，并用完整、唯一的属性名选中一项：

```sh
FC_SEED=123 FC_PATH='0:1' node --test \
  --test-name-pattern='recovery duration is measured from the first failure at any absolute run age' \
  tests/unit/properties/core-runtime.test.mjs
```

这里的 seed 和 path 仅为参数示例，复现时应替换为实际失败值。`FC_PATH` 会作用于当前进程注册的每项属性，因此必须先选中单项，不能直接把某项的 path 用于整个套件。

增加廉价属性的样本数可用：

```sh
FC_RUNS=500 FC_SEED=42 node --test tests/unit/properties/core-runtime.test.mjs
```

`FC_RUNS` 覆盖各项的默认次数，包括原生编译和浏览器属性；按需要选择文件，避免无意扩大昂贵操作。

## 历史覆盖范围

[可检查的覆盖清单](../tests/property-regressions.json) 固定了盘点时的完整 HEAD、每条修复提交、行为不变量和具体属性。范围是该 HEAD 全部可达历史中能从提交标题或正文识别的非 merge 修复；合并重复、仅提及固定样本或基线的提交已排除。这份盘点不证明其他功能或性能提交中没有隐含修复。

本次盘点包含 107 条修复提交：105 条活动修复映射到 139 项生成属性，另有 2 条已停用。跨模块修复可以对应多项属性，同一合同的连续修复也可以由一项属性共同守护。宽泛的修复提交按实际执行的行为列出覆盖；例如 `1d6865c` 覆盖审批、搜索互斥、时间线、检查器关闭、表单、菜单定位、设置导航和布局等合同，其余仅涉及页面外观的约束未计入生成覆盖。

已删除实现的两条修复保留 `retired` 记录、删除提交与原因：`c2557f8` 的 Ovis order-zero 审计器，以及 `c99076c` 的历史图像评分器。两者在 `d4417da` 删除。现行结构回放属性不能替代这两个历史脚本，因此不将它们计作运行覆盖。

已被替代的 renderer 迁移脚本由当前 foundation guard 的生成夹具守护，清单明确记录这个边界。编译属性使用锁定的真实 TypeScript 编译器，每次编译完整源码树和生成的消费者，检查 IPC 方法组合、三种菜单锚点、Schema 输出类型及非法调用的类型拒绝。类型拆分修复也保留当前运行合同属性；这些检查不证明编译器的内存上界。外部服务使用受控响应或本地边界，不代表公网可用性、模型质量或所有真实工作负载。

`check:properties` 验证活动修复都有可发现的属性、属性中的提交都进入清单，且文件名和属性名一致。它只证明映射完整；测试判据是否正确仍需代码审查和实际运行。

## 新增修复

1. 在 `tests/unit/properties/`、`tests/renderer/properties/` 或 `tests/integration/properties/` 添加属性，通过 [property-support.mjs](../tests/property-support.mjs) 的 `property` / `asyncProperty` 注册。提交数组和属性名使用静态字符串，便于检查覆盖映射。
2. 生成影响故障的数据或操作顺序，调用生产实现，用独立的判据断言行为。保留发现过的最小反例，避免只重复实现内部算法。
3. 将修复提交、行为不变量、属性文件和完整名称加入清单；跨模块修复可对应多项属性。删除实现时记录真实删除证据，不添加永远通过的占位测试。
4. 运行该属性、相关示例回归和 `pnpm check:properties`。修改原生或浏览器行为时，执行对应真实运行检查。
