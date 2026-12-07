import type {OpenResearchArtifact, ReadResearchGateContext} from '../../artifacts/artifact-interactions';
import { memo, useCallback, useEffect, useState } from 'react';
import { CopyFeedbackIcon } from '../../shared/CopyFeedbackIcon';
import { DesktopIcon } from '../../shared/DesktopIcon';
import { FileText } from 'reicon-react/icons/FileText';
import type { ChatPendingInterrupt, ChatResumeDecision } from '../../../shared/types';
import type { ChatTranscriptActivityBlock, ChatTranscriptMessage } from '../transcript';
import { useCopyFeedback } from '../../shared/hooks/use-copy-feedback';
import { LazyBoundary, retryableLazy } from '../../shell/LazyBoundary';
import {
  ChatApprovalCard,
  ResearchGateApprovalCard,
  TaskApprovalCard,
  isResearchGateApproval,
  isTaskApproval
} from './approval-cards';
import { GuardrailBlock } from './guardrail-block';
import { HookCallBlock } from './hook-call-block';
import { QuestionInterruptCard } from './question-card';
import { ReasoningBlock } from './reasoning-block';
import { SubagentActivityCard } from './subagent-card';
import { ToolCallBlock } from './tool-call-block';
import { TranscriptActivityList } from './transcript-activity-list';

const StreamingMarkdown = retryableLazy<{ text: string; isStreaming: boolean }>(async () =>
  ({ default: (await import('./streaming-markdown-view')).StreamingMarkdownView })
);

/**
 * One transcript row (T4.3/T4.4), ported from `chat/chat-message-row.tsx`.
 *
 * Everything the migration plan cares about is here:
 *
 *   - **Every block kind has a branch**: reasoning / tool_call / hook_call / subagent,
 *     with `guardrail` as the typed fallback. That is the "don't lose event information"
 *     requirement (D3) made concrete — a new `kind` in the union is a type error here,
 *     not a silently dropped block.
 *   - **Interrupts render their own card**: question, background-task approval, research
 *     gate, or the generic approval. Predicates live in `approval-cards.tsx` so P6 can
 *     grow the task card without touching this file.
 *   - **The memo comparison is field-by-field, not identity**, because the transcript
 *     rebuilds message objects on every run event; without it every token would re-render
 *     every row (R8).
 *
 * One deliberate change: the legacy row played a CSS keyframe animation and tracked
 * completion with `onAnimationEnd`, plus a `data-motion="conserve"` check. This uses a
 * one-frame state flip + a short transition, relies on the global
 * `prefers-reduced-motion` rule for the reduced case, and marks the key as played as
 * soon as it mounts. Same visible behaviour (a new message fades in once, history never
 * replays), far less machinery, and the bounded key set — which existed so a long
 * session could not grow the renderer's memory without limit — is kept.
 *
 * Geometry: the transcript is a `px-4` gutter with 24px between rows, an assistant turn
 * stacks its blocks 12px apart (`gap-3`), and a user turn is the one filled bubble in the
 * surface — 85% max width,
 * 16px radius with the bottom-right corner at the control radius,
 * `--surface-card-hover` fill, 13px text at `leading-relaxed`.
 */

export type ChatMessageRowProps = {
  message: ChatTranscriptMessage;
  onOpenArtifact: OpenResearchArtifact;
  onReadGateContext: ReadResearchGateContext;
  onApprovalDecision?: (approvalId: string, decisions: ChatResumeDecision[]) => void;
  approvalPending?: boolean;
  activeApprovalIds?: ReadonlySet<string>;
};

const finishedEnterKeys = new Set<string>();
const finishedEnterOrder: string[] = [];

/** History windows drop old messages, so only the most recent batch is remembered. */
export const maxFinishedEnterKeys = 200;

export function rememberFinishedEnterKey(key: string): void {
  if (finishedEnterKeys.has(key)) {
    return;
  }
  finishedEnterKeys.add(key);
  finishedEnterOrder.push(key);
  while (finishedEnterOrder.length > maxFinishedEnterKeys) {
    const oldest = finishedEnterOrder.shift();
    if (oldest !== undefined) {
      finishedEnterKeys.delete(oldest);
    }
  }
}

function shouldPlayEnter(key: string, source: ChatTranscriptMessage['source']): boolean {
  // Persisted history must not animate in: reopening a session would flash every row.
  return source !== 'persisted' && !finishedEnterKeys.has(key);
}

/** Plays the enter transition once per key, for the row and for interrupt cards. */
function useEnterTransition(key: string, enabled: boolean): boolean {
  const [entering, setEntering] = useState(enabled);
  useEffect(() => {
    if (!enabled) {
      setEntering(false);
      return;
    }
    rememberFinishedEnterKey(key);
    const frame = window.requestAnimationFrame(() => setEntering(false));
    return () => window.cancelAnimationFrame(frame);
  }, [enabled, key]);
  return entering;
}

