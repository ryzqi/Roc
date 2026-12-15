import {DetailsMotion} from '../shared/DetailsMotion';
import {DesktopIcon} from '../shared/DesktopIcon';
import {usePreventCanvasEviction} from '../app/canvas-retention-scope';
import {ActionButton} from '../shared/form-ui';
import {ChoiceField} from '../shared/ChoiceField';
import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {FilePlus} from 'reicon-react/icons/FilePlus';
import {Link2} from 'reicon-react/icons/Link2';
import {NoteText} from 'reicon-react/icons/NoteText';
import {Trash2} from 'reicon-react/icons/Trash2';
import type {ReadingNote} from '../../shared/schemas/research-reading';
import type {ResearchLibraryItem} from '../../shared/types';
import type {RocClient} from '../shared/roc-client';
import {useAsyncAction,useAsyncResource} from '../app/use-async-resource';
import {BEFORE_NAVIGATE,cancelNavigation,type NavigationRequest} from '../app/navigation-guard';
import {ConfirmDialog} from '../shell/ConfirmDialog';
import ReadingNoteEditor from './ReadingNoteEditor';
import {useViewSelected} from '../shared/view-activity';
import {ReadingViewBoundary} from './ReadingViewBoundary';
import './reading.css';
type Draft = Pick<ReadingNote,'id'|'title'|'markdown'|'itemId'|'archived'>;
type Operation = 'export'|'reload'|'delete';
export default function ReadingNotesPanel({client,projectId,items,writable,itemId=null,seed=null,onSeedConsumed,onReveal}: {
  client:RocClient;projectId:string;items:ResearchLibraryItem[];writable:boolean;itemId?:string|null;
  seed?:{id:string;text:string}|null;onSeedConsumed?:()=>void;onReveal?:()=>void;
}):React.JSX.Element {
  const selected=useViewSelected(),readingRoot=useRef<HTMLElement>(null);
  const titleInput=useRef<HTMLInputElement>(null),createButton=useRef<HTMLButtonElement>(null),focusNewNote=useRef<string|null>(null);
  const list=useAsyncResource(projectId,()=>client.api.research.listReadingNotes({projectId}),{label:'读取笔记'});
  const wasSelected=useRef(selected);
  useEffect(()=>{
    const resumed=selected&&!wasSelected.current;
    wasSelected.current=selected;
    // Other retained panels can save notes. Refresh the list without replacing the editor's draft or revision baseline.
    if(resumed)list.reload();
  },[selected,list.reload]);
  const [draft,setDraft]=useState<Draft|null>(null),[baseline,setBaseline]=useState<ReadingNote|null>(null);
  const [error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false),[filter,setFilter]=useState(''),[archived,setArchived]=useState(false);
  const [conflict,setConflict]=useState(false),[session,setSession]=useState(0);
  const [operation,setOperation]=useState<Operation|null>(null),[discardOpen,setDiscardOpen]=useState(false);
  const [deleting,setDeleting]=useState(false),[deleted,setDeleted]=useState(false);
  const saving=useRef(false),mounted=useRef(true),lastSeed=useRef<string|null>(null);
  const errorId=useId(),problem=useRef<HTMLParagraphElement>(null);
  const leave=useRef<{resume:()=>void;request?:NavigationRequest}|null>(null);
  const operationRef=useRef<Operation|null>(null),deletingRef=useRef(false);
  const exportNote=useAsyncAction((note:ReadingNote)=>client.api.research.exportReadingNote({
    projectId,noteId:note.id,expectedRevision:note.revision
  }),{label:'导出笔记'});
  const reread=useAsyncAction(()=>client.api.research.listReadingNotes({projectId}),{label:'重读笔记'});
  const pending=busy||operation!==null;
  const dirty=draft!==null && (baseline===null || draft.title.trim()!==baseline.title || draft.markdown!==baseline.markdown ||
    draft.itemId!==baseline.itemId || draft.archived!==baseline.archived);
  usePreventCanvasEviction(dirty || pending);
  const latest=useRef({projectId,session,draft,baseline,writable});
  latest.current={projectId,session,draft,baseline,writable};
  const save=useCallback(async():Promise<boolean>=>{
    const {draft:current,baseline:previous,session:editing}=latest.current;
    if(!current?.title.trim() || !mounted.current || saving.current || operationRef.current!==null || !latest.current.writable ||
      latest.current.projectId!==projectId)return false;
    const expectedRevision=previous?.revision??0;
    const sameEditor=()=>mounted.current && latest.current.projectId===projectId && latest.current.session===editing &&
      latest.current.draft?.id===current.id && latest.current.baseline===previous;
    const fail=(message:string):false=>{
      if(sameEditor() && latest.current.draft===current){setError(message);setConflict(true);}
      return false;
    };
    saving.current=true;setBusy(true);setError(null);exportNote.reset();reread.reset();
    try{const {id,title,markdown,itemId,archived}=current;
      const result=await client.api.research.saveReadingNote({id,title,markdown,itemId,archived,projectId,expectedRevision});
      if(!sameEditor())return false;
      if(!result.ok)return fail(result.error.message);
      if(result.data.projectId!==projectId || result.data.id!==id || result.data.revision!==expectedRevision+1)
        return fail('保存回执与当前笔记或版本不符。请核对后重试。');
      // Only the submitted version advances. Edits made while saving stay in the draft.
      latest.current.baseline=result.data;setBaseline(result.data);setConflict(false);setDiscardOpen(false);list.reload();return true;
    }catch(error){return fail(String(error));}
    finally{saving.current=false;if(mounted.current)setBusy(false);}
  },[client,projectId,list.reload,exportNote.reset,reread.reset]);
  const beginOperation=(next:Operation):boolean=>{
    if(saving.current || operationRef.current!==null)return false;
    operationRef.current=next;setOperation(next);setError(null);exportNote.reset();reread.reset();return true;
  };
  const finishOperation=():void=>{operationRef.current=null;if(mounted.current)setOperation(null);};
  const deleteCurrentNote=async():Promise<void>=>{
    const {draft:current,baseline:stored}=latest.current;
    if(!current || !writable || operationRef.current!=='delete' || deletingRef.current)return;
    deletingRef.current=true;setDeleting(true);
    try{
      if(stored){
        const result=await client.api.research.deleteReadingNote({projectId,noteId:stored.id,expectedRevision:stored.revision});
        if(!mounted.current)return;
        if(!result.ok){setError(result.error.message);setConflict(true);return;}
      }
      latest.current={...latest.current,draft:null,baseline:null};setDraft(null);setBaseline(null);setConflict(false);setDeleted(true);list.reload();
    }catch(error){if(mounted.current){setError(String(error));setConflict(true);}}
    finally{deletingRef.current=false;if(mounted.current)setDeleting(false);finishOperation();}
  };
  const exportStoredNote=async():Promise<void>=>{
    const note=latest.current.baseline;
    if(!note || dirty || !beginOperation('export'))return;
    try{await exportNote.run(note);}finally{finishOperation();}
  };
  const reloadStoredNote=async():Promise<void>=>{
    const current=latest.current.draft;
    if(!current || !beginOperation('reload'))return;
    setDiscardOpen(false);
    try{
      const result=await reread.run();
      if(!mounted.current || !result.ok)return;
      const stored=result.data.find(note=>note.id===current.id)??null;
      setDraft(stored);setBaseline(stored);setConflict(false);setSession(value=>value+1);list.reload();
    }finally{finishOperation();}
  };
  useLayoutEffect(()=>{mounted.current=true;return()=>{
    mounted.current=false;leave.current?.request?.cancel();leave.current=null;
  };},[projectId,session]);
  useEffect(()=>{
    if(!selected)return;
    if(draft && focusNewNote.current===draft.id){
      focusNewNote.current=null;titleInput.current?.focus();titleInput.current?.select();
    }else if(deleted && !pending && list.status==='ready'){createButton.current?.focus({preventScroll:true});}
  },[draft?.id,selected,deleted,pending,list.status]);
  const continueAfterSave=useCallback((resume:()=>void,request?:NavigationRequest):void=>{
    if(!request)cancelNavigation();
    leave.current=null;
    if(operationRef.current!==null || (!saving.current && dirty && (!writable || conflict || !draft?.title.trim()))){
      request?.cancel();onReveal?.();
      if(operationRef.current!==null)setError('请先完成或取消当前笔记操作。');
      else if(!writable)setError('笔记已变为只读，未保存的草稿已保留。');
      else if(!draft?.title.trim())setError('请填写笔记标题。');
      requestAnimationFrame(()=>{
        if(!latest.current.draft?.title.trim())titleInput.current?.focus();
        else problem.current?.focus();
      });
      return;
    }
    if(!saving.current && !dirty){resume();return;}
    leave.current={resume,request};
    if(!saving.current)void save();
  },[dirty,writable,conflict,draft,onReveal,save]);
  useEffect(()=>{
    const next=leave.current;
    if(next && !busy && !saving.current){
      leave.current=null;
      if(!next.request || next.request.isCurrent())continueAfterSave(next.resume,next.request);
      return;
    }
    if(!writable || !dirty || pending || conflict || !draft?.title.trim())return;
    const timer=setTimeout(()=>void save(),900);return()=>clearTimeout(timer);
  },[writable,dirty,busy,pending,conflict,draft,save,continueAfterSave]);
  useEffect(()=>{
    if(!dirty && !busy && operation!=='delete')return;
    const navigation=(event:Event):void=>{
      const request=(event as CustomEvent<NavigationRequest>).detail;
      if(!request?.defer){event.preventDefault();return;}
      continueAfterSave(request.defer(),request);
    };
    const unload=(event:BeforeUnloadEvent):void=>{event.preventDefault();event.returnValue='';};
    window.addEventListener(BEFORE_NAVIGATE,navigation);window.addEventListener('beforeunload',unload);
    return()=>{window.removeEventListener(BEFORE_NAVIGATE,navigation);window.removeEventListener('beforeunload',unload);};
  },[dirty,busy,operation,continueAfterSave]);
  const open=(note:ReadingNote):void=>{
    if(note.id===draft?.id){cancelNavigation();leave.current=null;return;}
    continueAfterSave(()=>{
      setDraft(note);setBaseline(note);setConflict(false);setError(null);setDeleted(false);exportNote.reset();reread.reset();setSession(value=>value+1);
    });
  };
  const create=(title='未命名笔记',markdown=''):void=>continueAfterSave(()=>{
    if(!writable || list.status!=='ready')return;
    const existing=list.data??[];let candidate=title;let number=2;while(existing.some(note=>note.title===candidate && !note.archived))candidate=`${title} ${number++}`;
    const id=crypto.randomUUID();focusNewNote.current=id;setFilter('');
    setBaseline(null);setDraft({id,title:candidate,markdown,itemId,archived:false});setConflict(false);setError(null);setDeleted(false);exportNote.reset();reread.reset();setSession(value=>value+1);
  });
  useEffect(()=>{
    if(!writable || !seed || seed.id===lastSeed.current || list.status!=='ready' || dirty || pending)return;
    lastSeed.current=seed.id;create('阅读摘录',seed.text);onSeedConsumed?.();
  },[writable,seed,list.status,dirty,pending]);
  const link=(title:string):void=>{
    const note=list.data?.find(note=>!note.archived && note.title.toLocaleLowerCase()===title.toLocaleLowerCase());
    if(note)open(note);else if(writable)create(title);else setError('该链接的笔记尚未创建，只读状态下无法新建。');
  };
  const backlinks=(list.data??[]).filter(note=>!note.archived && note.id!==draft?.id && note.links.some(title=>title.toLocaleLowerCase()===draft?.title.toLocaleLowerCase()));
  const visibleNotes=(list.data??[]).filter(note=>(archived||!note.archived)&&(!itemId||note.itemId===itemId)&&`${note.title} ${note.markdown}`.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  return <ReadingViewBoundary selected={selected} identity={JSON.stringify([projectId,itemId,filter,archived,draft?.id])}
    containerRef={readingRoot} scrollSelectors={['.reading-notes-list','.reading-note-detail']}>
    <section ref={readingRoot} className="reading-notes" data-testid="notes-panel" aria-label="阅读笔记"
    onKeyDown={event=>{if((event.metaKey||event.ctrlKey)&&event.key==='s'&&!event.nativeEvent.isComposing){event.preventDefault();if(dirty)void save();}}}>
    <header className="reading-toolbar reading-notes-header">
      <DesktopIcon glyph={NoteText}/><h2>阅读笔记</h2>
      <span className="tabular-nums text-ink-muted">{visibleNotes.length.toLocaleString('zh-CN')} 篇</span>
      {writable ? <button ref={createButton} type="button" disabled={list.status!=='ready' || operation!==null} onClick={()=>create()} data-testid="notes-create"><DesktopIcon glyph={FilePlus}/>新建笔记</button> : null}
    </header>
    {list.error?<p role="alert" className="p-2">{list.error}<button type="button" onClick={list.reload}>重试</button></p>:null}
    <div className="reading-notes-workspace">
      <aside className="reading-notes-index" aria-label="笔记列表">
        <div className="reading-notes-search">
          <input aria-label="搜索笔记" placeholder="搜索笔记" value={filter} onChange={event=>setFilter(event.target.value)}/>
          <label><input type="checkbox" checked={archived} onChange={event=>setArchived(event.target.checked)}/>含归档</label>
        </div>
        <ChoiceField className="reading-notes-picker" aria-label="选择笔记" value={draft?.id??''} disabled={operation!==null} onChange={choiceValue =>{const note=list.data?.find(note=>note.id===choiceValue);if(note)open(note);}}>
          <option value="">选择笔记</option>{visibleNotes.map(note=><option key={note.id} value={note.id}>{note.archived?'[归档] ':''}{note.title}</option>)}
        </ChoiceField>
        <ul className="reading-notes-list">
          {selected?visibleNotes.map(note=><li key={note.id}><button type="button" disabled={operation!==null} aria-current={draft?.id===note.id?'true':undefined} onClick={()=>open(note)}>
            <strong>{note.title}</strong>
            <span className="reading-note-excerpt">{note.markdown.replace(/[#*`$>]/g,'').trim().slice(0,140)||'空白笔记'}</span>
            <small>{note.archived?'已归档':note.itemId?'文献笔记':'独立笔记'}</small>
          </button></li>):null}
          {list.status==='ready'&&visibleNotes.length===0?<li className="reading-notes-no-results">{filter?'没有匹配的笔记':'尚无笔记'}</li>:null}
        </ul>
      </aside>
      <div className="reading-note-detail">
        <div className="reading-toolbar reading-note-savebar">
          <span role="status" className="text-ink-muted">{operation==='delete'?(deleting?'删除中…':'等待确认删除'):operation==='export'?'导出中…':operation==='reload'?'重读中…':busy?'保存中…':conflict?'保存未完成':dirty?'未保存':draft?'已保存':deleted?'笔记已删除':list.status==='loading'?'读取笔记…':null}</span>
          {draft&&writable?<div className="reading-note-actions">
            <button type="button" disabled={pending} onClick={()=>beginOperation('delete')} data-testid="notes-delete"><DesktopIcon glyph={Trash2}/>删除笔记</button>
            <ActionButton variant="unstyled" loading={busy} type="button" disabled={pending||!draft.title.trim()} aria-busy={busy} onClick={()=>void save()} data-testid="notes-save">
              {busy?'保存中…':'保存 ⌘S'}</ActionButton>
          </div>:null}
        </div>
        {error||exportNote.error||reread.error?<p ref={problem} tabIndex={-1} id={errorId} role="alert" className="p-2 text-[var(--st-warn)]">{error??exportNote.error??reread.error}</p>:null}
        {!draft?<div className="reading-notes-empty"><DesktopIcon glyph={NoteText}/><h3>{visibleNotes.length ? '未选择笔记' : filter ? '没有匹配的笔记' : '暂无笔记'}</h3>
          {writable&&list.status==='ready'?<ActionButton variant="secondary" disabled={pending} onClick={()=>create()} data-testid="notes-empty-create"><DesktopIcon glyph={FilePlus}/>新建笔记</ActionButton>:null}
        </div>:<>
          <input ref={titleInput} className="reading-note-title" aria-label="笔记标题" value={draft.title} maxLength={200} readOnly={!writable}
            aria-invalid={!draft.title.trim()} aria-describedby={error&&!draft.title.trim()?errorId:undefined}
            disabled={draft.archived||operation==='reload'||operation==='delete'} onChange={event=>{if(writable){if(!conflict)setError(null);setDraft({...draft,title:event.target.value});}}}/>
          <DetailsMotion className="reading-disclosure reading-note-options">
            <summary data-testid="notes-options">笔记信息</summary>
            <div className="reading-toolbar">
              <label>关联文献 <ChoiceField aria-label="关联文献" value={draft.itemId??''} disabled={!writable||draft.archived||operation==='reload'||operation==='delete'} onChange={choiceValue =>setDraft({...draft,itemId:choiceValue||null})}>
                <option value="">独立笔记</option>{items.map(item=><option key={item.id} value={item.id}>{item.metadata.title}</option>)}
              </ChoiceField></label>
              <button type="button" disabled={dirty||pending||!baseline} onClick={()=>void exportStoredNote()}>导出 .md</button>
              {writable ? <button type="button" disabled={!writable||pending} onClick={()=>setDraft({...draft,archived:!draft.archived})}>{draft.archived?'恢复笔记':'归档笔记'}</button> : null}
            </div>
          </DetailsMotion>
          {!writable&&dirty?<p className="p-2 text-ink-muted">当前为只读，未保存草稿已保留。可复制内容，或放弃草稿并重读。</p>:null}
          {conflict||(!writable&&dirty)?<div className="reading-toolbar">
            <button type="button" disabled={pending} onClick={()=>setDiscardOpen(true)}>放弃草稿并重读</button>
            {writable ? <button type="button" disabled={pending} onClick={()=>{setBaseline(null);setDraft({...draft,id:crypto.randomUUID(),title:`${draft.title}（副本）`});setConflict(false);}}>将草稿另存为副本</button> : null}
          </div>:null}
          <ReadingNoteEditor key={`${draft.id}:${session}:${draft.archived}`} markdown={draft.markdown} editable={writable&&!draft.archived&&operation!=='reload'&&operation!=='delete'}
            titles={(list.data??[]).filter(note=>!note.archived&&note.id!==draft.id).map(note=>note.title)}
            onChange={markdown=>{if(writable)setDraft(current=>current?{...current,markdown}:current);}} onLink={link}/>
          {backlinks.length?<DetailsMotion className="reading-disclosure reading-note-backlinks"><summary><span className="inline-flex items-center gap-2"><DesktopIcon glyph={Link2}/><span>反向链接 {backlinks.length}</span></span></summary><div className="reading-toolbar">{backlinks.map(note=><button type="button" key={note.id} disabled={operation!==null} onClick={()=>open(note)}>{note.title}</button>)}</div></DetailsMotion>:null}
        </>}
      </div>
    </div>
    <ConfirmDialog open={discardOpen} title="重读当前笔记" message="放弃未保存的草稿并载入已保存版本。重读成功后无法恢复这份草稿。"
      confirmLabel="放弃草稿并重读" tone="destructive" confirmDisabled={pending} testId="notes-discard-dialog"
      onCancel={()=>setDiscardOpen(false)} onConfirm={()=>void reloadStoredNote()}/>
    <ConfirmDialog open={operation==='delete'} title="删除阅读笔记" message={`删除“${draft?.title??''}”及其未保存修改？此操作无法撤销。`}
      confirmLabel="删除笔记" tone="destructive" confirmDisabled={!writable} pending={deleting} testId="notes-delete-dialog"
      onCancel={()=>{if(!deletingRef.current)finishOperation();}} onConfirm={deleteCurrentNote}/>
  </section></ReadingViewBoundary>;
}
