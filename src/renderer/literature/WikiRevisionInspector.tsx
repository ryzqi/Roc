import {TechnicalDetails} from '../shared/TechnicalDetails';
import {AnchoredPopover} from '../shell/AnchoredPopover';
import {reasons} from './wiki-page-presentation';
import {useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {ViewActivity} from '../shared/view-activity';

import type {RocClient} from '../shared/roc-client';
import {useAsyncAction, useAsyncResource} from '../app/use-async-resource';

import {ActionButton, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

import type {WikiPaperKnowledgeSource} from '../../shared/schemas/research-wiki-pages';
import {ScientificPaperKnowledge} from './ScientificPaperKnowledge';

import type {PaperSource} from '../../shared/schemas/research-paper-card';

const button = formSecondaryButtonClass;
export function ScientificPaperSourceReference({client, projectId, source}: {
  client: RocClient; projectId: string; source: WikiPaperKnowledgeSource
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [visit, setVisit] = useState(0);
  const retained = useRef<ReactNode>(null);
  const content = <ScientificPaperKnowledge key={visit} client={client} projectId={projectId} reference={source}/>;
  useLayoutEffect(() => {
    if (open) retained.current = content;
  });
  return <AnchoredPopover open={open} onOpenChange={next => {
    // Each opening still performs a fresh source check, including a rapid
    // reopen. The prior visit only survives long enough to paint its exit.
    if (next && !open) setVisit(current => current + 1);
    setOpen(next);
  }} label="科研知识来源状态"
    renderTrigger={props => <button {...props} className={button}>科研知识来源状态</button>}>
    <ViewActivity active={open}>{open ? content : retained.current}</ViewActivity>
  </AnchoredPopover>;
}

export function PaperOriginal({client, projectId, source}: {client: RocClient; projectId: string; source: PaperSource}): React.JSX.Element {
  // A changed source must not retain an excerpt, error or in-flight result from the previous scope.
  return <PaperOriginalContext key={JSON.stringify([projectId, source.documentId, source.knowledgeDocumentId, source.chunkId, source.indexedVersion])}
    client={client} projectId={projectId} source={source}/>;
}

function PaperOriginalContext({client, projectId, source}: {client: RocClient; projectId: string; source: PaperSource}): React.JSX.Element {
  const [request, setRequest] = useState(0);
  const read = useAsyncResource(request === 0 ? null : `paper-original:${request}`, () => client.api.research.readKnowledgeContext({
    projectId, chunkId: source.chunkId, expectedIndexedVersion: source.indexedVersion, maxChars: 4000, neighbors: true
  }), {label: '读取论文原文'});
  const original = read.status === 'ready' ? read.data : null;
  return <TechnicalDetails label={`论文原文：${source.sectionPath.join(' / ') || source.locator}`}>
    <p className="text-xs text-ink-muted">{source.locator}</p>
    <ActionButton variant="compact" aria-label="读取原文上下文" loading={read.status === 'loading'} loadingLabel="正在读取原文上下文…"
      onClick={() => setRequest(value => value + 1)}>读取原文上下文</ActionButton>
    <FeedbackMotion>{read.error && <ActionStatus state="error" className="text-xs">{read.error}</ActionStatus>}</FeedbackMotion>
    {original && <blockquote className="ui-scroll-region max-h-60 whitespace-pre-wrap break-words border-l-[0.5px] border-line-default pl-3 text-xs">
      {original.context.content}{original.neighbors.map(context => `\n\n${context.locator ?? ''}\n${context.content}`).join('')}
    </blockquote>}
  </TechnicalDetails>;
}

export function WikiRevisionInspector({client, projectId, pageId, currentRevision, writable, locked, onPending, onChanged}: {
  client: RocClient; projectId: string; pageId: string; currentRevision: number; writable: boolean; locked: boolean;
  onPending: (value: boolean) => void; onChanged: () => void
}): React.JSX.Element {
  const [offset, setOffset] = useState(0), [selected, setSelected] = useState<number | null>(null);
  const submitting = useRef(false), mounted = useRef(true);
  const history = useAsyncResource(`wiki-history:${pageId}:${offset}`, () => client.api.research.wikiHistory({projectId, pageId, offset}), {label: '读取修订历史'});
  const old = useAsyncResource(selected === null ? null : `wiki-revision:${pageId}:${selected}`,
    () => client.api.research.wikiRevision({projectId, pageId, revision: selected!}), {label: '读取历史修订'});
  const rollback = useAsyncAction((targetRevision: number) => client.api.research.rollbackWiki({
    projectId, pageId, expectedRevision: currentRevision, targetRevision
  }), {label: '恢复历史草稿'});
  useEffect(() => {
    mounted.current = true;
    return () => {mounted.current = false; onPending(false);};
  }, [onPending]);
  const restore = async (): Promise<void> => {
    if (!writable || locked || submitting.current || selected === null || selected === currentRevision || old.data === null) return;
    submitting.current = true; onPending(true);
    try {
      const result = await rollback.run(selected);
      if (mounted.current && result.ok) onChanged();
    } finally {
      submitting.current = false;
      if (mounted.current) onPending(false);
    }
  };
  return <section className="space-y-2 border-t-[0.5px] border-line-default pt-3" data-testid="wiki-history">
    {writable && <p className="text-xs">恢复会新增修订并保留旧依据；旧来源仍需核查。生成章节在下一次来源更新时可能重新编译。</p>}
    {history.status === 'loading' && <ActionStatus state="pending" className="text-xs">正在读取修订历史…</ActionStatus>}
    <div className="flex flex-wrap gap-2">{history.data?.map(item => <button key={item.revision} className={`${button} aria-pressed:bg-[var(--overlay-active)]`}
      aria-pressed={selected === item.revision} disabled={rollback.pending} onClick={() => setSelected(item.revision)}>
      <span className="tabular-nums">r{item.revision}</span><span>{reasons[item.reason]}</span>
    </button>)}</div>
    <FeedbackMotion>{(history.error || old.error || rollback.error) && <ActionStatus state="error">{history.error ?? old.error ?? rollback.error}</ActionStatus>}</FeedbackMotion>
    <div className="flex flex-wrap gap-2"><button className={button} disabled={rollback.pending || offset === 0} onClick={() => setOffset(v => Math.max(0, v - 50))}>较新修订</button>
      <button className={button} disabled={rollback.pending || history.data?.length !== 50} onClick={() => setOffset(v => v + 50)}>更早修订</button></div>
    {old.status === 'loading' && <ActionStatus state="pending" className="text-xs">正在读取历史 r{selected}…</ActionStatus>}
    {old.data && <div className="ui-scroll-region max-h-60 space-y-2" data-testid="wiki-history-content">
      <p className="flex flex-wrap gap-x-2 text-xs"><span className="tabular-nums">历史 r{old.data.revision}</span><span>以下为当时保存的内容与引用 ID</span></p>
      {old.data.sections.map(section => <div key={section.id}><h4>{section.title}</h4><p className="whitespace-pre-wrap break-words text-xs">{section.body}</p>
        <p className="break-all text-xs text-ink-muted">引用：{section.evidenceIds.join('、') || '无'}</p></div>)}</div>}
    {writable && selected !== null && selected !== currentRevision && <ActionButton variant="compact" aria-label={`恢复 r${selected} 为新修订`}
      loading={rollback.pending} loadingLabel={`正在恢复 r${selected}…`} disabled={locked || rollback.pending || old.data === null}
      onClick={() => {void restore();}}>恢复 r{selected} 为新修订</ActionButton>}
  </section>;
}
