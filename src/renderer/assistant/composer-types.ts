import type {RunInputKind} from './session-store';
import type {ChatAttachment, ChatRunMode} from '../../shared/types';
import type {AssistantComposerDraft, AssistantComposerDraftUpdater} from './composer-draft';

/**
 * Composer (T4.5). Written fresh for the new shell (D3: the input area is redone, only the
 * rich *rendering* is reused), but the three pieces of real logic it needs are the ported
 * ones rather than re-inventions:
 *
 *   - `detectComposerTrigger` / `applyComposerCompletion` for the `/skill` completion,
 *     including the whitespace-aware caret arithmetic that is easy to get subtly wrong (the
 *     trigger also detects `@file`, which is **not** wired yet — no file suggestion list is
 *     rendered);
 *   - `parseSlashSkillCommand`, which both **consumes** the `/skill` tokens from the text
 *     and yields `explicitSkillIds` — and deliberately falls back to plain text for
 *     something like `/usr/bin/env`, so a message can never be swallowed by command
 *     parsing;
 *   - `createFileAttachment` for selected/pasted/dropped images and documents (base64
 *     `data` payloads, no object URLs; only images have a `data:` preview).
 *
 * Keys follow the legacy shell exactly (Enter sends, Shift+Enter newlines, ⌘Enter sends)
 * because that habit is the one thing users bring with them.
 *
 * ## The two toggles that would fit here are not here
 *
 * 联网搜索 and 深度思考 switches are not portable: `chatStartRunRequestSchema` has no
 * thinking or web-search field — the run
 * request carries `input` / `mode` / `threadId` / `workflowHint` / `researchProjectId` /
 * `attachments` / `explicitSkillIds` and nothing else. Main resolves workspace and execution
 * authority from trusted context, so the renderer has no control for those fields. A switch
 * that never reaches the backend is a control that lies, so the row carries
 * the one run-shape choice the contract does have (`mode`: 对话 / 任务) instead, and
 * capability stays where it is actually enforced — `enabledCapabilities` on the request and
 * the run's own manifest (with the approval cards as the surface that shows it).
 *
 * 联网搜索 in particular is not a switch in this build at all: a run either has the web
 * tools per its manifest or it does not.
 *
 * 正文独占一行，模式与发送操作放在下一行，默认模型另占一行。
 * 窄列优先截断模型名，保留输入和发送操作的完整空间。
 */

export type ComposerSkill = { id: string; name: string };

/**
 * 输入区可以选择的默认模型（P10，从助手头部挪下来）。
 *
 * 只带选择器要显示的东西：键（`provider:model`）、显示名、provider 分组名、是否启用。
 * 数据来自 `settings.get` 的快照，写入走 `settings.setDefaultModel` 这条只改一个字段的窄通道
 * ——不再像旧头部那样只是「去设置中心」的跳转。
 */
export type ComposerModel = {
  key: string;
  label: string;
  providerId: string;
  providerLabel: string;
  enabled: boolean;
};

export type AssistantComposerProps = {
  mode: ChatRunMode;
  onModeChange: (mode: ChatRunMode) => void;
  /**
   * 默认模型选择器。
   *
   * 读设置期间也照样渲染（选项为空、标签是「读取模型…」）：占位符换成不可点的一行可会让
   * 「读取中」看起来像「没配置」，而读取失败时用户真正要做的事（去设置页检查 provider）
   * 需要一个能点开的入口。
   */
  model: {
    label: string;
    currentKey: string | null;
    choices: ComposerModel[];
    pending: boolean;
    error: string | null;
    onSelect: (key: string) => void;
    onOpenSettings: () => void;
  };
  skills: ComposerSkill[];
  draft: AssistantComposerDraft;
  onDraftChange: (update: AssistantComposerDraftUpdater) => void;
  /** False when the current default model cannot take images (or no model is configured). */
  imageInputSupported: boolean;
  sending: boolean;
  stopping?: boolean;
  running: boolean;
  /**
   * The run is suspended on an **approval** interrupt: the decision belongs to the card, so the
   * input is locked and neither 发送 nor 停止 is offered. (A question suspend is different — it
   * sets `replyMode` instead, because the typed text *is* the answer.)
   */
  suspended?: boolean;
  /**
   * The run is suspended on a **question** interrupt, so this text is an answer rather than a
   * new prompt: the input stays enabled and the submit button says 回复. (An approval interrupt
   * leaves the input disabled — that decision belongs to the card.)
   */
  replyMode: boolean;
  onSend: (input: {
    text: string;
    attachments: ChatAttachment[];
    /** From `/skill` tokens, which are consumed out of `text` by the parser. */
    explicitSkillIds: string[];
    /** Bound at submit time; never turn a late correction into a new run. */
    runInputKind?: RunInputKind;
  }) => Promise<boolean>;
  onStop: () => void;
  /**
   * Text handed in from another surface (P9's 「用助手整理记忆」).
   *
   * Keyed by `nonce`, not by content: the same prompt twice must still replace whatever the user
   * typed, and a re-render with the same nonce must not. The hand-off only fills the input — it
   * never sends, because the user decides whether to ask.
   */
  seed?: { text: string; nonce: number; mode?: 'append' } | null;
  /**
   * Called once the seed has been written into the input.
   *
   * The owner drops it, so closing and reopening the assistant (the shell remounts the composer
   * when the panel becomes visible) cannot replay a prompt the user already sent.
   */
  onSeedConsumed?: (() => void) | undefined;
};

/**
 * 输入区只保留两种运行形状（P10）。
 *
 * 计划模式从界面上删掉了：它的产物（一份计划）在助手列里没有对应的呈现与继续执行入口，
 * 选了它等于把一轮运行推进一个界面兑现不了的状态。`chat` 与 `task` 的差别是可见的
 * ——任务模式的运行会进任务看板，所以这两项留下。共享契约里的 `'plan'` 成员仍被主进程的
 * 运行快照使用（历史数据、`runExecutionModeSchema`），这里只是不再提供入口。
 */
