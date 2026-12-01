import {useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {useImeGuard} from '../shared/hooks/use-ime-guard';

import {errorMessage} from '../app/loaded-state';

import type {AssistantComposerDraftUpdater} from './composer-draft';
import {applyComposerCompletion, detectComposerTrigger} from './composer-trigger';
import {createFileImageAttachment, validateImageAttachmentSelection, type RendererImageAttachment} from './image-attachments';
import {parseSlashSkillCommand} from './slash-skill-command';

import {useEffectiveReducedMotion} from '../shared/motion-preference';

import type {AssistantComposerProps} from './composer-types';
import {useComposerSubmit} from './use-composer-submit';
function attachmentErrorMessage(caught: unknown): string {
  const message = errorMessage(caught);
  switch (message) {
    case 'chat_image_too_many': return '最多添加 4 张图片。';
    case 'chat_image_too_large': return '每张图片不能超过 5 MB。';
    case 'chat_image_unsupported_type': return '支持 PNG、JPEG 和 WebP 图片。';
    case 'assistant_composer_draft_capacity': return '草稿容量已满，本次输入未添加。已有内容已保留，请先发送或清空其他会话的草稿。';
    default: return message;
  }
}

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
  const canAttach = imageInputSupported && !replyMode && !running;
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
  const attachmentTransitionRef = useRef<ViewTransition | null>(null);
  const reducedMotion = useEffectiveReducedMotion();
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const attachmentIds = useRef(new WeakMap<RendererImageAttachment, string>());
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
  useLayoutEffect(() => {
    if (reducedMotion) attachmentTransitionRef.current?.skipTransition();
  }, [reducedMotion]);

  useEffect(() => {
    scope.active = true;
    setReadingAttachments(false);
    setAttachmentError(null);
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    return () => {
      scope.active = false;
      attachmentTransitionRef.current?.skipTransition();
    };
  }, [scope]);

  const updateText = useCallback((value: string): boolean => {
    try {
      onDraftChange((current) => ({ ...current, text: value }));
      setAttachmentError(null);
      return true;
    } catch (caught) {
      setAttachmentError(attachmentErrorMessage(caught));
      return false;
    }
  }, [onDraftChange]);

  // A hand-off from another surface replaces the draft once per nonce.
  useEffect(() => {
    if (seed === null || seedNonceRef.current === seed.nonce) {
      return;
    }
    if (!updateText(seed.text)) return;
    seedNonceRef.current = seed.nonce;
    setCaret(seed.text.length);
    const element = textareaRef.current;
    if (element !== null) {
      element.focus();
      element.setSelectionRange(seed.text.length, seed.text.length);
    }
    onSeedConsumed?.();
  }, [onSeedConsumed, seed, updateText]);

  const updateAttachments = useCallback(async (update: AssistantComposerDraftUpdater, restoreFocus = false): Promise<void> => {
    const isCurrent = () => scopeRef.current === scope && scope.active;
    const apply = () => {
      if (!isCurrent()) return;
      flushSync(() => onDraftChange(update));
      setAttachmentError(null);
      if (restoreFocus && document.activeElement === document.body) textareaRef.current?.focus();
    };
    const strip = attachmentsRef.current as (HTMLDivElement & {
      startViewTransition?: (update: () => void) => ViewTransition;
    }) | null;
    if (typeof strip?.startViewTransition !== 'function' || reducedMotionRef.current) {
      apply();
      return;
    }
    attachmentTransitionRef.current?.skipTransition();
    const transition = strip.startViewTransition(apply);
    attachmentTransitionRef.current = transition;
    // Chromium rejects ready when a second interaction interrupts the snapshot.
    void transition.ready.catch(() => {});
    const clear = () => {
      if (attachmentTransitionRef.current === transition) attachmentTransitionRef.current = null;
    };
    void transition.finished.then(clear, clear);
    await transition.updateCallbackDone;
  }, [onDraftChange, scope]);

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
    async (files: readonly File[], source: 'clipboard' | 'drop'): Promise<void> => {
      const isCurrent = (): boolean => scopeRef.current === scope && scope.active;
      if (!isCurrent() || inputLocked || sending || scope.submitting || scope.reading) return;
      if (!canAttach) {
        setAttachmentError(running ? '运行中仅接受文本补充。' : replyMode ? '此问题仅接受文本回复。' : '当前模型不支持图片输入。');
        return;
      }
      const candidates = files.filter((file) => file.size > 0);
      if (candidates.length === 0) {
        return;
      }
      scope.reading = true;
      setReadingAttachments(true);
      try {
        validateImageAttachmentSelection([...attachments, ...candidates]);
        const created: RendererImageAttachment[] = [];
        for (const file of candidates) {
          created.push(await createFileImageAttachment(file, source));
          if (!isCurrent()) return;
        }
        await updateAttachments((current) => {
          const nextAttachments = [...current.attachments, ...created];
          validateImageAttachmentSelection(nextAttachments);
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
    [attachments, canAttach, inputLocked, replyMode, running, scope, sending, updateAttachments]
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
    // Scroll only the suggestions, keeping the composer and transcript in place.
    const row = selected.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    const top = bounds.top + list.clientTop;
    const bottom = bounds.bottom - list.clientTop;
    if (row.top < top) list.scrollTop += Math.floor(row.top - top);
    else if (row.bottom > bottom) list.scrollTop += Math.ceil(row.bottom - bottom);
  }, [selectedSuggestionId, selectedSuggestionIndex]);

  return {
    addFiles, applyCompletion, attachmentError, attachmentIds, attachments, attachmentsRef,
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
