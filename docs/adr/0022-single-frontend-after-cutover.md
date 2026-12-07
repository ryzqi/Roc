# 项目入口与单一工作台

## 决定

Renderer 只有 `src/renderer/` 一套实现，入口为 `AppShell` 与项目门户。不保留第二套壳、临时前端选择变量、旧视图或 testid 别名。新增项目能力必须进入现有面表、助手或检查器。

应用启动进入项目门户，不自动恢复上次项目。选择项目后才显示工作台；文件、文献与会话作为项目壳内的上下文，不另建项目外的常驻导航。深链、目录绑定和删除项目记录的行为由[工作台合同](../research-workbench.md#入口)维护。壳内导航不代表记录按项目隔离，文献共享和会话关联的实际边界见[文献库](../research-workbench.md#文献库)与[项目、会话与搜索布局](../research-workbench.md#项目会话与搜索布局)。

不恢复独立阶段页面、阶段导航或第二份任务状态。阶段推进和人工闸门由助手承载，阶段能力、服务和数据合同继续登记在 [`PARKED_CAPABILITIES`](../../src/shared/surfaces.ts)；已有操作与产物审阅复用助手和[工件检查器](../research-artifact-inspector.md)。

前端切换采用入口、目录与测试同步变更，避免代码和检查分别绑定两套界面。后端 IPC 合同独立维护；前端通过受限 preload API 使用能力。

偏好字段由 [ui-state.ts](../../src/renderer/app/ui-state.ts) 定义，存储边界由
[renderer boundary lint](../../scripts/check-renderer-boundaries.mjs) 和
[重置回归测试](../../tests/unit/renderer-ui-state-contract.test.mjs) 检查。
设置分区恢复见 [SettingsModal](../../src/renderer/settings/SettingsModal.tsx)，
首次引导和导航守卫见 [panel-controller](../../src/renderer/app/panel-controller.ts)。

## 理由与代价

双壳需要同时维护 DOM、样式、路由和测试，容易使功能改到错误入口。单壳使导航与能力归属明确，但旧页面断言需要用当前交互重新表达；无法直接复用旧 testid。

项目门户增加一次选择，明确后续文件和工具操作的目标，避免未选项目时已有隐含工作上下文。项目内侧栏占用画布宽度，当前栏序与收起规则由[工作台合同](../research-workbench.md)和[设计契约](../design-system.md)维护。

独立阶段页面会重复导航和任务状态；助手已经负责[对话驱动阶段](0020-conversation-drives-stages.md)，工件检查器提供产物与来源的独立审阅。当前检查入口见[开发指南](../development.md)。
