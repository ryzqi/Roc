import {DesktopIcon} from '../shared/DesktopIcon';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {FileText} from 'reicon-react/icons/FileText';
import {MessageText} from 'reicon-react/icons/MessageText';
import {PenLine} from 'reicon-react/icons/PenLine';
import {Search} from 'reicon-react/icons/Search';
import {X} from 'reicon-react/icons/X';
import type {IconComponent} from 'reicon-react/createIcon';

export type InlineSelectionSource = 'workspace-file' | 'pdf';

export type InlineSelectionContext = {
  filePath: string;
  selectionText: string;
  lineRange: { start: number; end: number } | null;
  source: InlineSelectionSource;
  page?: number;
  documentId?: string;
};

export type InlineCommandAction = 'explain' | 'polish' | 'extract-citation' | 'send-to-assistant';

export type InlineSelectionAnchor = { x: number; y: number };

export type InlineReplacementProposal = {
  original: string;
  replacement: string;
  requestId?: string;
};

export type InlineCommandBarProps = {
  selection: InlineSelectionContext | null;
  anchor: InlineSelectionAnchor | null;
  onAction: (action: InlineCommandAction, selection: InlineSelectionContext) => void;
  onDismiss: () => void;
  onApplyReplacement?: (selection: InlineSelectionContext, replacement: string) => boolean;
  proposal?: InlineReplacementProposal | null;
  onAcceptProposal?: () => void;
  onRejectProposal?: () => void;
  busy?: boolean;
  polishDisabled?: boolean;
};

const actions: ReadonlyArray<{ id: InlineCommandAction; label: string; icon: IconComponent }> = [
  { id: 'explain', label: '解释段落', icon: Search },
  { id: 'polish', label: '学术润色', icon: PenLine },
  { id: 'extract-citation', label: '提取引用', icon: FileText },
  { id: 'send-to-assistant', label: '发送到助手', icon: MessageText }
];

/**
 * Small, selection-scoped command surface. It owns no navigation or agent state;
 * callers decide whether an action seeds a draft, starts a run, or requests a proposal.
 */
