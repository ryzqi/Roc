# Roc 前端页面空间与苹果级动效系统可执行重构方案

- **目标仓库**：[ryzqi/Roc](https://github.com/ryzqi/Roc)（Electron 45.3.4 / React 19.3 / Tailwind CSS v4 / Motion 14.14 / Floating UI / Radix Dialog / Virtuoso）
- **基线范围**：渲染层 `src/renderer/` 共 296 个 `.tsx`、133 个 `.ts`、30 个 `.css`（约 4.4 万行代码），基线验证参考 [docs/ux-motion/validation.md](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fdocs%2Fux-motion%2Fvalidation.md) 与 [docs/ux-motion/motion-contract.md](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fdocs%2Fux-motion%2Fmotion-contract.md)
- **适用对象**：可直接作为研发拆单文档或交给 Codex / Pi 等编程 Agent 按 Wave 1 → Wave 4 顺序执行的工程规格书

## 1. 全仓源码审计结论与核心根因

当前 [ryzqi/Roc](https://github.com/ryzqi/Roc) 在 P0–P6 阶段已建立壳体与动效基础（[motion.ts](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2Fmotion.ts)、[AnchoredPopover.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2FAnchoredPopover.tsx)、[SelectionIndicator.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FSelectionIndicator.tsx)、[AnimatedCount.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FAnimatedCount.tsx)、[CopyFeedbackIcon.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FCopyFeedbackIcon.tsx)），但业务主页面仍存在三大结构性问题：

1. **下拉框与行内折叠块泛滥**：全仓存在 **142 处 `<select>` / `<SelectField>`**（90 文件，仅 2 文件使用共享 `SelectField`）、**217 组 `<details>`**（442 个标签，114 文件）与 **152 处 `aria-expanded` 展开控制**（58 文件）。其中 `artifacts/`（77 `<select>` + 98 `<details>`）与 `literature/`（39 `<select>` + 93 `<details>`）占全仓 85%。
2. **展开瞬间强改布局轨道导致页面剧烈跳动**：多处 CSS 在 `<details open>` 时改写 `grid-column`、`order` 与 `flex-basis`，并在主阅读区正上方动态插入 `max-height: 32%~42%` 的内联面板；同时 [index.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fstyles%2Findex.css) 第 453 行让全部 `<details>` 零时长突变，且多数滚动容器缺少 `scrollbar-gutter: stable`。
3. **体验原则与动效语言未收口到业务层**：同一“浮层打开”存在 3 套曲线（`--ease-standard`、`--ease-soft`、`spring(bounce:0)`）；同一“按钮按下”存在 3 套手感（`scale(.97)`、`translateY(1px)`、仅改底色）；**19 个业务文件**含无确认也无撤销的移除/清空按钮；**64 个文件**暴露内部字段与术语；5000 增量流式场景 RAF P95 达 **25.2ms**（超 20ms 预算，`Layout` 耗时 1224.5ms / 367 次）。

### 1.1 布局跳动 6 处直接根因清单

| 编号 | 精确文件与行号 | 现状代码 / 结构 | 导致的跳动现象 |
| --- | --- | --- | --- |
| L1 | [reading.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Freading.css) L23–25 | `.reading-paper-header-actions:has(> details[open]) { grid-column: 1 / -1; }` 与 `.reading-paper-details[open] { grid-column: 1 / -1; }` | 点开“文献信息”时动作区从第 2 列撑满整行，页眉突然折行，整片阅读区下砸 |
| L2 | [reading.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Freading.css) L156 | `:is(.reading-navigation, .reading-pdf-navigation, .reading-pdf-tools-bar) > .reading-disclosure[open] { flex: 1 0 100%; order: 1; }` | 点开“工具”时按钮原地瞬移到下一行（`order: 1`），兄弟按钮横向错位，下方 PDF/正文垂直跳动 |
| L3 | [rag-studio.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Frag-studio.css) L55 | `.rag-result-details[open] { flex-basis: 100%; }` | 展开“检索详情”时打断所在 Flex 行并推挤同排操作控件 |
| L4 | [reading.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Freading.css) L32–40 & [discovery-workspace.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Fdiscovery-workspace.css) L2 | `.reading-resource-panels (max-height: 38%)`、`.reading-document-controls (32%)`、`.reading-translation-region (32%)`、`.radar-controls (42%)` | 在阅读主区正上方动态插入高占比区块，挤压主内容高度并改变当前阅读滚动位置 |
| L5 | [StageArtifactInspector.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fartifacts%2FStageArtifactInspector.tsx) L47–69, L172–324 | 10 个独立 `useState(false)` 布尔开关（生产文件、外部协作、论证大纲、变更影响、引用覆盖、数值审核、图稿审核、审稿矩阵、投稿检查、公开导出）纵向堆叠 | 任意展开都会把下方入口顶出视口，连续展开 2–3 项后形成手风琴迷宫 |
| L6 | [index.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fstyles%2Findex.css) L345, L453 & [activity-shell.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fassistant%2Fblocks%2Factivity-shell.tsx) L136–143 | 原生 `<details>` 0ms 瞬开而箭头 150ms 旋转；仅 6 份 CSS 声明 `scrollbar-gutter: stable` | 视觉上箭头平滑但内容硬跳；内容高度跨过容器阈值时滚动条突现引起整列横向抖动 |

## 2. 空间布局原则与基础控件原语重构

### 2.1 四条不可违背的布局铁律

1. **主视口几何锁死（Zero-Reflow Primary Viewport）**：PDF 阅读区、Markdown/LaTeX 编辑区、助手对话流、知识图谱与终端的顶部 Y 坐标与宽度不得因辅助信息展开而跳动。所有二级工具与元信息必须进入 **锚定浮层（FloatingPortal）** 或 **右侧固定宽度的 Inspector 分页槽**。
2. **禁止在展开态改写轨道与顺序**：全站禁止 `:has(> details[open]) { grid-column: ... }`、`[open] { order: ... }`、`[open] { flex-basis: 100% }`。
3. **滚动槽预留与布局隔离**：所有可滚动面板统一挂载 `.ui-scroll-region`（含 `scrollbar-gutter: stable; overscroll-behavior: contain; min-height: 0; min-width: 0;`），独立列表项和折叠块补充 `contain: layout style`。
4. **按选项基数严格选型**：禁止无脑使用 `<select>` 或 `<details>`，严格按下方控件矩阵选型。

### 2.2 控件替换决策矩阵

| 场景类型 | 现有实现 | 目标共享原语 | 新增 / 改造文件 |
| --- | --- | --- | --- |
| 2–4 项单选切换（视图、层级、筛选） | 裸 `<select>` | `SegmentedControl`（固定高 `32px`，内置 `SelectionIndicator`） | 新增 `src/renderer/shared/SegmentedControl.tsx` |
| 5–15 项单选 / 带分组或搜索 | 89 文件裸 `<select>` | `SelectMenu`（封装现有 [AnchoredPopover.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2FAnchoredPopover.tsx)，>8 项自动启用内置过滤输入框，支持键盘上下键与 `Typeahead`） | 新增 `src/renderer/shared/SelectMenu.tsx` |
| 工具栏次级操作 / 筛选选项面板 | 工具栏内 `<details>` | `AnchoredPopover`（脱离文档流渲染，触发器原位不动，二次点击或 `Esc` 原路收起） | 复用 [AnchoredPopover.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2FAnchoredPopover.tsx) |
| 独立纵向列表项详情（助手工具调用、审核记录） | 0ms 突变 `<details>` | `DisclosurePanel`（受控开关 + `grid-template-rows: 0fr → 1fr` 仅用于独立流式卡片，配合内部淡入与同步旋转箭头） | 新增 `src/renderer/shared/DisclosurePanel.tsx` |
| 窄窗设置/管理导航（`<720px`） | [SettingsModal.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fsettings%2FSettingsModal.tsx) L389–409 双 `<select>` | 置顶搜索 + 单行横向可滚药丸栏（带 `SelectionIndicator` 与左右渐隐遮罩） | 改造 [SettingsModal.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fsettings%2FSettingsModal.tsx) & [settings-layout.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fsettings%2Fsettings-layout.css) |

### 2.3 新增基础原语接口规范（可直接实现）

#### A. `src/renderer/shared/SegmentedControl.tsx`

```tsx
export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
};

export type SegmentedControlProps<T extends string> = {
  ariaLabel: string;
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (next: T) => void;
  size?: 'compact' | 'default'; // 28px | 32px
  testId?: string;
};
```

实现要点：
- 容器固定高度（`h-[var(--control-height-compact)]` 或 `h-[var(--control-height)]`），内部每个按钮 `relative z-0 whitespace-nowrap`。
- 选中项渲染 `<SelectionIndicator layoutId={id} className="inset-0 -z-10 rounded-chip bg-[var(--overlay-active)]" />`，实现苹果风格平滑滑块。
- 键盘支持 `ArrowLeft` / `ArrowRight` / `Home` / `End` 切换，完整保留 `role="radiogroup"` + `role="radio"` + `aria-checked`。

#### B. `src/renderer/shared/SelectMenu.tsx`

```tsx
export type SelectMenuOption<T extends string> = {
  value: T;
  label: string;
  description?: string;
  group?: string;
  disabled?: boolean;
};

export type SelectMenuProps<T extends string> = {
  label: string;
  value: T;
  options: ReadonlyArray<SelectMenuOption<T>>;
  onChange: (next: T) => void;
  placeholder?: string;
  searchable?: boolean; // 默认 options.length > 8 自动开启
  disabled?: boolean;
  testId?: string;
};
```

实现要点：
- 底层直接复用 `AnchoredPopover`（`strategy: 'fixed'` + `FloatingPortal` + `flip` + `shift` + `size`），彻底杜绝任何文档流重排。
- 触发器使用 `.ui-press`，右侧带 `ChevronDown`（展开时 `rotate-180`，`150ms` 与浮层同步）。
- 选中项右侧带 `Check` 图标；重新打开时自动 `scrollIntoView({ block: 'nearest' })` 到当前选中项。

#### C. `src/renderer/shared/DisclosurePanel.tsx`（仅用于独立纵向卡片，严禁放进工具栏）

```css
/* 追加至 src/renderer/styles/index.css */
.ui-disclosure-body {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  transition:
    grid-template-rows var(--duration-disclosure) var(--ease-apple-out),
    opacity var(--duration-fast) var(--ease-standard);
}
.ui-disclosure-body[data-open='true'] {
  grid-template-rows: 1fr;
  opacity: 1;
}
.ui-disclosure-body[data-open='false'] {
  transition-duration: var(--duration-fast), var(--duration-removal);
  transition-timing-function: var(--ease-exit), var(--ease-exit);
}
.ui-disclosure-inner {
  min-height: 0;
  overflow: hidden;
}
```

约束：虚拟列表（`react-virtuoso`）内的大体量折叠块继续保留即时高度或仅对可视区短内容启用 `DisclosurePanel`，避免触发 Virtuoso 逐帧高度重测。

## 3. “复杂留给系统”8 项体验原则全仓整改清单

### 原则 1：系统能判断的，不留给用户

- **[ModelsSection.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fsettings%2Fsections%2FModelsSection.tsx) L158**：用户输入 Base URL（如 `api.openai.com`、`api.anthropic.com`、`openrouter.ai`、`localhost:11434`）或 API Key 前缀（`sk-ant-` 等）时，自动推断 `provider.type` 并在标签旁显示“已自动识别协议”，仅在“高级选项”浮层中保留手动覆盖，移除首屏强制下拉框。
- **[PaperReader.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FPaperReader.tsx) L719, L883, L889**：移除“解析块位置”原生 `<select>`——改为点击正文段落自动定位 PDF 对应页框（反向点击 PDF 块高亮正文）；“结构化阅读分类”（4 项以内）改为顶部 `SegmentedControl`；“跳转章节”改为阅读器左侧/浮层大纲目录（`AnchoredPopover`）。
- **[WikiPages.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FWikiPages.tsx) L61–67, L162–164**：列表顶部的“筛选知识层级”“筛选页面模板”合并为单行筛选条（层级用 `SegmentedControl`，模板用 `SelectMenu`）；新建页面时根据当前上下文（来自单篇论文 / 主题检索 / 多篇对比）自动预设页面类型与模板，默认隐藏这两个下拉框，提供“更改模板”轻量入口。

### 原则 2：此刻没用的，就不出现

- **[PaperReader.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FPaperReader.tsx) L587–604**：删除页眉并排的 5 个常驻按钮（发现、学术关联、资源、HuggingFace、OpenReview）。重构为右侧固定 `ReaderInspector` 的 4 个按需标签页：`笔记`、`证据与引用`、`关联网络`（聚合发现 + 学术关联）、`外部资源`（仅当存在或支持检索 HF/OpenReview/代码库时显示计数徽章）。
- **[StageArtifactInspector.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fartifacts%2FStageArtifactInspector.tsx) L47–69**：按 `snapshot.artifact.kind` 与 `snapshot.stage.status` 过滤并聚合为 **3 个顶部 Tab**：
  - `内容与大纲`（正文 + 论证大纲）
  - `核验与关系`（依据工件类型仅展示当前阶段适用的引用覆盖、数值审核、图稿一致、关系管理、变更影响）
  - `协作与交付`（仅在稿件/可交付阶段出现：外部协作、审稿矩阵、投稿检查、公开导出、生产产物）
- **只读与空态收敛**：所有 `snapshot.projectStatus === 'archived'` 或 `writable === false` 状态下，不展示禁用状态的编辑/删除按钮，顶部仅以单一只读状态标签说明。

### 原则 3：能替人做的，就直接做

- **[PaperReader.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FPaperReader.tsx) L731**：文献尚未 `ready` 时不再把解析状态藏进 `<details>` 让用户点开查看；进入页面后直接在阅读区上方显示单行 28px 静默状态条（复用 `StatusBadge` + 真实阶段进度），解析完成后自动淡出状态条并交接可交互阅读态。
- **[ExportPublicationEditor.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fartifacts%2FExportPublicationEditor.tsx) & [MonitorEditor.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FMonitorEditor.tsx)**：打开新建表单时自动从当前项目元信息、已有作者列表、最近使用的期刊/数据源预填默认值，用户仅需微调差异项。

### 原则 4：同一件事，处处一样

- **统一选择控件**：将 89 个文件中的 142 处 `<select>` 按基数收口到 `SegmentedControl`（2–4 项）或 `SelectMenu`（5+ 项），废弃散落手写样式。
- **统一加载与状态表达**：将 28 个文件中手写的 `animate-spin` 统一替换为 [ActionButton](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2Fform-ui.tsx)（按钮操作态）或 [StatusBadge](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FStatusBadge.tsx)（状态胶囊）。
- **统一复制反馈**：以下 12 个文件全部接入 [CopyFeedbackIcon.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FCopyFeedbackIcon.tsx)，统一 140ms 图标缩放交叉切换与 2s 自动复位：
  - `src/renderer/assistant/blocks/code-block.tsx`（L119, L128）
  - `src/renderer/assistant/blocks/message-row.tsx`（L241）
  - `src/renderer/canvas/files/FilePreview.tsx`（L14, L28, L118, L330）
  - `src/renderer/literature/LibraryList.tsx`（L354, L560, L618, L620）
  - `src/renderer/literature/PaperReader.tsx`（L369, L431, L899, L1049）
  - `src/renderer/literature/PdfReadingTools.tsx`（L71, L90, L91）
  - `src/renderer/literature/RagStudio.tsx`（L692）
  - `src/renderer/literature/WikiView.tsx`（L337, L342）
  - `src/renderer/literature/DiscoveryCandidatePreview.tsx`（L37）
  - `src/renderer/settings/sections/AppSections.tsx`（L53, L55, L150, L152）
  - `src/renderer/artifacts/CollaborationExternal.tsx`（L139）
  - `src/renderer/artifacts/production/ExperimentResultDerivation.tsx`（L90, L91, L112, L114）

### 原则 5：按下去有回应，再按能收回

- **瞬时按压反馈**：全站所有可交互按钮（含工具栏、顶栏、列表动作、Tab、分段器）统一绑定 `.ui-press`（`scale: 0.97`，`90ms`）。删除 [chrome.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2Fchrome.css) L22 的 `transform: translateY(1px)`。
- **可逆与可中断**：所有 `AnchoredPopover` / `SelectMenu` / 抽屉支持再次点击触发器或按 `Esc` 立即反向收起；动画进行中反向操作不排队、直接从当前插值点折返，逻辑关闭瞬间置 `inert` 并立即归还焦点。

### 原则 6：不打断人手上的事

- **阅读与笔记并行**：重构 [reading.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2Freading.css) L130–148——在 `800px–1100px` 中窄窗下，点击“笔记”改为右侧覆盖式抽屉（半透明轻遮罩，保留底层阅读滚动位置与选区），不再暴力 `display: none` 隐藏 `.reading-primary` 与页眉。
- **局部翻译不顶飞正文**：将 [PaperReader.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fliterature%2FPaperReader.tsx) 的 `.reading-translation-region` 从顶部 32% 挤压区改为右侧对照分栏（宽屏 50/50 固定分屏，窄窗滑入抽屉），切换翻译时原文滚动锚点保持不动。

### 原则 7：常用的好做，会丢东西的难误碰

源码审计确认以下 **19 个文件**存在无 `ConfirmDialog` 且无撤销保护的移除/清空按钮，按风险分为两级处理：

- **A 级（可恢复草稿/列表移除 → 接入共享 6 秒 `Undo` Toast，复用 `LibraryList` 模式，不打断操作）**：
  - `src/renderer/artifacts/ArtifactArgumentOutline.tsx`（L110 移除此主张、L125 移除章节）
  - `src/renderer/artifacts/CollaborationExternal.tsx`（L81 移除此指标、L87 移除文件）
  - `src/renderer/artifacts/ExportPublicationEditor.tsx`（L81 移除作者）
  - `src/renderer/artifacts/FigureConsistencyBindingFields.tsx`（L90 清空待加入图稿映射）
  - `src/renderer/artifacts/FigureConsistencyEditor.tsx`（L48 移除此图稿映射）
  - `src/renderer/artifacts/IdeaPlanFields.tsx`（L43 移除指标、L76 移除对比）
  - `src/renderer/artifacts/JournalEditor.tsx`（L123 移除这条规则）
  - `src/renderer/artifacts/ResponseMatrixEditor.tsx`（L95 移除未保存意见）
  - `src/renderer/artifacts/ResponseMatrixRow.tsx`（L73 移除此位置、L114 清空待关联位置）
  - `src/renderer/artifacts/ReviewExtractionField.tsx`（L89 移除此字段证据引用）
  - `src/renderer/artifacts/ReviewProtocolFields.tsx`（L48/L80/L93/L126 移除规则/查询/数据库/框架）
  - `src/renderer/artifacts/ReviewQualityDefinition.tsx`（L22/L52 移除评价域）
  - `src/renderer/artifacts/ReviewQualityJudgement.tsx`（L59 移除此判断证据引用）
  - `src/renderer/artifacts/ReviewStudyGroup.tsx`（L61/L63 移除报告关联/声明研究）
  - `src/renderer/artifacts/ZenodoPreparationEditor.tsx`（L38 移除作者）
  - `src/renderer/latex/ManuscriptSyncPanel.tsx`（L178 移除证据）
  - `src/renderer/literature/AcademicRadarPanel.tsx`（L164 移除订阅源）
- **B 级（批量重置 / 合并去重等高影响操作 → 接入 [ConfirmDialog.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2FConfirmDialog.tsx)，默认聚焦“取消”，按钮远离主保存区）**：
  - `src/renderer/artifacts/ArtifactExportReview.tsx`（L79 重置选择）
  - `src/renderer/artifacts/ReviewDuplicateEditor.tsx`（L81 同一报告，移除 A，保留 B）

### 原则 8：界面自己说明自己

在 64 个暴露内部字段的文件中，建立统一的界面文案映射表，**主界面一律使用科研自然语言，原始 ID/Hash 统一沉入“技术详情”次级浮层**：

| 现状暴露的内部术语 / 字段 | 面向用户的自然语言替换 | 技术原值收纳位置 |
| --- | --- | --- |
| `人工闸门` | `待你确认` / `已确认通过` | 仅状态胶囊呈现 |
| `生产文件` | `生成产物` | Tab 标题或操作按钮 |
| `快照版本` / `expectedVersion` | `基于最新修订` / `内容有更新，请重新核对` | 右上角“版本详情”浮层 |
| `sourceHash` / `BasisDigest` | `来源指纹已核验` / `来源已变动` | 仅在来源核验浮层可复制 |
| `evidenceId` / `chunkId` | 显示论文标题 + 页码/章节名（如 `Smith et al. · 第 4 页`） | 悬停或来源浮层底部小字 |
| `作业诊断` / `索引诊断` / `页面诊断` | 统一收纳为右上角 `...` 菜单内的 `查看诊断信息` | 按需打开，不占主页面 |

## 4. 苹果级动效体系：12 类“状态变化”统一规范

### 4.1 统一动效令牌与物理曲线（消除现有 3 套冲突）

修改 [tokens.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fstyles%2Ftokens.css) L162–181 与 [motion.ts](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2Fmotion.ts) L4–54，让 CSS 与 JS 严格对齐同一套苹果临界阻尼节奏：

```css
/* src/renderer/styles/tokens.css 统一动效刻度 */
:root {
  --duration-micro: 90ms;       /* 按下、悬停色变 */
  --duration-exit: 130ms;       /* 浮层/Toast/内容退场（比进场快 ~35%） */
  --duration-fast: 150ms;       /* 内容交接、图标切换、小范围位移 */
  --duration-disclosure: 180ms; /* 独立流式折叠块展开 */
  --duration-overlay: 200ms;    /* 浮层、菜单、气泡进场 */
  --duration-base: 220ms;       /* 模态窗、侧边抽屉进场 */
  --duration-number: 180ms;     /* 计数个位滚动 */
  --duration-error: 240ms;      /* 错误原位衰减微震 */
  --duration-reduced: 100ms;    /* 减少动态效果下的纯 opacity 过渡 */

  /* 全站唯一曲线集 */
  --ease-standard: cubic-bezier(0.2, 0, 0, 1);
  --ease-apple-out: cubic-bezier(0.22, 1, 0.36, 1); /* 浮层/抽屉/展开统一进场 */
  --ease-exit: cubic-bezier(0.4, 0, 1, 1);          /* 全部退场加速收束 */
}
```

必须同步修复的三处现有冲突：
1. [anchored-popover.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2Fanchored-popover.css) L25–31：进场改用 `var(--duration-overlay) var(--ease-apple-out)`，退场改用 `var(--duration-exit) var(--ease-exit)`（不再用 `--ease-standard`）。
2. [chrome.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2Fchrome.css) L72–90：顶栏原生 popover 同步使用 `var(--duration-overlay) var(--ease-apple-out)` 与 `var(--duration-exit) var(--ease-exit)`，并移除 L22 的 `translateY(1px)` 改为统一 `.ui-press`。
3. [motion.ts](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2Fmotion.ts) L45–47：`popover` / `modal` / `drawer` 弹簧保持 `bounce: 0`，`popover` 时长对齐 `0.20s`，`exit` 统一 `0.13s` + `motionEasing.exit`。

### 4.2 全站 12 类状态变化执行矩阵

| 状态变化 | 物理动效定义 | 必须补齐接入的目标文件 | 降动效（Reduced Motion） |
| --- | --- | --- | --- |
| 1. 出现 | 浮层 `opacity 0→1` + 锚点方向 `4px→0` + `scale 0.97→1`（200ms `ease-apple-out`）；抽屉边缘滑入（220ms） | 新建 `SelectMenu`、所有改造后的 `AnchoredPopover` 工具浮层 | 位移缩放归零，仅 `100ms opacity` |
| 2. 消失 | 原路逆向收束（130ms `ease-exit`）；关闭瞬间置 `inert` 并立刻归还焦点 | `AnchoredPopover`、`ModalShell`、`Undo` Toast、`WorkspacePane` | `100ms opacity` 淡出 |
| 3. 移动 / 选中 | `SelectionIndicator` 临界阻尼弹簧 `duration: 0.20, bounce: 0`；小列表（≤20）局部 `translateY` | 以下 10 个未接入文件全部接入：`SettingsModal.tsx`、`management-shell-parts.tsx`、`PaperReader.tsx`、`LiteratureHubView.tsx`、`ImportDialog.tsx`、`AcademicRadarPanel.tsx`、`SearchPaletteModal.tsx`、`composer.tsx`、`model-picker.tsx`、`FileTreeView.tsx` | 取消 `layoutId`，直接切换高亮 |
| 4. 变大小 / 展开 | 拖动分隔条 [ResizableDivider.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshell%2FResizableDivider.tsx) 保持 1:1 `RAF` 跟手零 tween；独立卡片折叠使用 `DisclosurePanel`（180ms `0fr→1fr`）+ 箭头同步旋转 | [activity-shell.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fassistant%2Fblocks%2Factivity-shell.tsx)、`StageArtifactInspector` 内部子项、诊断卡片 | 取消高度插值，直接切换展开态 |
| 5. 换内容 | 新视图就绪后 150ms 交叉淡入 + `4px` 方向微移；PDF/终端/图谱不做整页缩放 | `SettingsModal.tsx`（L533 从 `0.94` 调为 `opacity: 0, y: 4`）、`ReaderInspector` 分页、`StageArtifactInspector` Tab | 纯 `100ms opacity` |
| 6. 换图标 | 同位交叉缩放 `scale 0.72→1` + `opacity`（140ms 无回弹弹簧） | 上文 12 个复制入口全接 `CopyFeedbackIcon`；顶栏主题/侧栏图标切换同步接入 | `100ms opacity` 同位替换 |
| 7. 数值跳动 | `tabular-nums` 等宽防抖 + 仅变动位垂直滚动（180ms） | 扩展 [AnimatedCount.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fshared%2FAnimatedCount.tsx) 至 `WindowChrome.tsx` L132 Git 变更数、`StickySaveBar.tsx` 未保存数、`StatusPillHeader.tsx`、`TaskCenterOverview.tsx`、`RagStudio.tsx` 命中数 | 原地等宽数字更新 |
| 8. 按下 | 全站统一 `.ui-press`：`scale: 0.97` + 背景加深（90ms `ease-standard`） | 替换 `chrome.css:22`、`reading.css:4`、`artifact-workspace.css` 按钮按压态 | `scale: 1 !important`，保留底色变化 |
| 9. 悬停 | 90ms 仅过渡 `background-color` / `color` / `border-color`；快速滚动时通过 `data-scrolling` 暂停行悬停 | 扩展 `LibraryList` 的 passive scroll-pause 机制至 `FileTreeView`、`SessionListView`、`SearchPaletteModal` | 即时或 `100ms` 颜色过渡 |
| 10. 加载 | 150ms 防闪烁延迟骨架屏 + 1.8s 轻呼吸 `opacity`；禁止流式正文逐字加动画 | 28 文件手写 `animate-spin` 收口至 `ActionButton` / `StatusBadge` | 停用循环动画，显示静态状态文案 |
| 11. 完成 | 仅真实回执触发：140ms 切换静态对勾 + `TransientStatus` 2.5s 自动收起 | `StickySaveBar`、导入/导出、保存回执、复制反馈 | 静态对勾 + `100ms` 显隐 |
| 12. 出错 | 内联错误区平滑展开 + 新错误原位 `±3px` 衰减微震（240ms）；错误常驻可重试 | 表单校验失败、`SettingsModal` 保存错误、助手/导入失败提示 | 取消微震，保留 `role="alert"` 与警示图标 |

## 5. 5000 增量流式满帧优化与跨环境适配

### 5.1 攻克实测唯一未达标瓶颈（25.2ms → <16ms）

根据 [docs/ux-motion/validation.md](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fdocs%2Fux-motion%2Fvalidation.md) L372–375 实测，5000 历史 + 5000 流式增量场景 RAF P95 为 **25.2ms**，其中 `Layout` 耗时 **1224.5ms（367 次）**，根因是 [streaming-markdown-view.tsx](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fassistant%2Fblocks%2Fstreaming-markdown-view.tsx) 对累积全文反复解析与重排。

可执行改造方案：
1. **块级切片 + `React.memo` 冻结**：按双换行符与围栏代码块边界（`` ``` ``）将流式文本切分为 `settledBlocks[]`（已闭合段落/代码块/列表）与 `tailBlock`（当前正在输出的最后一块）。仅 `tailBlock` 随 token 增量重渲染，`settledBlocks` 通过 `React.memo` 零重算、零 DOM 变更。
2. **帧合并节流**：流式文本更新通过 `requestAnimationFrame` 合并（每帧最多触发一次 React commit），避免单帧内多个 SSE chunk 引起重复 Layout。
3. **CSS 渲染边界隔离**：为每条历史消息行与已闭合块添加 `contain: content;`（或对非活跃历史行使用 `content-visibility: auto; contain-intrinsic-size: auto 96px;`），确保单帧 Layout 仅局限于末尾活跃块。

### 5.2 深浅色主题与宽窄窗适配硬约束

- **深浅色双主题验证**：`SegmentedControl`、`SelectMenu`、`DisclosurePanel` 全部只读取 [semantic-tokens.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fstyles%2Fsemantic-tokens.css) 与 [tokens.css](https://www.google.com/search?q=https%3A%2F%2Fgithub.com%2Fryzqi%2FRoc%2Fblob%2Fmain%2Fsrc%2Frenderer%2Fstyles%2Ftokens.css) 的语义令牌（`--surface-overlay`、`--overlay-hover`、`--overlay-active`、`--border-default`、`--shadow-popover`），自动兼容 `dark` / `light` / `paper`、`data-high-contrast="true"` 与 `data-forced-colors="true"`。
- **宽窄窗断点一致性**：
  - 宽屏（`≥1200px`）：三栏常驻，阅读器右侧 Inspector 固定 `320px–360px` 分栏，主文区锁定不跳动。
  - 中窄窗（`720px–1199px`）：左右辅助栏切为覆盖式抽屉（`WorkspacePane[data-floating='true']`），`PaperReader` 笔记与资源改为右侧抽屉不隐藏主正文。
  - 超窄窗 / 200%–400% 原生缩放（`<720px`）：`SettingsModal` 启用单行横向可滚药丸导航替代双 `<select>`；所有 `AnchoredPopover` 依赖 `size` 中间件自动钳制在可视区域内，零横向溢出。

## 6. 四阶段可执行实施路线（Wave 1 – Wave 4）

| 波次 | 执行任务清单（精确文件） | 阶段验收标准与运行命令 |
| --- | --- | --- |
| **Wave 1 · 止血与原语** | 1. 删除 `reading.css` L23–25, L156 与 `rag-studio.css` L55 的展开跳动规则<br>2. 统一 `tokens.css` / `motion.ts` / `anchored-popover.css` / `chrome.css` 曲线与 `.ui-press`<br>3. 全站滚动容器补齐 `scrollbar-gutter: stable`<br>4. 新增 `SegmentedControl.tsx`、`SelectMenu.tsx`、`DisclosurePanel.tsx` 与单元测试 | `pnpm typecheck && pnpm build`<br>`pnpm audit:motion`（0 violations）<br>`ROC_SMOKE_TARGET=dist pnpm audit:layout`（0 cut） |
| **Wave 2 · 核心重灾区重构** | 1. 重构 `PaperReader.tsx`：移除顶部 5 开关与 4 原生 `<select>`，收敛至右侧 `ReaderInspector` Tab 与顶部 `AnchoredPopover` 工具浮层<br>2. 重构 `StageArtifactInspector.tsx`：10 布尔开关合并为 3 个阶段 Tab<br>3. 重构 `WikiPages.tsx`、`RagStudio.tsx`、`ArtifactRelations.tsx`、`MonitorHistory.tsx`<br>4. 重构 `SettingsModal.tsx` 窄窗双 `<select>` 为单行药丸栏 | 单页原生 `<select>` ≤ 1；展开任意工具/浮层主视口 `CLS = 0`<br>`pnpm test:renderer` 涉及阅读/工件/设置/Wiki 套件全绿 |
| **Wave 3 · 8 项原则全仓收口** | 1. 为 19 个无保护破坏性操作文件分级接入 6 秒 `Undo` Toast（17 文件）与 `ConfirmDialog`（2 文件）<br>2. 按词表清理 64 个文件暴露的内部字段与技术黑话<br>3. 剩余业务文件中的 `<select>` 批量迁移至 `SegmentedControl` / `SelectMenu`<br>4. 28 文件手写 `animate-spin` 收口至 `ActionButton` / `StatusBadge` | 全仓无保护破坏性操作 = 0；主界面暴露 `expectedVersion`/`sourceHash` = 0；`pnpm test:unit && pnpm test:renderer` 全绿 |
| **Wave 4 · 苹果级动效与长流满帧** | 1. 10 个 Tab/导航文件全量接入 `SelectionIndicator`<br>2. 12 个复制文件全量接入 `CopyFeedbackIcon`；5 处计数器接入 `AnimatedCount`<br>3. `activity-shell.tsx` 接入 `DisclosurePanel` 解决箭头与正文割裂<br>4. `streaming-markdown-view.tsx` 实施块级 memo 化 + RAF 合并 + `contain: content` | 5000 增量流式 RAF P95 < 16ms；全场景 `>=50ms` 长任务 = 0；深浅/宽窄/缩放/降动效全通过 |

### 6.1 交付前必跑量化验证命令

在仓库根目录顺序执行，全部通过且指标达标方可合并交付：

```bash
# 1. 类型检查、生产构建与静态动效/设计规则审计
pnpm build
pnpm audit:design
pnpm audit:motion

# 2. 单元与渲染层回归测试
pnpm test:unit
pnpm test:renderer

# 3. 跨主题、8 种窗口尺寸、125%–400% 缩放与降动效零裁切审计
ROC_SMOKE_TARGET=dist pnpm audit:layout

# 4. 动效帧率、拖拽写入与降动效 5 轮量化压测（输出新路径，不覆盖旧基线）
node scripts/performance/bench-ui-motion.mjs docs/ux-motion/after-refactor-motion.json --samples 5
node scripts/performance/bench-ui-motion.mjs docs/ux-motion/after-refactor-reduced.json --samples 5 --reduced-motion

# 5. 5000 增量长流与 20 次画布切换业务压测（验证 RAF P95 < 16ms）
node scripts/performance/bench-ui-workloads.mjs docs/ux-motion/after-refactor-workloads.json --samples 5 --idle-minutes 0
```
