import {DesktopIcon} from '../shared/DesktopIcon';
import {jobs} from './wiki-page-presentation';
import {useVisiblePolling} from '../shared/view-activity';
import {startTransition, useCallback, useEffect, useRef, useState} from 'react';
import {ArrowLeft} from 'reicon-react/icons/ArrowLeft';
import {BookOpen} from 'reicon-react/icons/BookOpen';
import {Plus} from 'reicon-react/icons/Plus';
import {Refresh} from 'reicon-react/icons/Refresh';
import {Search} from 'reicon-react/icons/Search';
import {SegmentedControl} from '../shared/SegmentedControl';
import {SelectMenu} from '../shared/SelectMenu';

import {EmptyState} from '../shell/EmptyState';

import {useAsyncResource} from '../app/use-async-resource';
import {useDebouncedValue} from '../app/use-debounced-value';
import {ActionButton, formPrimaryButtonClass, formSecondaryButtonClass} from '../shared/form-ui';
import {FeedbackMotion,ActionStatus} from '../shared/action-status';

import type {WikiTemplate} from '../../shared/schemas/research-wiki-pages';

import {classification, kinds, layers, templates, templateEntries} from './wiki-page-presentation';
import type {WikiPagesProps} from './wiki-page-presentation';

import {WikiCreatePage} from './WikiCreatePage';
import {WikiPageDetail} from './WikiPageDetail';
import './knowledge-workspace.css';
const button = formSecondaryButtonClass;
export function WikiPages({client, projectId, snapshot, writable, onAskAssistant, onLock}: WikiPagesProps): React.JSX.Element {
  const inspectionAnchor = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(''), [offset, setOffset] = useState(0), [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false), [editing, setEditing] = useState(false);
  const [browsing, setBrowsing] = useState(true);
  const [layer, setLayer] = useState<keyof typeof layers | ''>(''), [template, setTemplate] = useState<WikiTemplate | ''>('');
  const searchQuery = useDebouncedValue(query, 250);
  const pages = useAsyncResource(`wiki-pages:${projectId}:${searchQuery}:${offset}:${layer}:${template}`,
    () => client.api.research.searchWiki({projectId, query: searchQuery, offset,
      ...(layer ? {layers: [layer]} : {}), ...(template ? {templates: [template]} : {})}), {label: '读取 Wiki 页面'});
  const locked = creating || editing;
  useEffect(() => {onLock(locked); return () => onLock(false);}, [locked, onLock]);
  const onEditing = useCallback((value: boolean) => {onLock(value); setEditing(value);}, [onLock]);
  useVisiblePolling(pages.reload, 3000);
  return <div className="knowledge-pages flex min-h-0 min-w-0 flex-1 flex-col" data-testid="wiki-pages" data-browsing={browsing && !creating}>
    <header className="knowledge-toolbar">
      <label className="knowledge-search"><DesktopIcon glyph={Search}/>
        <input type="search" aria-label="搜索持久页面" value={query} disabled={locked}
          onChange={event => {setQuery(event.target.value); setOffset(0); setBrowsing(true);}} placeholder="搜索知识页面"/>
      </label>
      <SegmentedControl ariaLabel="筛选知识层级" value={layer} disabled={locked} size="compact"
        onChange={next => startTransition(() => {setLayer(next); setOffset(0); setBrowsing(true);})}
        options={[{value: '', label: '全部层级'}, ...Object.entries(layers).map(([value, label]) => ({value: value as keyof typeof layers, label}))]}/>
      <SelectMenu label="筛选页面模板" value={template} disabled={locked}
        onChange={next => startTransition(() => {setTemplate(next); setOffset(0); setBrowsing(true);})}
        options={[{value: '', label: '全部模板'}, ...templateEntries.map(([value, label]) => ({value, label}))]}/>
      {writable ? <button type="button" className={formPrimaryButtonClass} disabled={locked}
        onClick={() => {if (!writable) return; onLock(true); setCreating(true); setBrowsing(false);}}><DesktopIcon glyph={Plus}/>新建主题页</button> :
        <span className="text-ink-muted" data-testid="wiki-readonly">只读</span>}
      <ActionButton variant="compact" loading={pages.status === 'loading'} loadingLabel={<span className="sr-only">正在刷新列表…</span>}
        onClick={pages.reload} aria-label="刷新列表" title="刷新列表"><DesktopIcon glyph={Refresh}/></ActionButton>
    </header>
    <FeedbackMotion>{pages.error && <ActionStatus state="error" className="p-3">{pages.error}</ActionStatus>}</FeedbackMotion>
    {searchQuery && pages.data?.degradation === 'embedding_failed' && <ActionStatus state="idle" role="status" className="px-3 pb-2 text-xs text-ink-muted" testId="wiki-search-status">
      语义检索暂不可用，已显示关键词结果。
    </ActionStatus>}
    <div className="knowledge-browser">
      <aside className="knowledge-directory" aria-label="持久页面列表">
        <div className="knowledge-directory-heading"><span>页面目录</span><span>{pages.data?.pages.length ?? 0} 页</span></div>
        <div className="knowledge-directory-scroll">
        {pages.data === null && !pages.error && <ActionStatus state="pending" icon={null} className="p-2 text-xs text-ink-muted">正在读取页面…</ActionStatus>}
        {pages.data?.pages.length === 0 && <p className="p-2 text-xs text-ink-muted">{layer || template ? '没有符合筛选条件的页面。' : searchQuery ? '没有命中。可尝试原始文献检索。' : '暂无页面。先解析论文或捕获原始证据。'}</p>}
        {pages.data?.pages.map(page => <button key={page.id} disabled={locked} aria-current={selected === page.id ? 'page' : undefined}
          data-testid="wiki-page-row" className="knowledge-page-row"
          onClick={() => startTransition(() => {setSelected(page.id); setBrowsing(false);})}>
          <span className="block break-words">{page.title}</span>
          <span className="flex flex-wrap gap-x-2 text-xs text-ink-muted">
            <span>{kinds[page.kind]}</span>
            <span>{classification(page).layer}</span><span>{templates[classification(page).template]}</span>
            <span>{page.job ? jobs[page.job.status] : '待编译'}</span>
          </span>
          {page.matches[0] && <span className="mt-1 flex flex-wrap gap-x-2 text-xs text-ink-muted"><span>{page.matches[0].title}</span><span>{page.matches[0].snippet.slice(0, 100)}</span></span>}
        </button>)}
        </div>
        <div className="knowledge-directory-footer"><button className={button} disabled={locked || offset === 0}
          onClick={() => setOffset(value => Math.max(0, value - 50))}>上一页</button>
          <button className={button} disabled={locked || pages.data?.nextOffset == null}
            onClick={() => setOffset(pages.data?.nextOffset ?? offset)}>下一页</button></div>
      </aside>
      <div ref={inspectionAnchor} className="knowledge-detail">
        <button type="button" className={`knowledge-back ${button}`} disabled={locked}
          onClick={() => setBrowsing(true)}><DesktopIcon glyph={ArrowLeft}/>返回页面目录</button>
        <div className="knowledge-detail-scroll"><div className="knowledge-reading-column">
        {creating ? <WikiCreatePage client={client} projectId={projectId} snapshot={snapshot} writable={writable}
          defaultTemplate={template && template !== 'paper_source' ? template : layer === 'L2' ? 'concept' : 'research_synthesis'} onClose={() => {setCreating(false); setBrowsing(selected === null);}} onCreated={id => {
            setSelected(id); setCreating(false); setLayer(''); setTemplate(''); setQuery(''); setOffset(0); pages.reload();
          }}/> :
          selected === null ? <EmptyState icon={BookOpen} title="选择一页知识"/> :
          <WikiPageDetail inspectionAnchor={inspectionAnchor} key={selected} client={client} projectId={projectId} pageId={selected} writable={writable}
            onAskAssistant={onAskAssistant} onEditing={onEditing} onNavigate={id => startTransition(() => {setSelected(id); setBrowsing(false);})} onChanged={pages.reload}/>}
        </div></div>
      </div>
    </div>
  </div>;
}
