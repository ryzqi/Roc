import {useCallback, useEffect, useState} from 'react';

import {attachmentErrorMessage} from './file-attachments';

import type {RunInputKind} from './session-store';

import type {AssistantComposerProps} from './composer-types';
import type {parseSlashSkillCommand} from './slash-skill-command';
import type {RefObject} from 'react';

export type ComposerScope = {
  onDraftChange: AssistantComposerProps['onDraftChange'];
  active: boolean; reading: boolean; submitting: boolean;
};
type SubmissionIntent = 'send' | 'reply' | RunInputKind;
const SUBMISSION_PENDING_LABELS: Record<SubmissionIntent, string> = {
  send: '正在发送…',
  reply: '正在提交回复…',
  steer: '正在提交纠正…',
  follow_up: '正在提交追加…'
};

type SubmitOptions = Pick<AssistantComposerProps,
  'draft' | 'onDraftChange' | 'imageInputSupported' | 'sending' | 'running' | 'replyMode' | 'onSend'> & {
  scopeRef: RefObject<ComposerScope>; scope: ComposerScope; inputLocked: boolean;
  slashCommand: ReturnType<typeof parseSlashSkillCommand>; setAttachmentError: (message: string | null) => void;
};
export function useComposerSubmit({draft, onDraftChange, imageInputSupported, sending, running, replyMode, onSend,
  scopeRef, scope, inputLocked, slashCommand, setAttachmentError}: SubmitOptions) {
  const {text, attachments} = draft;
  const [submitting, setSubmitting] = useState(false);
  const [submittedIntent, setSubmittedIntent] = useState<SubmissionIntent | null>(null);
  const [runInputKind, setRunInputKind] = useState<RunInputKind>('steer');
  const sendPending = sending || submitting;
  const currentIntent: SubmissionIntent = replyMode ? 'reply' : running ? runInputKind : 'send';
  const pendingSendLabel = SUBMISSION_PENDING_LABELS[submittedIntent ?? currentIntent];
  useEffect(() => {
    setSubmitting(false);
    setSubmittedIntent(null);
    setRunInputKind('steer');
  }, [scope]);
  // Keep the original action while either the local request or its owner is pending.
  useEffect(() => {
    if (!sendPending) setSubmittedIntent(null);
  }, [sendPending]);

  const submit = useCallback(async (): Promise<void> => {
    const isCurrent = (): boolean => scopeRef.current === scope && scope.active;
    if (!isCurrent() || sending || inputLocked || scope.submitting || scope.reading) {
      return;
    }
    const parsed = slashCommand;
    if (running && (attachments.length > 0 || parsed.kind === 'ok')) {
      setAttachmentError('运行中仅接受文本补充。请移除附件和技能命令后重试。');
      return;
    }
    const payload = parsed.kind === 'ok' ? parsed.input : text;
    if (payload.trim().length === 0) {
      return;
    }
    if (!replyMode && attachments.some((attachment) => attachment.kind === 'image') && !imageInputSupported) {
      setAttachmentError('请移除图片或切换到支持图片的模型。');
      return;
    }
    const submittedDraft = draft;
    scope.submitting = true;
    setSubmittedIntent(replyMode ? 'reply' : running ? runInputKind : 'send');
    setSubmitting(true);
    setAttachmentError(null);
    try {
      const ok = await onSend({
        text: payload,
        attachments: replyMode ? [] : attachments.map(({ previewUrl: _previewUrl, ...attachment }) => attachment),
        explicitSkillIds: parsed.kind === 'ok' ? parsed.explicitSkillIds : [],
        ...(running ? {runInputKind} : {})
      });
      if (!isCurrent()) return;
      if (ok) {
        onDraftChange((current) => current === submittedDraft ? { text: '', attachments: [] } : current);
        setAttachmentError(null);
      }
    } catch (caught) {
      if (isCurrent()) setAttachmentError(attachmentErrorMessage(caught));
    } finally {
      scope.submitting = false;
      if (isCurrent()) setSubmitting(false);
    }
  }, [attachments, draft, imageInputSupported, inputLocked, onDraftChange, onSend, replyMode, runInputKind, running, scope, sending, slashCommand, text]);

  return {submit, sendPending, pendingSendLabel, runInputKind, setRunInputKind};
}
