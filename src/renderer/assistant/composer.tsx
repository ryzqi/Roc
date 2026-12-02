import {DesktopIcon} from '../shared/DesktopIcon';
import {Paperclip} from 'reicon-react/icons/Paperclip';

import {ModelPicker} from './model-picker';

import {ActionStatus} from '../shared/action-status';

import type {AssistantComposerProps} from './composer-types';
import {ComposerAttachments} from './ComposerAttachments';
import {ComposerSlashMenu} from './ComposerSlashMenu';
import {ComposerActions} from './ComposerActions';

import {useComposerController} from './use-composer-controller';

export type {AssistantComposerProps, ComposerSkill, ComposerModel} from './composer-types';

export function AssistantComposer(props: AssistantComposerProps): React.JSX.Element {
  const controller = useComposerController(props);
  const {
    addFiles, applyCompletion, attachmentError, canAttach, caret, dragDepthRef,
    draggingFiles, imageInputSupported, inputLocked, model, onCompositionEnd, onCompositionStart,
    pendingSendLabel, readingAttachments, replyMode, running, selectedSuggestionIndex, sendPending,
    setActiveSuggestionIndex, setCaret, setDraggingFiles, setSuggestionsDismissed, shouldIgnoreKeyDown, skillById,
    slashCommand, stopping, submit, suggestionItems, text, textareaRef,
    updateText,
  } = controller;
  return (
    <div
      className="assistant-composer min-w-0 shrink-0 border-t-[0.5px] border-line-default"
      data-testid="assistant-composer"
      onDragEnter={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setDraggingFiles(true);
      }}
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDraggingFiles(false);
      }}
      onDrop={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        event.preventDefault();
        dragDepthRef.current = 0;
        setDraggingFiles(false);
        void addFiles([...event.dataTransfer.files], 'drop');
      }}
    >
      <ComposerAttachments {...controller}/>

      {readingAttachments ? (
        <ActionStatus state="pending" className="mb-1 text-ink-muted text-[length:var(--font-micro-size)]">
          正在读取图片…
        </ActionStatus>
      ) : null}

      {attachmentError === null ? null : (
        <ActionStatus state="error" className="mb-1 text-[var(--st-bad)] text-[length:var(--font-micro-size)]">
          {attachmentError}
        </ActionStatus>
      )}

      {sendPending ? (
        <ActionStatus state="pending" icon={null} testId="assistant-composer-send-status" className="sr-only">
          {pendingSendLabel}
        </ActionStatus>
      ) : null}
      {stopping ? (
        <ActionStatus state="pending" icon={null} testId="assistant-composer-stop-status" className="sr-only">
          正在停止…等待运行确认。
        </ActionStatus>
      ) : null}

      <ComposerSlashMenu {...controller}/>

      <span id="assistant-composer-hint" className="sr-only">Enter 或 Command+Enter 发送，Shift+Enter 换行</span>
      <div
        className={[
          'flex min-w-0 flex-col gap-2 rounded-window border-[0.5px] bg-surface-raised p-2 transition-colors ui-motion-fast',
          'focus-within:border-[var(--composer-border-focus)] focus-within:ring-1 focus-within:ring-accent-soft',
          draggingFiles ? 'border-accent-primary outline outline-2 outline-accent-soft-strong outline-offset-1' : 'border-line-default'
        ].join(' ')}
        data-dragging-files={draggingFiles ? 'true' : 'false'}
      >
        <div className="flex min-w-0 flex-col gap-2">
          <textarea
            ref={textareaRef}
            value={text}
            disabled={inputLocked || sendPending}
            aria-label="给助手的指令"
            aria-describedby="assistant-composer-hint"
            aria-autocomplete="list"
            aria-controls={suggestionItems.length > 0 ? 'assistant-composer-suggestions' : undefined}
            aria-activedescendant={
              suggestionItems.length > 0 ? `assistant-skill-option-${selectedSuggestionIndex}` : undefined
            }
            placeholder={
              replyMode
                ? '输入回答'
                : inputLocked
                    ? ''
                    : running ? '输入补充指令' : '输入指令，或 / 选择技能'
            }
            data-testid="assistant-composer-input"
            onChange={(event) => {
              if (!updateText(event.target.value)) return;
              setCaret(event.target.selectionStart);
              setSuggestionsDismissed(false);
            }}
            onSelect={(event) => {
              const nextCaret = event.currentTarget.selectionStart;
              if (nextCaret !== caret) {
                setCaret(nextCaret);
                setSuggestionsDismissed(false);
              }
            }}
            onBlur={() => setSuggestionsDismissed(true)}
            onCompositionStart={onCompositionStart}
            onCompositionEnd={(event) => {
              onCompositionEnd();
              setCaret(event.currentTarget.selectionStart);
            }}
            onKeyDown={(event) => {
              if (shouldIgnoreKeyDown(event)) return;
              if (suggestionItems.length > 0 && event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveSuggestionIndex((index) => (index + 1) % suggestionItems.length);
                return;
              }
              if (suggestionItems.length > 0 && event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveSuggestionIndex((index) => (index - 1 + suggestionItems.length) % suggestionItems.length);
                return;
              }
              if (suggestionItems.length > 0 && event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setSuggestionsDismissed(true);
                return;
              }
              if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
                event.preventDefault();
                if (suggestionItems.length > 0 && !event.metaKey && !event.ctrlKey) {
                  const selected = suggestionItems[selectedSuggestionIndex];
                  if (selected !== undefined) applyCompletion(`/${selected.id}`);
                } else {
                  void submit();
                }
              }
            }}
            onPaste={(event) => {
              const files = [...event.clipboardData.files];
              if (files.length === 0) {
                return;
              }
              event.preventDefault();
              void addFiles(files, 'clipboard');
            }}
            className="assistant-composer-input w-full min-w-0 resize-none bg-transparent p-1 text-ink-primary text-[length:var(--font-body-size)] leading-relaxed placeholder:text-ink-muted disabled:opacity-60 focus-visible:outline-offset-[-2px]"
          />
      <ComposerActions {...controller}/>

          <div className="relative flex min-w-0 items-center gap-1 border-t-[0.5px] border-line-subtle pt-1" data-testid="assistant-composer-options">
            <button
              type="button"
              aria-label="添加图片"
              title={running ? '运行中仅接受文本补充' : replyMode ? '此问题仅接受文本回复' : imageInputSupported ? '添加图片或粘贴图片' : '当前模型不支持图片输入'}
              data-testid="assistant-composer-attach"
              disabled={inputLocked || sendPending || readingAttachments || !canAttach}
              onClick={() => {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = 'image/png,image/jpeg,image/webp';
                input.multiple = true;
                input.onchange = () => { void addFiles([...(input.files ?? [])], 'drop'); };
                input.click();
              }}
              className="ui-press flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-ink-muted enabled:hover:bg-[var(--overlay-hover)] enabled:hover:text-ink-primary enabled:active:bg-[var(--overlay-active)] disabled:opacity-40"
            >
              <DesktopIcon glyph={Paperclip} />
            </button>
            <ModelPicker
              choices={model.choices} currentKey={model.currentKey} label={model.label}
              pending={model.pending} error={model.error} onOpenSettings={model.onOpenSettings} onSelect={model.onSelect}
            />
            {slashCommand.kind !== 'ok' ? null : (
              <span className="max-w-[40%] min-w-0 truncate text-ink-muted text-[length:var(--font-micro-size)]"
                data-testid="assistant-composer-skills" title={slashCommand.explicitSkillIds.map((id) => skillById.get(id)?.name ?? id).join('、')}>
                技能：{slashCommand.explicitSkillIds.map((id) => skillById.get(id)?.name ?? id).join('、')}
              </span>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