const ENTER_CLASS = 'opacity-0 translate-y-1';
const ENTERED_CLASS = 'opacity-100 translate-y-0';

/** 有结构化块就用块；否则把裸 reasoning 当成一个块渲染，让历史消息也能显示推理。 */
function resolveActivityBlocks(
  message: ChatTranscriptMessage,
  blocks: ChatTranscriptActivityBlock[]
): ChatTranscriptActivityBlock[] {
  if (blocks.length > 0) {
    return blocks;
  }
  if (message.reasoning === null) {
    return [];
  }
  return [
    {
      id: `${message.key}-reasoning`,
      kind: 'reasoning',
      content: message.reasoning,
      isStreaming: message.isStreaming
    } satisfies ChatTranscriptActivityBlock
  ];
}

function ChatMessageRowImpl({ message, onApprovalDecision, approvalPending, activeApprovalIds, onOpenArtifact, onReadGateContext }: ChatMessageRowProps): React.JSX.Element {
  const isAssistant = message.role === 'assistant';
  const attachments = message.attachments ?? [];
  const activityBlocks = resolveActivityBlocks(message, message.blocks);
  const renderActivityBlock = useCallback((block: ChatTranscriptActivityBlock) =>
    <ChatActivityBlockView key={block.id} block={block} active={message.isStreaming} />, [message.isStreaming]);
  const animateEntry = shouldPlayEnter(message.key, message.source);
  const entering = useEnterTransition(message.key, animateEntry);
  const motionClass = `transition-[opacity,transform] ui-motion-base ease-[var(--ease-apple-out)] motion-reduce:transition-none ${
    animateEntry ? (entering ? ENTER_CLASS : ENTERED_CLASS) : ''
  }`;

  return (
    <div
      className={`chat-message-row flex ${isAssistant ? 'justify-start' : 'justify-end'} px-4 py-3 ${motionClass}`}
      data-role={message.role}
      data-streaming={message.isStreaming}
      data-testid={isAssistant ? 'assistant-message-assistant' : 'assistant-message-user'}
    >
      {isAssistant ? (
        <article className="flex min-w-0 max-w-full flex-1 flex-col gap-3" data-testid="assistant-message-content">
          <TranscriptActivityList blocks={activityBlocks} streaming={message.isStreaming} renderBlock={renderActivityBlock} />
          {message.content.length === 0 ? null : (
            <StreamingText text={message.content} isStreaming={message.isStreaming} />
          )}
          {message.interrupts.map((interrupt) => {
            if (interrupt.kind === 'approval' && activeApprovalIds?.has(interrupt.interruptId)) {
              const action = interrupt.actionRequests[0];
              return <p key={interrupt.interruptId} className="hitl-approval-archive px-2 text-ink-muted text-[length:var(--font-micro-size)]" data-testid="assistant-approval-archive">
                {action?.name ?? `${interrupt.actionRequests.length} 项工具请求`}等待下方审批。{' '}
                <button type="button" className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-focus-ring"
                  onClick={() => document.querySelector<HTMLElement>('[data-testid="assistant-hitl-dock"]')?.scrollIntoView({block: 'nearest'})}>查看审批</button>
              </p>;
            }
            return <ChatInterruptView key={interrupt.interruptId} interrupt={interrupt} onApprovalDecision={onApprovalDecision}
              approvalPending={approvalPending} onOpenArtifact={onOpenArtifact} onReadGateContext={onReadGateContext} source={message.source} />;
          })}
          {message.isStreaming ? (
            <span
              aria-hidden="true"
              className="mt-1 h-3.5 w-1.5 animate-pulse rounded-full bg-accent-primary motion-reduce:animate-none"
              data-testid="assistant-typing-cursor"
            />
          ) : null}
          {!message.isStreaming && message.content.length > 0 ? (
            <CopyAnswerButton content={message.content} />
          ) : null}
        </article>
      ) : (
        <article className="flex min-w-0 max-w-[88%] flex-col gap-2 rounded-window bg-[var(--overlay-hover)] px-4 py-3">
          <p className="select-text whitespace-pre-wrap break-words text-ink-primary text-[length:var(--font-body-size)] leading-relaxed">
            {message.content}
          </p>
          {attachments.length === 0 ? null : (
            <div className="flex flex-wrap gap-1" data-testid="assistant-message-attachments">
              {attachments.map((attachment) => (
                <span
                  className="flex items-center gap-1 rounded-control bg-[var(--overlay-hover)] px-2 py-1 text-ink-muted text-[length:var(--font-micro-size)]"
                  key={`${attachment.name}-${attachment.sizeBytes}`}
                >
                  {attachment.kind === 'document' ? <DesktopIcon glyph={FileText} className="shrink-0" /> : null}
                  <span className="max-w-[180px] truncate">{attachment.name}</span>
                  <span className="text-ink-muted">{Math.ceil(attachment.sizeBytes / 1024)} KB</span>
                </span>
              ))}
            </div>
          )}
        </article>
      )}
    </div>
  );
}

