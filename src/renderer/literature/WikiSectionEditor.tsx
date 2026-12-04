import {useEffect, useRef, useState} from 'react';

import {LazyBoundary, retryableLazy} from '../shell/LazyBoundary';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction} from '../app/use-async-resource';

import {ActionButton, formInputClass, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

import type {WikiPage, WikiSection} from '../../shared/schemas/research-wiki-pages';

import {useLiteratureEditor} from './literature-editor-guard';

const ScientificMarkdown = retryableLazy(() => import('./ScientificMarkdown'));
const button = formSecondaryButtonClass;
const field = formInputClass;
export function WikiSectionEditor({client, projectId, data, section, writable, onClose, onSaved}: {
  client: RocClient; projectId: string; data: WikiPage; section: WikiSection; writable: boolean; onClose: () => void; onSaved: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState({title: section.title, body: section.body});
  const current = useRef(draft), baseline = useRef(draft), submitting = useRef(false), mounted = useRef(true);
  const {title, body} = draft;
  const save = useAsyncAction((value: typeof draft) => client.api.research.saveWiki({projectId, pageId: data.page.id, expectedRevision: data.page.revision,
    expectedBasisDigest: data.basisDigest, section: {id: section.id, ...value, evidenceIds: section.evidenceIds,
      claimIds: section.claimIds, links: section.links, paperSources: section.paperSources,
      paperKnowledgeSources: section.paperKnowledgeSources,
      ...(value.body === section.body && section.scientificExplanation ? {scientificExplanation: section.scientificExplanation} : {}),
      ...(value.body === section.body && section.scientificStatements ? {scientificStatements: section.scientificStatements} : {})
    }}), {label: '保存人工章节'});
  const editor = useLiteratureEditor({label: 'Wiki 人工章节', dirty: () => current.current.title !== baseline.current.title ||
    current.current.body !== baseline.current.body, busy: () => submitting.current, discard: () => {
      current.current = baseline.current; setDraft(current.current); save.reset(); editor.notify();
    }});
  useEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const change = (patch: Partial<typeof draft>): void => {
    if (!writable || submitting.current) return;
    current.current = {...current.current, ...patch}; setDraft(current.current); editor.notify();
  };
  const submit = async (): Promise<void> => {
    const value = current.current;
    if (!writable || submitting.current || !value.title.trim() || !value.body.trim()) return;
    submitting.current = true; editor.notify();
    try {
      const result = await save.run(value);
      if (!mounted.current || !result.ok) return;
      baseline.current = value; onSaved();
    } finally {
      submitting.current = false;
      if (mounted.current) editor.notify();
    }
  };
  return <form className="space-y-3" data-testid="wiki-section-editor" aria-busy={save.pending} onSubmit={event => {event.preventDefault(); void submit();}}>
    <label className="flex flex-col gap-2 text-xs">章节标题<input aria-label="章节标题" className={field} value={title} maxLength={300} required readOnly={!writable} disabled={save.pending} onChange={event => change({title: event.target.value})}/></label>
    <div className="knowledge-editor-preview">
      <label className="flex min-w-0 flex-col gap-2 text-xs">章节正文<textarea aria-label="章节正文" className={`${field} min-h-64 resize-y py-2`} value={body} maxLength={6000} required readOnly={!writable} disabled={save.pending} onChange={event => change({body: event.target.value})}/></label>
      <section className="knowledge-live-preview" aria-label="章节实时预览" data-testid="wiki-section-preview">
        <h4>实时预览</h4><LazyBoundary fallback={<p className="whitespace-pre-wrap">{body}</p>}><ScientificMarkdown text={body}/></LazyBoundary>
      </section>
    </div>
    <FeedbackMotion>{save.error && <ActionStatus state="error">{save.error}</ActionStatus>}</FeedbackMotion>
    <div className="flex flex-wrap gap-2">{writable && <ActionButton variant="primary" type="submit" aria-label="保存人工章节" loading={save.pending}
      loadingLabel="正在保存人工章节…" disabled={save.pending || !body.trim() || !title.trim()}>保存人工章节</ActionButton>}
      <button type="button" className={button} disabled={save.pending} onClick={() => editor.request(onClose, '继续将放弃尚未保存的 Wiki 人工章节。')}>取消编辑</button></div>
  </form>;
}
