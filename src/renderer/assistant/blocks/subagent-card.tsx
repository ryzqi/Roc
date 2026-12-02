import { LazyBoundary, retryableLazy } from '../../shell/LazyBoundary';
import {CheckCircle} from 'reicon-react/icons/CheckCircle';
import {PlayCircle} from 'reicon-react/icons/PlayCircle';
import {Loader} from 'reicon-react/icons/Loader';
import {XCircle} from 'reicon-react/icons/XCircle';
import type { ChatTranscriptActivityBlock, ChatTranscriptSubagentBlock } from '../transcript';
import { ActivityBlockShell, type ActivityTone } from './activity-shell';
import { useActivityBlockState } from './use-activity-block-state';
import { ReasoningBlock } from './reasoning-block';
import { ToolCallBlock } from './tool-call-block';
import {NestedDisclosureProvider} from './disclosure-state';

/**
 * Subagent card (T4.4), ported from `chat/subagent/SubagentActivityCard.tsx`.
 *
 * This is the block that proves the "reuse the reducer, don't rewrite the renderer"
 * decision was right: a subagent run nests text, reasoning, tool calls and
 * **other subagents** inside one card, and the tree shape comes from
 * `assistant/subagent-tree.ts` plus this recursion.
 *
 * Kept as-is:
 *   - the streaming behaviour (auto-open while the message and `started`/`running` agent are active, auto-close a second
 *     after `completed`/`cancelled`, open on `failed`) — the same policy as reasoning;
 *   - the meta chips (`execution`, tool count, child count, reasoning) so a collapsed
 *     card still says what happened inside it;
 *   - lazy `StreamingMarkdownView`, which keeps `streamdown` out of the eager graph.
 *
 * Changed: legacy CSS classes → Tailwind + tokens, the header row now comes from the
 * shared `ActivityBlockShell`, and nesting is expressed by a left border + indent
 * instead of a `--nested` modifier class.
 */
const StreamingMarkdownView = retryableLazy(async () => ({
  default: (await import('./streaming-markdown-view')).StreamingMarkdownView
}));

type SubagentBlockModel = Extract<ChatTranscriptActivityBlock, { kind: 'subagent' }>;

const SUBAGENT_STATE: Record<
  SubagentBlockModel['status'],
  { label: string; tone: ActivityTone; Icon: typeof PlayCircle }
> = {
  started: { label: '开始', tone: 'start', Icon: PlayCircle },
  running: { label: '运行中', tone: 'progress', Icon: Loader },
  completed: { label: '完成', tone: 'end', Icon: CheckCircle },
  failed: { label: '失败', tone: 'error', Icon: XCircle },
  cancelled: { label: '已取消', tone: 'neutral', Icon: XCircle }
};

function countToolBlocks(blocks: readonly ChatTranscriptSubagentBlock[]): number {
  return blocks.filter((block) => block.kind === 'tool_call').length;
}

function hasReasoningBlock(blocks: readonly ChatTranscriptSubagentBlock[]): boolean {
  return blocks.some((block) => block.kind === 'reasoning');
}

function buildMetaChips(block: SubagentBlockModel): string[] {
  const chips: string[] = [block.identity.execution];
  const toolCount = countToolBlocks(block.blocks);
  if (toolCount > 0) {
    chips.push(`${toolCount} ${toolCount === 1 ? 'tool' : 'tools'}`);
  }
  const childCount = block.children.length;
  if (childCount > 0) {
    chips.push(`${childCount} ${childCount === 1 ? 'child' : 'children'}`);
  }
  if (hasReasoningBlock(block.blocks)) {
    chips.push('reasoning');
  }
  return chips;
}

function renderSubagentBlock(block: ChatTranscriptSubagentBlock, isStreaming: boolean): React.JSX.Element {
  if (block.kind === 'text') {
    return (
      <LazyBoundary key={block.id} fallback={null}>
        <StreamingMarkdownView text={block.content} isStreaming={isStreaming} />
      </LazyBoundary>
    );
  }
  if (block.kind === 'reasoning') {
    return <ReasoningBlock key={block.id} id={block.id} content={block.content} isStreaming={block.isStreaming} />;
  }
  return <ToolCallBlock key={block.id} block={block} active={isStreaming} />;
}

export type SubagentActivityCardProps = {
  block: SubagentBlockModel;
  /** Effective activity of the containing message or parent subagent. */
  active: boolean;
  depth?: number;
};

export function SubagentActivityCard({ block, active, depth = 0 }: SubagentActivityCardProps): React.JSX.Element {
  const isStreaming = active && (block.status === 'started' || block.status === 'running');
  const metaChips = buildMetaChips(block);
  const hasBody = block.error !== null || block.summary !== null || block.blocks.length > 0 || block.children.length > 0;
  const { open, setOpen } = useActivityBlockState({
    defaultOpen: false,
    disclosureKey: block.id,
    revealOn: block.status === 'failed',
    forceOpenWhileStreaming: true,
    isStreaming,
    autoCloseDelayMs: block.status === 'completed' || block.status === 'cancelled' ? 1000 : undefined
  });
  const state = SUBAGENT_STATE[block.status];

  return (
    <div className={depth > 0 ? 'ml-2 border-l-[0.5px] border-line-subtle pl-1.5' : ''}>
      <ActivityBlockShell
        testId="assistant-activity-subagent"
        icon={state.Icon}
        title={`Subagent，${block.identity.name}`}
        statusLabel={state.label}
        meta={block.identity.execution}
        tone={state.tone}
        busy={isStreaming}
        open={hasBody && open}
        onToggle={setOpen}
        expandable={hasBody}
      >
        {hasBody ? (
          <NestedDisclosureProvider id={block.id}>
            <div className="border-t-[0.5px] border-line-subtle px-2 py-1.5" data-testid="assistant-subagent-body">
            {metaChips.length === 0 ? null : (
              <div className="mb-1.5 flex flex-wrap gap-1" aria-label="子代理元信息">
                {metaChips.map((chip) => (
                  <span
                    key={chip}
                    className="rounded-control bg-[var(--overlay-hover)] px-1.5 py-0.5 text-ink-muted text-[length:var(--font-micro-size)]"
                  >
                    {chip}
                  </span>
                ))}
              </div>
            )}
            {block.error === null ? null : (
              <pre className="mb-1.5 max-h-[240px] overflow-auto whitespace-pre-wrap rounded-control bg-[var(--tool-st-error-bg)] px-2 py-1 font-mono text-[var(--tool-st-error-text)] text-[length:var(--font-code-size)]">
                {block.error}
              </pre>
            )}
            {block.summary === null ? null : (
              <p className="mb-1 text-ink-muted text-[length:var(--font-meta-size)]">{block.summary}</p>
            )}
            {block.blocks.map((child) => renderSubagentBlock(child, isStreaming))}
            {block.children.map((child) => (
              <div key={child.id} data-testid="assistant-subagent-child">
                <SubagentActivityCard block={child} active={isStreaming} depth={depth + 1} />
              </div>
            ))}
            </div>
          </NestedDisclosureProvider>
        ) : null}
      </ActivityBlockShell>
    </div>
  );
}