export function InlineCommandBar({
  selection,
  anchor,
  onAction,
  onDismiss,
  onApplyReplacement,
  proposal = null,
  onAcceptProposal,
  onRejectProposal,
  busy = false,
  polishDisabled = false
}: InlineCommandBarProps): React.JSX.Element | null {
  const firstAction = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const [replacement, setReplacement] = useState('');
  const open = selection !== null && selection.selectionText.trim().length > 0 && anchor !== null;
  const retained = useRef<{anchor: InlineSelectionAnchor; content: ReactNode} | null>(null);
  // Only the committed render can act. Retained exit pixels keep their original
  // callbacks, but lose permission immediately when their selection is closed
  // or replaced (including a new proposal request for the same text).
  const interaction = {};
  const currentInteraction = useRef<object | null>(null);
  useLayoutEffect(() => {
    currentInteraction.current = open ? interaction : null;
    return () => { currentInteraction.current = null; };
  });
  const canInteract = (): boolean => currentInteraction.current === interaction;
  const dismiss = (): void => {
    if (!canInteract()) return;
    currentInteraction.current = null;
    onDismiss();
  };

  useEffect(() => {
    setEditing(false);
    setReplacement(selection?.selectionText ?? '');
  }, [selection]);

  useEffect(() => {
    if (selection === null || !open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (currentInteraction.current === null) return;
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      const active = document.activeElement;
      const inTextField = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active?.getAttribute('contenteditable') === 'true';
      const inSelectionSurface = active instanceof Element && active.closest('[data-testid="latex-source-editor"], [data-testid="reader-pdf-text"]') !== null;
      const selectedDomText = window.getSelection()?.toString().trim() ?? '';
      if (inTextField && !inSelectionSurface) return;
      if (!inSelectionSurface && selectedDomText !== selection.selectionText.trim()) return;
      event.preventDefault();
      event.stopPropagation();
      firstAction.current?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [selection, open]);

  const content = selection === null ? null : <>
      {proposal === null && !editing ? (
        <div className="flex flex-wrap items-center gap-1">
          {actions.map(({ id, label, icon: Icon }, index) => (
            <button
              key={id}
              ref={index === 0 ? firstAction : undefined}
              type="button"
              disabled={busy || id === 'polish' && polishDisabled}
              className="inline-flex min-h-8 items-center gap-1 rounded-control px-2 text-[length:var(--font-meta-size)] text-ink-secondary hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50"
              onClick={() => { if (canInteract() && !busy && !(id === 'polish' && polishDisabled)) onAction(id, selection); }}
              data-testid={`inline-command-${id}`}
            >
              <DesktopIcon glyph={Icon} />
              {id === 'polish' && busy ? '润色处理中…' : label}
            </button>
          ))}
          {onApplyReplacement === undefined ? null : <button type="button" className="inline-flex min-h-8 items-center gap-1 rounded-control px-2 text-[length:var(--font-meta-size)] text-ink-secondary hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-focus-ring"
            onClick={() => { if (canInteract()) { setReplacement(selection.selectionText); setEditing(true); } }} data-testid="inline-command-edit-selection">
            <DesktopIcon glyph={PenLine} />替换选区
          </button>}
          <button type="button" aria-label="关闭文本选区命令" title="关闭" className="ms-auto grid size-7 shrink-0 place-items-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-focus-ring" onClick={dismiss}>
            <DesktopIcon glyph={X} />
          </button>
        </div>
      ) : proposal !== null ? (
        <div className="min-w-0 p-1" data-testid="inline-command-proposal">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[length:var(--font-h2-size)]">修改预览</span>
            <button type="button" aria-label="关闭修改预览" className="grid size-7 shrink-0 place-items-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-focus-ring" onClick={() => { if (canInteract()) onRejectProposal?.(); }}>
              <DesktopIcon glyph={X} />
            </button>
          </div>
          <div className="mt-1 max-h-44 select-text overflow-auto py-2 font-mono text-[length:var(--font-meta-size)] leading-6" dir="ltr">
            <div className="whitespace-pre-wrap text-[var(--st-bad)]" data-testid="inline-command-original">- {proposal.original}</div>
            <div className="whitespace-pre-wrap text-[var(--st-good)]" data-testid="inline-command-replacement">+ {proposal.replacement}</div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="min-h-8 rounded-control border-[0.5px] border-line-default px-2 text-[length:var(--font-meta-size)] text-ink-secondary hover:bg-[var(--overlay-hover)] focus-visible:outline-2 focus-visible:outline-focus-ring" onClick={() => { if (canInteract()) onRejectProposal?.(); }} data-testid="inline-command-reject">取消</button>
            <button type="button" disabled={busy} className="min-h-8 rounded-control border-[0.5px] border-line-default px-2 text-[length:var(--font-meta-size)] text-ink-primary hover:bg-[var(--overlay-hover)] focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50" onClick={() => { if (canInteract() && !busy) onAcceptProposal?.(); }} data-testid="inline-command-accept">{busy ? '核对原文件…' : '应用到草稿'}</button>
          </div>
        </div>
      ) : (
        <div className="min-w-0 p-1" data-testid="inline-command-edit">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[length:var(--font-h2-size)]">替换选区</span>
            <button type="button" aria-label="关闭选区替换" className="grid size-7 shrink-0 place-items-center rounded-control text-ink-muted hover:bg-[var(--overlay-hover)] active:bg-[var(--overlay-active)] focus-visible:outline-2 focus-visible:outline-focus-ring" onClick={() => { if (canInteract()) setEditing(false); }}>
              <DesktopIcon glyph={X} />
            </button>
          </div>
          <div className="mt-1 grid min-w-0 gap-3 text-[length:var(--font-meta-size)]">
            <div className="min-w-0 py-2" dir="ltr">
              <span className="text-ink-muted">原文</span>
              <div className="max-h-24 select-text overflow-auto whitespace-pre-wrap break-words font-mono" data-testid="inline-command-original">{selection.selectionText}</div>
            </div>
            <label className="grid min-w-0 gap-1">
              <span className="text-ink-muted">替换为</span>
              <textarea value={replacement} onChange={event => { if (canInteract()) setReplacement(event.target.value); }} rows={3}
                className="min-h-16 min-w-0 resize-y rounded-control border-[0.5px] border-line-default bg-surface-base p-2 font-mono leading-6 text-ink-primary focus-visible:outline-2 focus-visible:outline-focus-ring"
                data-testid="inline-command-replacement-input" />
            </label>
            <div className="min-w-0 py-2" dir="ltr">
              <span className="text-ink-muted">预览</span>
              <div className="max-h-24 select-text overflow-auto whitespace-pre-wrap break-words font-mono text-[var(--st-good)]" data-testid="inline-command-replacement">{replacement}</div>
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" className="min-h-8 rounded-control border-[0.5px] border-line-default px-2 text-[length:var(--font-meta-size)] text-ink-secondary hover:bg-[var(--overlay-hover)] focus-visible:outline-2 focus-visible:outline-focus-ring" onClick={() => { if (canInteract()) setEditing(false); }}>取消</button>
            <button type="button" className="min-h-8 rounded-control border-[0.5px] border-line-default px-2 text-[length:var(--font-meta-size)] text-ink-primary hover:bg-[var(--overlay-hover)] focus-visible:outline-2 focus-visible:outline-focus-ring disabled:opacity-50" disabled={replacement === selection.selectionText}
              onClick={() => {
                if (canInteract() && replacement !== selection.selectionText && onApplyReplacement?.(selection, replacement)) {
                  currentInteraction.current = null;
                  setEditing(false);
                  onDismiss();
                }
              }} data-testid="inline-command-apply-edit">应用到草稿</button>
          </div>
        </div>
      )}
  </>;
  useLayoutEffect(() => {
    if (open && anchor !== null) retained.current = {anchor, content};
  });
  // Freeze the complete committed presentation, including a manual draft or
  // proposal cleared by the caller. AnchoredPopover owns the exit lifetime.
  const visual = open && anchor !== null ? {anchor, content} : retained.current;
  if (visual === null) return null;
  return (
    <AnchoredPopover open={open} anchor={visual.anchor} placement="bottom-start" label="文本选区命令"
      role="toolbar" testId="inline-command-bar" autofocus={false} restoreFocus={false}
      onOpenChange={next => {
        // The owner may become hidden in the popover's layout effect before
        // this render's interaction token commits.
        if (!next && open) {currentInteraction.current = null; onDismiss();}
      }}
      className="flex max-w-[min(560px,var(--anchored-available-width))] flex-col gap-2 p-2">
      {visual.content}
    </AnchoredPopover>
  );
}