export const ChatMessageRow = memo(
  ChatMessageRowImpl,
  (prev, next) =>
    prev.message.key === next.message.key &&
    prev.message.source === next.message.source &&
    prev.message.role === next.message.role &&
    prev.message.content === next.message.content &&
    prev.message.attachments === next.message.attachments &&
    prev.message.reasoning === next.message.reasoning &&
    prev.message.blocks === next.message.blocks &&
    prev.message.interrupts === next.message.interrupts &&
    prev.message.isStreaming === next.message.isStreaming &&
    prev.activeApprovalIds === next.activeApprovalIds &&
    prev.approvalPending === next.approvalPending &&
    prev.onApprovalDecision === next.onApprovalDecision &&
    prev.onOpenArtifact === next.onOpenArtifact &&
    prev.onReadGateContext === next.onReadGateContext
);

/**
 * Streaming helper text is lazily rendered so `streamdown` stays behind a dynamic
 * import (the eager-graph guard denies it at the entry).
 */
function StreamingText({ text, isStreaming }: { text: string; isStreaming: boolean }): React.JSX.Element {
  const plainText = <p className="whitespace-pre-wrap text-[length:var(--font-read-size)]">{text}</p>;
  return (
    <LazyBoundary
      fallback={plainText}
      label="回答格式化失败"
      testId="assistant-answer-load-error"
      renderError={(content) => <>{plainText}{content}</>}
    >
      <StreamingMarkdown text={text} isStreaming={isStreaming} />
    </LazyBoundary>
  );
}

function CopyAnswerButton({ content }: { content: string }): React.JSX.Element {
  const copy = useCopyFeedback();
  const label = copy.copied ? '已复制回答' : '复制回答';
  return (
    <>
    <button
      type="button"
      aria-label={label}
      title={label}
      className="assistant-copy-answer flex size-8 items-center justify-center self-start rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
      data-testid="assistant-copy-answer"
      onClick={() => copy.copy(content)}
    >
      <CopyFeedbackIcon copied={copy.copied} />
    </button>
    {copy.error ? <p role="alert" className="text-[var(--st-bad)] text-[length:var(--font-meta-size)]">{copy.error}</p> : null}
    </>
  );
}

function ChatInterruptView(input: {
  interrupt: ChatPendingInterrupt;
  onOpenArtifact: OpenResearchArtifact;
  onReadGateContext: ReadResearchGateContext;
  onApprovalDecision?: (approvalId: string, decisions: ChatResumeDecision[]) => void;
  approvalPending?: boolean;
  source: ChatTranscriptMessage['source'];
}): React.JSX.Element {
  const { interrupt } = input;
  // Cards that the user must act on do not animate: an approval sliding into place while
  // the cursor is already moving toward a button is a click on the wrong control.
  const animateApproval = interrupt.kind === 'question' || isTaskApproval(interrupt) || isResearchGateApproval(interrupt)
    ? false
    : shouldPlayEnter(`approval:${interrupt.interruptId}`, input.source);
  const entering = useEnterTransition(`approval:${interrupt.interruptId}`, animateApproval);
  const motionClass = `transition-opacity ui-motion-base motion-reduce:transition-none ${
    animateApproval ? (entering ? 'opacity-0' : 'opacity-100') : ''
  }`;

  if (interrupt.kind === 'question') {
    return <QuestionInterruptCard question={interrupt} />;
  }
  if (isTaskApproval(interrupt)) {
    return (
      <div className={motionClass}>
        <TaskApprovalCard approval={interrupt} onApprovalDecision={input.onApprovalDecision} approvalPending={input.approvalPending} />
      </div>
    );
  }
  if (isResearchGateApproval(interrupt)) {
    return (
      <div className={motionClass}>
        <ResearchGateApprovalCard approval={interrupt} onApprovalDecision={input.onApprovalDecision} approvalPending={input.approvalPending} onOpenArtifact={input.onOpenArtifact} onReadGateContext={input.onReadGateContext} />
      </div>
    );
  }
  return (
    <div className={motionClass}>
      <ChatApprovalCard approval={interrupt} onApprovalDecision={input.onApprovalDecision} approvalPending={input.approvalPending} />
    </div>
  );
}

function ChatActivityBlockView({ block, active }: {
  block: ChatTranscriptActivityBlock;
  active: boolean;
}): React.JSX.Element {
  if (block.kind === 'reasoning') {
    return <ReasoningBlock id={block.id} content={block.content} isStreaming={block.isStreaming} />;
  }
  if (block.kind === 'tool_call') {
    return <ToolCallBlock block={block} active={active} />;
  }
  if (block.kind === 'hook_call') {
    return <HookCallBlock block={block} active={active} />;
  }
  if (block.kind === 'subagent') {
    return <SubagentActivityCard block={block} active={active} />;
  }
  return <GuardrailBlock block={block} />;
}
