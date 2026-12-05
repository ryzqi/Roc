import {arxivQueryFromInput} from '../../shared/arxiv-identifier';
import {useEffect,useRef,useState} from 'react';
import type {z} from 'zod';
import type {LiteratureAdd} from '../../shared/schemas/literature-import';
import type {radarBrowserPaperSchema} from '../../shared/schemas/research-reading';
import type {RocClient} from '../shared/roc-client';
import {useViewSelected} from '../shared/view-activity';
import {ReadingViewBoundary} from './ReadingViewBoundary';
export default function RadarBrowser({client,source,active,projectId,writable,onImported,onBusyChange}: {
  client:RocClient;source:'cool'|'modelscope';active:boolean;projectId:string;writable:boolean;onImported:()=>void;onBusyChange?:(busy:boolean)=>void;
}):React.JSX.Element {
  const selected=useViewSelected(),readingRoot=useRef<HTMLDivElement>(null);
  const area=useRef<HTMLDivElement>(null),[papers,setPapers]=useState<z.infer<typeof radarBrowserPaperSchema>[]|null>(null);
  const [error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
  const mounted=useRef(true),pending=useRef(false),navigationRevision=useRef(0),activity=useRef(onBusyChange);
  activity.current=onBusyChange;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;navigationRevision.current++;activity.current?.(false);};},[]);
  const begin=(message:string):boolean=>{
    if(pending.current||!mounted.current)return false;
    pending.current=true;activity.current?.(true);setBusy(true);setError(null);setStatus(message);return true;
  };
  const finish=():void=>{
    pending.current=false;
    if(mounted.current){activity.current?.(false);setBusy(false);}
  };
  // ROC-005: The native browser needs current viewport coordinates on scroll and IPC commands; observer sizes omit that position.
  const bounds=()=>{const rect=area.current?.getBoundingClientRect();return{x:Math.max(0,Math.round(rect?.x??0)),y:Math.max(0,Math.round(rect?.y??0)),width:Math.max(0,Math.floor(rect?.width??0)),height:Math.max(0,Math.floor(rect?.height??0))};};
  const command=async(action:'open'|'bounds'|'hide'|'back'|'reload'|'inspect'):Promise<void>=>{
    const interaction=action==='back'||action==='reload'||action==='inspect';
    if(interaction&&!begin(action==='inspect'?'正在读取当前页论文…':'正在更新网页…'))return;
    // Bounds/overlay updates must not discard a slower navigation's failure receipt.
    if(action==='open'||interaction)navigationRevision.current++;
    const revision=navigationRevision.current;
    const current=():boolean=>mounted.current&&revision===navigationRevision.current;
    try{const result=await client.api.research.radarBrowser({action,source,bounds:bounds()});
      if(!current())return;
      if(!result.ok){setError(result.error.message);return;}
      if(action==='open'||action==='back'||action==='reload')setError(null);
      if(action==='inspect'){const found=[...result.data.papers];if(source==='cool' && /^https:\/\/papers\.cool\/(?:venue\/[^/?#]+|arxiv\/\d{4}\.\d{4,5}(?:v\d+)?)(?:[?#]|$)/u.test(result.data.url)&&!found.some(paper=>paper.url===result.data.url))found.unshift({title:'当前 Cool Papers 论文',url:result.data.url,doi:null,arxivId:null});setPapers(found);}
      if(interaction)setStatus('');
    }catch(error){if(current())setError(String(error));}
    finally{if(interaction){if(mounted.current)setStatus('');finish();}}
  };
  useEffect(()=>{
    if(!active || papers!==null){void command('hide');return;}
    let disposed=false,scheduled=0,last='',opened=false;
    const update=():void=>{
      if(disposed)return;
      cancelAnimationFrame(scheduled);
      scheduled=requestAnimationFrame(()=>{
        const blocked=[...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')].some(element=>element.getClientRects().length>0);
        const rect=bounds(),next=JSON.stringify([blocked,rect]);if(next===last)return;last=next;
        if(blocked)void command('hide');else{void command(opened?'bounds':'open');opened=true;}
      });
    };
    update();
    const observer=new ResizeObserver(update);if(area.current)observer.observe(area.current);
    window.addEventListener('resize',update);window.addEventListener('scroll',update,true);
    const overlays=new MutationObserver(update);overlays.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-modal','role','hidden','style','class']});
    return()=>{disposed=true;cancelAnimationFrame(scheduled);observer.disconnect();overlays.disconnect();window.removeEventListener('resize',update);window.removeEventListener('scroll',update,true);void command('hide');};
  },[active,source,papers]);
  const importPaper=async(paper:z.infer<typeof radarBrowserPaperSchema>):Promise<void>=>{
    if(!writable||!begin('正在加入文献库…'))return;
    try{
      if(paper.url.startsWith('https://papers.cool/')){
        const captured=await client.api.research.captureRadarPage({projectId,url:paper.url});if(!mounted.current)return;
        if(!captured.ok)throw new Error(captured.error.message);
        const imported=await client.api.research.importRadarArticle({projectId,articleId:captured.data.id});if(!mounted.current)return;
        if(!imported.ok)throw new Error(imported.error.message);
      } else {
        let entry: LiteratureAdd['entries'][number];
        if(paper.doi) entry={kind:'doi',doi:paper.doi};
        else if(paper.arxivId){
          const query=arxivQueryFromInput(paper.arxivId);
          if(query===null)throw new Error('arXiv 论文编号无效。');
          const search=await client.api.research.searchLiterature({projectId,query,sources:['arxiv'],limit:1,maxPages:1});
          if(!mounted.current)return;
          if(!search.ok)throw new Error(search.error.message);
          if(search.data.status==='failed')throw new Error('暂时无法读取 arXiv 论文，请检查网络或稍后重试。');
          const candidate=search.data.candidates[0];
          if(!candidate)throw new Error(`arXiv 未找到论文 ${paper.arxivId}，请检查论文编号或版本。`);
          entry={kind:'candidate',searchId:search.data.searchId,candidateId:candidate.candidateId};
        } else throw new Error('论文缺少可导入的标识。');
        const result=await client.api.research.addLiterature({projectId,destination:'current_project',requestId:crypto.randomUUID(),
          ingestionPolicy:'fulltext_auto',entries:[entry]});
        if(!mounted.current)return;
        if(!result.ok)throw new Error(result.error.message);
        const {counts,items}=result.data;
        if(counts.skippedArchived>0)throw new Error('此文献已归档，请先在文献库恢复。');
        if(counts.created+counts.linked+counts.alreadyPresent===0)throw new Error(items.find(item=>item.errorCode)?.errorCode??'入库未完成');
      }
      setStatus(`已入库：${paper.title}。全文处理进度见文献库。`);onImported();
    }catch(error){if(mounted.current){setStatus('');setError(String(error));}}finally{finish();}
  };
  return <ReadingViewBoundary selected={selected} identity={papers} containerRef={readingRoot} scrollSelectors={['[data-radar-papers]']}>
    <div ref={readingRoot} className="flex min-h-0 flex-1 flex-col" data-testid="radar-browser">
    <div className="reading-toolbar"><button type="button" disabled={busy} onClick={()=>void command('back')}>后退</button><button type="button" disabled={busy} onClick={()=>void command('reload')}>刷新网页</button>
      <button type="button" disabled={busy} onClick={()=>void command('inspect')}>读取当前页论文 / 入库</button>
      {papers!==null?<button type="button" disabled={busy} onClick={()=>{if(!pending.current){setPapers(null);setError(null);setStatus('');}}}>返回浏览</button>:null}
    </div>
    {error?<p role="alert" className="p-2 text-[var(--st-warn)]">{error}</p>:null}{status?<p role="status" className="p-2">{status}</p>:null}
    <div ref={area} data-radar-papers className="relative min-h-0 flex-1 overflow-auto" aria-label={source==='cool'?'Cool Papers 浏览区':'魔搭论文浏览区'}>
      {!selected?null:papers!==null?<div className="p-3">{papers.length===0?<p>当前页没有可识别的论文链接，请打开论文详情后重试。</p>:papers.map(paper=><article className="border-b-[0.5px] border-line-default py-3" key={paper.url}>
        <h3 className="font-medium">{paper.title}</h3><p className="break-all text-ink-muted">{paper.url}</p>{writable ? <button className="mt-2 rounded-control border-[0.5px] border-line-default px-3 py-1" type="button" disabled={busy||!writable} onClick={()=>void importPaper(paper)}>加入文献库</button> : null}
      </article>)}</div>:error?null:<p className="p-4 text-ink-muted">正在加载 {source==='cool'?'Cool Papers':'魔搭论文'}…</p>}
    </div>
  </div></ReadingViewBoundary>;
}
