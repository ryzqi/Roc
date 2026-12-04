# 视觉与动效口径

本 ADR 记录稳定的视觉和动效原则。当前尺寸、布局与偏好持久化见[设计系统](../design-system.md)和 [`tokens.css`](../../src/renderer/styles/tokens.css)；事件生命周期见[动效合同](../ux-motion/motion-contract.md)，由 [`motion.ts`](../../src/renderer/shared/motion.ts) 提供预设。

## 决定

- 视觉角色通过 Tailwind `@theme`、语义变量和组件样式依次传递。Geist 和原生中文回退共用同一字体刻度。浅深主题使用中性色与单一强调色。
- 组件按既有尺寸刻度承担角色，避免把所有元素做成卡片；当前刻度以 token 定义为准。
- 工作台布局服务于当前项目的阅读、写作和助手工作；当前栏序及响应式行为由[科研工作台](../research-workbench.md)维护。
- 动效统一使用共享预设，在既有 View Transitions、FLIP 和 `motion/react` 边界内实现；几何、打断及 reduced motion 行为遵循[动效合同](../ux-motion/motion-contract.md)。原生 `<details>` 保留键盘与读屏语义。动效用于说明状态变化，不添加装饰性等待。

## 取舍理由

保留系统控件和语义状态可减少视觉重复，并让颜色、文字、图标和动效在不同主题与辅助技术下保持一致。具体组件选择和工作台行为由专题合同维护。

## 代价

视觉或动效实现调整时，需同步核对 token、共享预设和对应交互；依赖体积由构建产物和 `pnpm check:renderer-chunks` 检查。
