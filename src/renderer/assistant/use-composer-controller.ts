import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {useImeGuard} from '../shared/hooks/use-ime-guard';

import type {AssistantComposerDraftUpdater} from './composer-draft';
import {applyComposerCompletion, detectComposerTrigger} from './composer-trigger';
import {attachmentErrorMessage, createFileAttachment, validateAttachmentSelection, type RendererAttachment} from './file-attachments';
import {parseSlashSkillCommand} from './slash-skill-command';

import type {AssistantComposerProps} from './composer-types';
import {useComposerSubmit} from './use-composer-submit';

export function useComposerController({
  mode,
  onModeChange,
  model,
  skills,
  draft,
  onDraftChange,
  imageInputSupported,
  sending,
  stopping = false,
  running,
  suspended = false,
  replyMode,
  onSend,
  onStop,
  seed = null,
  onSeedConsumed
}: AssistantComposerProps) {
  // Approval decisions stay on their cards. Running turns accept plain text via their input queue.
  const inputLocked = stopping || (suspended && !replyMode);
  // Images can be selected before choosing a capable model; submission validates image support.
  const canAttach = !replyMode && !running;
  const { text, attachments } = draft;
  const [caret, setCaret] = useState(0);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [readingAttachments, setReadingAttachments] = useState(false);
  const scopeRef = useRef({ onDraftChange, active: true, reading: false, submitting: false });
  if (scopeRef.current.onDraftChange !== onDraftChange) {
    scopeRef.current = { onDraftChange, active: true, reading: false, submitting: false };
  }
  const scope = scopeRef.current;
  const seedNonceRef = useRef<number | null>(null);
  const { onCompositionStart, onCompositionEnd, shouldIgnoreKeyDown } = useImeGuard();
  const attachmentsRef = useRef<HTMLDivElement | null>(null);
  const attachmentFocusRef = useRef<{scope: typeof scope; element: Element} | null>(null);
  const attachmentIds = useRef(new WeakMap<RendererAttachment, string>());
  const dragDepthRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectionId = useId();
  const suggestionsRef = useRef<HTMLUListElement | null>(null);
  const skillById = useMemo(() => new Map(skills.map((skill) => [skill.id, skill])), [skills]);
  const slashCommand = useMemo(
    () => parseSlashSkillCommand(text, replyMode ? [] : skills.map((skill) => skill.id)),
    [replyMode, skills, text]
  );

  const {submit, sendPending, pendingSendLabel, runInputKind, setRunInputKind} = useComposerSubmit({
    draft, onDraftChange, imageInputSupported, sending, running, replyMode, onSend,
    scopeRef, scope, inputLocked, slashCommand, setAttachmentError
  });

  const trigger = useMemo(
    () => inputLocked || sendPending || replyMode || running ? null : detectComposerTrigger(text, caret),
    [caret, inputLocked, replyMode, running, sendPending, text]
  );
  useEffect(() => {
    scope.active = true;
    setReadingAttachments(false);
    setAttachmentError(null);
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    return () => {
      scope.active = false;
      attachmentFocusRef.current = null;
    };
  }, [scope]);

  const updateText = useCallback((value: string, append = false): boolean => {
    try {
      onDraftChange((current) => ({ ...current, text: append ? [current.text, value].filter(Boolean).join('\n\n') : value }));
      setAttachmentError(null);
      return true;
    } catch (caught) {
      setAttachmentError(attachmentErrorMessage(caught));
      return false;
    }
  }, [onDraftChange]);

  // 快照追加保留原草稿；其他入口维持既有替换语义，每个 nonce 只应用一次。
  useEffect(() => {
    if (seed === null || seedNonceRef.current === seed.nonce) {
      return;
    }
    if (!updateText(seed.text, seed.mode === 'append')) return;
    seedNonceRef.current = seed.nonce;
    const end = seed.mode === 'append' && text !== '' ? text.length + 2 + seed.text.length : seed.text.length;
    setCaret(end);
    const element = textareaRef.current;
    if (element !== null) {
      element.focus();
      element.setSelectionRange(end, end);
    }
    onSeedConsumed?.();
  }, [onSeedConsumed, seed, text, updateText]);

  const onAttachmentsCommit = useCallback((): void => {
    const pending = attachmentFocusRef.current;
    if (!pending || pending.element.isConnected) return;
    attachmentFocusRef.current = null;
    if (pending.scope === scopeRef.current && pending.scope.active && document.activeElement === document.body) {
      textareaRef.current?.focus({preventScroll: true});
    }
  }, []);

  const updateAttachments = useCallback(async (update: AssistantComposerDraftUpdater, restoreFocus = false): Promise<void> => {
    if (scopeRef.current !== scope || !scope.active) return;
    if (restoreFocus && document.activeElement) {
      attachmentFocusRef.current = {scope, element: document.activeElement};
    }
    // Business state commits immediately; ListMotion owns only presentation.
    flushSync(() => onDraftChange(update));
    setAttachmentError(null);
    onAttachmentsCommit();
  }, [onDraftChange, scope, onAttachmentsCommit]);

  const applyCompletion = useCallback(
    (completion: string): void => {
      if (trigger === null) {
        return;
      }
      const next = applyComposerCompletion(text, trigger, completion);
      if (!updateText(next.value)) return;
      setCaret(next.caret);
      setSuggestionsDismissed(false);
      const element = textareaRef.current;
      if (element !== null) {
        element.focus();
        element.setSelectionRange(next.caret, next.caret);
      }
    },
    [text, trigger, updateText]
  );

  const addFiles = useCallback(
    async (files: readonly File[], source: RendererAttachment['source']): Promise<void> => {
      const isCurrent = (): boolean => scopeRef.current === scope && scope.active;
      if (!isCurrent() || inputLocked || sending || scope.submitting || scope.reading) return;
      if (!canAttach) {
        setAttachmentError(running ? '运行中仅接受文本补充。' : '此问题仅接受文本回复。');
        return;
      }
      if (files.length === 0) {
        return;
      }
      scope.reading = true;
      setReadingAttachments(true);
      try {
        validateAttachmentSelection([...attachments, ...files]);
        const created: RendererAttachment[] = [];
        for (const file of files) {
          created.push(await createFileAttachment(file, source));
          if (!isCurrent()) return;
        }
        await updateAttachments((current) => {
          const nextAttachments = [...current.attachments, ...created];
          validateAttachmentSelection(nextAttachments);
          return { ...current, attachments: nextAttachments };
        });
        setAttachmentError(null);
      } catch (caught) {
        if (isCurrent()) setAttachmentError(attachmentErrorMessage(caught));
      } finally {
        scope.reading = false;
        if (isCurrent()) setReadingAttachments(false);
      }
    },
    [attachments, canAttach, inputLocked, running, scope, sending, updateAttachments]
  );

  const suggestionItems =
    suggestionsDismissed || trigger === null
      ? []
      : trigger.kind === 'skill'
        ? skills.filter((skill) => skill.id.toLowerCase().includes(trigger.query.toLowerCase()))
        : [];
  const selectedSuggestionIndex =
    suggestionItems.length === 0 ? 0 : Math.min(activeSuggestionIndex, suggestionItems.length - 1);
  const selectedSuggestionId = suggestionItems[selectedSuggestionIndex]?.id;

  useEffect(() => {
    setActiveSuggestionIndex(0);
    setSuggestionsDismissed(false);
  }, [skills.length, trigger?.kind, trigger?.query]);

  useLayoutEffect(() => {
    const list = suggestionsRef.current;
    const selected = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !selected) return;
    // ROC-005: Read the selected row after keyboard navigation; size observers cannot track its scrolled position.
    const row = selected.getBoundingClientRect();
    // ROC-005: Compare the current list viewport so only suggestions scroll, leaving the composer and transcript in place.
    const bounds = list.getBoundingClientRect();
    const top = bounds.top + list.clientTop;
    const bottom = bounds.bottom - list.clientTop;
    if (row.top < top) list.scrollTop += Math.floor(row.top - top);
    else if (row.bottom > bottom) list.scrollTop += Math.ceil(row.bottom - bottom);
  }, [selectedSuggestionId, selectedSuggestionIndex]);

  return {
    addFiles, applyCompletion, attachmentError, attachmentIds, attachments, attachmentsRef,
    attachmentScope: scope, onAttachmentsCommit,
    canAttach, caret, dragDepthRef, draggingFiles, imageInputSupported, inputLocked,
    mode, model, onCompositionEnd, onCompositionStart, onModeChange, onStop,
    pendingSendLabel, readingAttachments, replyMode, runInputKind, running, selectedSuggestionIndex,
    selectionId, sendPending, setActiveSuggestionIndex, setCaret, setDraggingFiles, setRunInputKind,
    setSuggestionsDismissed, shouldIgnoreKeyDown, skillById, slashCommand, stopping, submit,
    suggestionItems, suggestionsRef, suspended, text, textareaRef, updateAttachments,
    updateText,
  };
}

export type ComposerController = ReturnType<typeof useComposerController>;
