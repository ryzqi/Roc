import {CheckCircle} from 'reicon-react/icons/CheckCircle';
import {PlayCircle} from 'reicon-react/icons/PlayCircle';
import {Loader} from 'reicon-react/icons/Loader';
import {XCircle} from 'reicon-react/icons/XCircle';
import { useMemo } from 'react';
import type { ChatTranscriptActivityBlock } from '../transcript';
import { ActivityBlockBody, ActivityBlockShell, type ActivityTone } from './activity-shell';
import { useActivityBlockState } from './use-activity-block-state';
import {ReviewLinkActions} from './review-link-actions';

/**
 * Data expands on demand and failures open their payload. Successful review results
 * carry explicit receipt links; navigation never derives an identity from the tool name.
 */
type ToolCallBlockModel = Extract<ChatTranscriptActivityBlock, { kind: 'tool_call' }>;

const TOOL_STATE: Record<
  ToolCallBlockModel['status'],
  { label: string; tone: ActivityTone; Icon: typeof PlayCircle }
> = {
  start: { label: '开始', tone: 'start', Icon: PlayCircle },
  progress: { label: '执行中', tone: 'progress', Icon: Loader },
  end: { label: '成功', tone: 'end', Icon: CheckCircle },
  error: { label: '错误', tone: 'error', Icon: XCircle }
};

export type ToolCallBlockProps = {
  block: ToolCallBlockModel;
  /** The containing message or subagent is still running. */
  active: boolean;
};

export function ToolCallBlock({ block, active }: ToolCallBlockProps): React.JSX.Element {
  const hasInput = block.input !== null && block.input !== undefined;
  const hasOutput = block.output !== null && block.output !== undefined;
  const hasError = block.error !== null && block.error !== undefined;
  const hasData = hasInput || hasOutput || hasError;
  const { open, setOpen } = useActivityBlockState({
    defaultOpen: false, disclosureKey: block.id, revealOn: block.status === 'error'
  });
  const state = TOOL_STATE[block.status];
  const busy = active && (block.status === 'start' || block.status === 'progress');

  return <div className="flex min-w-0 flex-col gap-1.5">
    <ActivityBlockShell
      testId="assistant-activity-tool"
      icon={state.Icon}
      title={block.name}
      statusLabel={state.label}
      tone={state.tone}
      busy={busy}
      visualDensity={block.status === 'end' ? 'quiet' : 'standard'}
      open={hasData && open}
      onToggle={setOpen}
      expandable={hasData}
    >
      {hasData ? (
        <ActivityBlockBody testId="assistant-tool-body">
          {hasInput ? <ToolDataSection label="输入" data={block.input} /> : null}
          {hasOutput ? <ToolDataSection label="输出" data={block.output} /> : null}
          {hasError ? <ToolDataSection label="错误" data={block.error} variant="error" /> : null}
        </ActivityBlockBody>
      ) : null}
    </ActivityBlockShell>
    {block.status === 'end' ? <ReviewLinkActions output={block.output} /> : null}
  </div>;
}

export function ToolDataSection({
  label,
  data,
  variant = 'default'
}: {
  label: string;
  data: unknown;
  variant?: 'default' | 'error';
}): React.JSX.Element {
  const text = useMemo(() => typeof data === 'string' ? data : JSON.stringify(data, null, 2), [data]);

  return (
    <div className="mb-1.5 last:mb-0" data-testid={`assistant-tool-data-${label}`}>
      <div className="mb-1 text-ink-muted text-[length:var(--font-meta-size)]">{label}</div>
      <pre
        className={
          variant === 'error'
            ? 'max-h-[320px] overflow-auto whitespace-pre-wrap rounded-control border-[0.5px] border-line-default bg-[var(--tool-st-error-bg)] p-2 font-mono text-[var(--tool-st-error-text)] text-[length:var(--font-code-size)]'
            : 'max-h-[320px] overflow-auto whitespace-pre-wrap rounded-control border-[0.5px] border-line-default bg-code-surface p-2 font-mono text-[var(--code-text)] text-[length:var(--font-code-size)]'
        }
      >
        {text}
      </pre>
    </div>
  );
}
