import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors=[];
before(async()=>{
  directory=await mkdtemp(join(tmpdir(),'roc-library-layout-'));
  await buildViteRenderer({directory,plugins:[tailwindcss()],
    style:'html,body,#root{height:100%;margin:0}body{background:var(--bg);color:var(--ink)}',script:`
      import React,{useMemo,useState} from 'react';
      import {createRoot} from 'react-dom/client';
      import {LazyMotion,domMax} from 'motion/react';
      import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
      import {flushSync} from 'react-dom';
      import {LibraryList} from './src/renderer/literature/LibraryList';
      import {LiteratureScopeProvider} from './src/renderer/literature/literature-scope';
      import {ContextDrawer} from './src/renderer/shell/ContextDrawer';
      import {ViewActivity} from './src/renderer/shared/view-activity';
      import './src/renderer/styles/index.css';
      const record=(id,index,entryType='article',source='doi')=>({id,metadata:{title:('000'+index).slice(-3)+' AgentPoison: Red-teaming LLM Agents via Poisoning Memory or Knowledge Bases',
        authors:['Zhaorun Chen','Zhen Xiang','Chaowei Xiao','Dawn Song','Bo Li'],publishedYear:2024,citationCount:null,source},sources:[],
        bibliography:{citationKey:'chen2024'+index,get entryType(){window.categoryReads++;return entryType;},fields:{}},projectIds:['project-layout'],archived:false,
        updatedAt:new Date(Date.UTC(2026,0,200-index)).toISOString()});
      function Harness({count,initialSelection,context=false}){
        const [all,setAll]=useState(()=>Array.from({length:count},(_,index)=>record(count===1?'paper-layout':'paper-'+index,index)));
        const [category,setCategory]=useState(null),[selectedId,setSelected]=useState(initialSelection),[query,setQuery]=useState(''),[includeArchived,setIncludeArchived]=useState(false),[status,setStatus]=useState('ready');
        const [projectId,setProjectId]=useState('project-layout'),[shown,setShown]=useState(true);
        const [documentStatuses,setStatuses]=useState(new Map());
        window.setReadyIds=ids=>setStatuses(new Map(ids.map(id=>[id,{libraryItemId:id,
          documents:[{status:'ready',currentParseId:'parse',indexStatus:'ready'}]}])));
        const [writable,setWritable]=useState(true);window.setLibraryWritable=value=>flushSync(()=>setWritable(value));
        const items=useMemo(()=>all.filter(item=>item.metadata.title.includes(query)),[all,query]);
        const client=useMemo(()=>({api:{window:{showContextMenu:async menu=>{
          window.lastNativeMenu=menu;
          return new Promise(resolve=>{window.chooseNativeItem=id=>resolve({ok:true,data:id});});
        }},research:{exportBibliography:async()=>({ok:true,data:{content:'bibtex'}})}}}),[]);
        window.setCategory=setCategory;window.selectExternally=setSelected;
        window.setLibraryStatus=setStatus;
        window.showNavigation=setShown;window.setLibraryQuery=setQuery;window.setLibraryProject=setProjectId;
        window.appendLibraryItem=()=>setAll(current=>[...current,record('paper-added',current.length,'book','zotero')]);
        window.replaceLibraryResults=removedId=>flushSync(()=>{setAll(current=>current.filter(item=>item.id!==removedId));setQuery('Agent');});
        window.reverseLibraryTitles=()=>setAll(current=>current.map((item,index)=>({...item,
          metadata:{...item.metadata,title:String(current.length-index)+' Agent paper'}})));
        const store={items,status,documentStatuses,error:status==='error'?'Library unavailable':null,query,selectedId,projectId,includeArchived,writable,
          total:items.length,hasMore:false,loadingMore:false,loadMoreError:null,loadMore:()=>{},linkItem:async()=>true,requestImport:()=>{window.importRequested=true;},
          documentsStatus:'ready',documents:[{libraryItemId:selectedId,currentParseId:'parse',status:'ready'}],
          action:{error:null},assistant:{pending:false,error:null},setQuery,reload:()=>{window.reloads++;setStatus('ready');},setIncludeArchived,select:id=>{window.opened.push(id);setSelected(id);},
          askAssistantAboutItem:async item=>{window.asked.push(item.id);return true;},client};
        return <LiteratureScopeProvider value={store}>
          <div className="flex h-full" style={{width:650}}>
            <aside data-testid="navigation" className="flex shrink-0" style={{width:240}} hidden={!shown} inert={!shown}>
              <ViewActivity active={shown}>{context
                ? <ContextDrawer view="library" onOpenLiterature={id=>{if(id!==null)store.select(id);}} onOpenHelp={()=>{}}/>
                : <LibraryList entryType={category} compact onOpenItem={(id,direction)=>{window.inspections.push({id,direction});store.select(id);}}
                    onRequestImport={()=>{window.importRequested=true;}}/>}</ViewActivity>
            </aside>
            <main className="flex-1 min-w-0"><button data-testid="adjacent-control" style={{marginTop:220,marginLeft:80}}
              onClick={()=>window.readerClicked=true}>取消</button></main>
          </div>
        </LiteratureScopeProvider>;
      }
      const root=createRoot(document.getElementById('root'));let key=0;
      window.mount=(count=1,initialSelection='paper-layout',context=false)=>{window.lastNativeMenu=null;window.opened=[];window.inspections=[];window.asked=[];window.reloads=0;window.importRequested=false;window.categoryReads=0;
        flushSync(()=>root.render(<MotionPreferenceProvider><LazyMotion features={domMax} strict><Harness key={++key} count={count} initialSelection={initialSelection} context={context}/></LazyMotion></MotionPreferenceProvider>));};
    `});
  await writeFile(join(directory,'main.cjs'),`const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:850,height:700}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app=await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page=await app.firstWindow();page.setDefaultTimeout(6000);page.on('pageerror',error=>errors.push(error.message));
  await page.waitForFunction(()=>typeof window.mount==='function');
});
after(async()=>{try{await app?.close();}finally{if(directory)await rm(directory,{recursive:true,force:true});}assert.deepEqual(errors,[]);});

async function openFilters() {
  const popover=page.getByTestId('literature-filter-popover');
  await page.getByTestId('literature-filter-toggle').click();
  await expect(popover).toBeVisible();
  return popover;
}

async function closeFilters() {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('literature-filter-popover')).toBeHidden();
  await expect(page.getByTestId('literature-filter-toggle')).toBeFocused();
}

async function settledLibraryScroll() {
  return page.locator('.library-virtual-list').evaluate(element=>new Promise((resolve,reject)=>{
    const signature=()=>[element.scrollTop,element.scrollHeight,
      element.querySelector('[data-index]')?.getAttribute('data-index'),
      element.querySelector('[data-index]:last-child')?.getAttribute('data-index')].join(':');
    let previous=signature(),since=performance.now(),frame=0;
    const timeout=window.setTimeout(()=>{
      cancelAnimationFrame(frame);
      reject(new Error('Literature virtualized scroll did not stabilize within 2 seconds'));
    },2000);
    const settled=()=>{
      const current=signature(),now=performance.now();
      if(current!==previous){previous=current;since=now;}
      if(now-since>=200){window.clearTimeout(timeout);resolve(element.scrollTop);}
      else frame=requestAnimationFrame(settled);
    };
    frame=requestAnimationFrame(settled);
  }));
}

async function prepareNativeWheel() {
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await page.locator('.library-virtual-list').evaluate(element=>{
    window.nativeWheelTops=[];
    let awaitingScroll=false;
    element.addEventListener('wheel',()=>{awaitingScroll=true;},{passive:true});
    element.addEventListener('scroll',()=>{
      if(awaitingScroll){window.nativeWheelTops.push(element.scrollTop);awaitingScroll=false;}
    },{passive:true});
  });
  await page.locator('.library-virtual-list').hover();
}

async function nativeWheel(delta) {
  const before=await page.evaluate(()=>window.nativeWheelTops.length);
  await page.mouse.wheel(0,delta);
  await page.waitForFunction(count=>window.nativeWheelTops.length>count,before,{polling:'raf'});
  return page.evaluate(()=>window.nativeWheelTops.at(-1));
}

test('empty and failed literature lists keep one import and one reload action',async()=>{
  await page.evaluate(()=>mount(0,null));
  await expect(page.getByTestId('literature-empty')).toBeVisible();
  const importer=page.getByRole('button',{name:'导入文献',exact:true});
  await expect(importer).toHaveCount(1);
  await importer.focus();await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>window.importRequested),true);
  await page.evaluate(()=>window.setLibraryStatus('error'));
  await expect(page.getByRole('alert')).toContainText('Library unavailable');
  const reload=page.getByRole('button',{name:/重试|重新读取文献库/});
  await expect(reload).toHaveCount(1);
  await reload.click();
  assert.equal(await page.evaluate(()=>window.reloads),1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the project sidebar opens its paper from the reading menu',async()=>{
  await page.evaluate(()=>mount(2,null,true));
  const row=page.getByTestId('literature-row-paper-1');
  await row.click({button:'right'});
  await page.waitForFunction(()=>window.lastNativeMenu);
  const menu=await page.evaluate(()=>window.lastNativeMenu);
  assert.equal(menu.items.find(item=>item.id==='read')?.enabled,true);
  const bounds=await row.boundingBox();
  assert.ok(menu.x>=bounds.x&&menu.x<=bounds.x+bounds.width);
  assert.ok(menu.y>=bounds.y&&menu.y<=bounds.y+bounds.height);
  await expect(page.getByTestId('literature-row-menu')).toHaveCount(0);
  await page.evaluate(()=>window.chooseNativeItem('read'));
  assert.deepEqual(await page.evaluate(()=>window.opened),['paper-1']);
});

test('native menu selections expire when the project or source row changes',async()=>{
  for(const change of ['project','row']) {
    await page.evaluate(()=>mount(2,null));
    const row=page.getByTestId('literature-row-paper-1');
    await row.focus();
    await page.keyboard.press('Shift+F10');
    await page.waitForFunction(()=>window.lastNativeMenu);
    const menu=await page.evaluate(()=>window.lastNativeMenu);
    const bounds=await row.boundingBox();
    assert.equal(menu.x,bounds.x);
    assert.equal(menu.y,bounds.y+bounds.height);
    if(change==='project') {
      await page.evaluate(()=>window.setLibraryProject('another-project'));
    } else {
      await page.evaluate(()=>window.replaceLibraryResults('paper-1'));
      await expect(row).toHaveCount(0);
    }
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    await page.evaluate(()=>window.chooseNativeItem('read'));
    assert.deepEqual(await page.evaluate(()=>window.opened),[]);
  }
});

test('readonly literature hides importing and removal while keeping filters, reading and copying',async()=>{
  await page.evaluate(()=>mount());
  await page.evaluate(()=>window.setLibraryWritable(false));
  await expect(page.getByTestId('literature-import-open')).toHaveCount(0);
  const row=page.getByTestId('literature-row-paper-layout');
  await row.click({button:'right'});
  await page.waitForFunction(()=>window.lastNativeMenu);
  const native=await page.evaluate(()=>window.lastNativeMenu);
  assert.deepEqual(native.items.map(item=>item.id),['read','copy','ask']);
  assert.equal(native.items.find(item=>item.id==='ask')?.enabled,false);
  await page.evaluate(()=>window.chooseNativeItem(null));
  await page.getByTestId('literature-more-paper-layout').click();
  const menu=page.getByTestId('literature-row-menu');
  await expect(menu).toBeVisible();
  for(const name of ['从当前项目移除','永久删除文献'])
    await expect(menu.getByRole('menuitem',{name,exact:true})).toHaveCount(0);
  await expect(menu.getByRole('menuitem',{name:/复制引用键/})).toBeEnabled();
  await page.keyboard.press('Escape');
  await row.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.opened),['paper-layout']);
  await openFilters();
  await expect(page.getByTestId('literature-refresh')).toBeEnabled();
  await expect(page.getByTestId('literature-archived-toggle')).toBeEnabled();
  await closeFilters();
  assert.equal(await page.evaluate(()=>window.importRequested),false);
});

test('literature search shows one outer focus ring for mouse and keyboard focus',async()=>{
  await page.evaluate(()=>mount());
  const search=page.getByRole('searchbox',{name:'搜索文献'});
  const frame=search.locator('..');
  await search.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('outline-style','none');
  await expect(frame).toHaveCSS('outline-style','solid');

  const filter=page.getByTestId('literature-filter-toggle');
  await page.keyboard.press('Tab');
  await expect(filter).toBeFocused();
  await expect(filter).toHaveCSS('outline-style','solid');
  await expect(frame).toHaveCSS('outline-style','none');
  await page.keyboard.press('Shift+Tab');
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('outline-style','none');
  await expect(frame).toHaveCSS('outline-style','solid');
});


test('literature search hands focus to results, respects composition and recovers from no matches',async()=>{
  await page.evaluate(()=>mount(3,null));
  const search=page.getByTestId('literature-search');
  await search.fill('Agent');
  await search.dispatchEvent('compositionstart');
  await page.keyboard.press('ArrowDown');
  await expect(search).toBeFocused();
  await search.dispatchEvent('compositionend');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('literature-row-paper-0')).toBeFocused();
  assert.deepEqual(await page.evaluate(()=>window.opened),[]);
  await search.fill('absent');
  await page.getByRole('button',{name:'清除搜索'}).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await search.fill('Agent');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
});

test('selected status stays visible at zero and can be cleared without losing the search',async()=>{
  await page.evaluate(()=>{mount(3,null);window.setReadyIds(['paper-1']);});
  const search=page.getByTestId('literature-search');
  await search.fill('Agent');
  await openFilters();
  const ready=page.getByTestId('literature-status-filter-ready');
  await ready.click();
  await closeFilters();
  await expect(page.getByTestId('literature-clear-status')).toContainText('就绪 1 篇');
  await page.evaluate(()=>window.setReadyIds([]));
  await expect(page.getByTestId('literature-empty')).toContainText('就绪');
  await openFilters();
  await expect(ready).toBeChecked();
  await expect(ready).toHaveAttribute('title','就绪 0 篇');
  await closeFilters();
  await page.getByTestId('literature-clear-status').click();
  await expect(search).toHaveValue('Agent');
  await expect(page.locator('.library-row')).toHaveCount(3);
  await expect(page.getByTestId('literature-filter-toggle')).toBeFocused();
});

test('papers leaving a status filter do not silently rejoin a batch when they return',async()=>{
  await page.evaluate(()=>{mount(3,null);window.setReadyIds(['paper-0','paper-1']);});
  await openFilters();
  await page.getByTestId('literature-status-filter-ready').click();
  await closeFilters();
  const bulk=page.getByTestId('literature-bulk-actions');
  await page.getByTestId('literature-row-paper-0').press('Meta+a');
  await expect(bulk).toContainText('已选 2 篇');
  await page.evaluate(()=>window.setReadyIds(['paper-0']));
  await expect(bulk).toContainText('已选 1 篇');
  await page.evaluate(()=>window.setReadyIds(['paper-0','paper-1','paper-2']));
  await expect(page.getByTestId('literature-clear-status')).toContainText('就绪 3 篇');
  await expect(page.getByTestId('literature-row-paper-1').locator('..').getByRole('checkbox')).not.toBeChecked();
  await expect(bulk).toContainText('已选 1 篇');
});

test('bulk controls leave the last paper reachable in narrow and wide lists',async()=>{
  const audit=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const [width,count,theme] of [[240,200,'light'],[170,20,'dark'],[720,200,'dark']]){
    await page.evaluate(({width,count,theme})=>{
      mount(count,null);
      document.documentElement.dataset.theme=theme;
      document.querySelector('[data-testid="navigation"]').style.width=width+'px';
    },{width,count,theme});
    const list=page.getByTestId('literature-list');
    const first=page.getByTestId('literature-row-paper-0');
    await first.focus();
    await page.keyboard.press('Meta+a');
    const bulk=page.getByTestId('literature-bulk-actions');
    await expect(bulk).toContainText('已选 '+count+' 篇');
    await page.keyboard.press('End');
    const last=page.getByTestId('literature-row-paper-'+(count-1));
    await expect(last).toBeFocused();
    await page.getByTestId('literature-selection-done').hover();
    if(process.env.ROC_WORKSPACE_CAPTURE) {
      await mkdir(process.env.ROC_WORKSPACE_CAPTURE,{recursive:true});
      await list.screenshot({path:join(process.env.ROC_WORKSPACE_CAPTURE,`selection-${width}.png`)});
    }
    const result=await page.evaluate(source=>(0,eval)(source)({root:'#root',viewport:true}),audit);
    assert.equal(result.cut,0,JSON.stringify(result.issues));
    assert.equal(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
    const row=await last.boundingBox(),bar=await bulk.boundingBox();
    assert.ok(row.y+row.height<=bar.y+1,JSON.stringify({width,row,bar}));
    await last.locator('..').getByRole('checkbox').uncheck();
    await expect(bulk).toContainText('已选 '+(count-1)+' 篇');
    await page.getByTestId('literature-selection-done').click();
    await expect(bulk).toHaveCount(0);
    await expect(page.getByTestId('literature-filter-toggle')).toBeFocused();
  }
});

test('literature row hover uses one continuous highlight for selected and unselected papers',async()=>{
  await page.evaluate(()=>mount(2,'paper-0'));
  const selected=page.getByTestId('literature-row-paper-0');
  const unselected=page.getByTestId('literature-row-paper-1');
  for(const theme of ['light','dark']) {
    await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
    await page.getByTestId('adjacent-control').hover();
    const selectedBackground=await selected.locator('..').evaluate(async element=>{
      await Promise.all(element.getAnimations().map(animation=>animation.finished));
      return getComputedStyle(element).backgroundColor;
    });
    await selected.hover();
    await expect(selected.locator('..')).toHaveCSS('background-color',selectedBackground);
    await expect(selected).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
    await unselected.hover();
    await expect(unselected.locator('..')).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
    await expect(unselected).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  }
});

test('literature more-action hover has no raised rectangular backdrop',async()=>{
  await page.evaluate(()=>mount(2,'paper-0'));
  for(const theme of ['light','dark']) {
    await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
    for(const id of ['paper-0','paper-1']) {
      const more=page.getByTestId(`literature-more-${id}`);
      await page.getByTestId(`literature-row-${id}`).hover();
      await more.hover();
      await expect(more).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      const style=await more.evaluate(button=>{
        const actions=getComputedStyle(button.parentElement);
        return {background:actions.backgroundColor,gradient:actions.backgroundImage,shadow:actions.boxShadow};
      });
      assert.equal(style.background,'rgba(0, 0, 0, 0)',JSON.stringify({theme,id,style}));
      assert.equal(style.gradient,'none',JSON.stringify({theme,id,style}));
      assert.equal(style.shadow,'none',JSON.stringify({theme,id,style}));
      await more.click();
      await expect(page.getByTestId('literature-row-menu')).toBeVisible();
      await page.keyboard.press('Escape');
    }
  }
});

test('narrow literature navigation contains its filters and leaves reader controls clickable',async()=>{
  await page.evaluate(()=>mount());
  await page.getByTestId('literature-row-paper-layout').waitFor();
  const audit=await readFile('scripts/ui-audit/clip-audit.js','utf8');
  for(const theme of ['light','dark']) for(const width of [170,240,420]) {
    await page.evaluate(({theme,width})=>{document.documentElement.dataset.theme=theme;
      document.querySelector('[data-testid="navigation"]').style.width=width+'px';},{theme,width});
    await page.getByTestId('literature-filter-toggle').click();
    await expect(page.getByTestId('literature-archived-toggle')).toBeVisible();
    await page.getByTestId('literature-archived-toggle').check();
    await expect(page.getByTestId('literature-list')).toContainText('含已归档');
    await page.getByTestId('literature-filter-toggle').click();
    const bounds=await page.getByTestId('literature-list').evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth}));
    assert.ok(bounds.scroll<=bounds.width+1,JSON.stringify({theme,width,bounds}));
    await page.getByTestId('literature-import-open').hover();
    const result=await page.evaluate(source=>(0,eval)(source)({root:'#root',viewport:true}),audit);
    assert.equal(result.cut,0,JSON.stringify(result.issues));
    if(process.env.ROC_WORKSPACE_CAPTURE) {
      await mkdir(process.env.ROC_WORKSPACE_CAPTURE,{recursive:true});
      await page.getByTestId('literature-list').screenshot({path:join(process.env.ROC_WORKSPACE_CAPTURE,`library-${theme}-${width}.png`)});
    }
    await page.getByTestId('adjacent-control').click();
    assert.equal(await page.evaluate(()=>window.readerClicked),true);
  }
  await page.evaluate(()=>window.setCategory('book'));
  await expect(page.getByTestId('literature-empty')).toContainText('当前分类没有文献');
  await page.getByTestId('literature-import-open').click();
  assert.equal(await page.evaluate(()=>window.importRequested),true);
  await page.evaluate(()=>window.setCategory('article'));
  await expect(page.getByTestId('literature-row-paper-layout')).toBeVisible();
});

test('native literature wheel interrupts unfinished external positioning without returning to the selection',async(t)=>{
  t.after(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide()));
  await page.evaluate(()=>mount(200,'paper-1'));
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  await prepareNativeWheel();
  await page.evaluate(()=>window.selectExternally('paper-120'));
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  const nativeTop=await nativeWheel(-20000);
  assert.equal(nativeTop,0);
  assert.equal(await settledLibraryScroll(),nativeTop);
  await expect(page.getByTestId('literature-row-paper-120')).toHaveCount(0);
  await expect(page.getByTestId('literature-row-paper-0')).toBeVisible();
});

test('successive native literature wheel packets preserve the last viewport through measurement retries',async(t)=>{
  t.after(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide()));
  await page.evaluate(()=>mount(200,'paper-1'));
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  await prepareNativeWheel();
  await page.evaluate(()=>window.selectExternally('paper-120'));
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  let nativeTop;
  for(const delta of [-180,-220,160,-5000])nativeTop=await nativeWheel(delta);
  assert.ok(nativeTop>0 && nativeTop<6000,`Expected a manually scrolled middle range, received ${nativeTop}`);
  assert.ok(Math.abs(await settledLibraryScroll()-nativeTop)<1,'Positioning retries must keep the final native wheel position');
  await expect(page.getByTestId('literature-row-paper-120')).toHaveCount(0);
  assert.ok(await page.locator('[data-testid^="literature-row-"]').count()<40);
});

test('native literature scrollbar dragging keeps the user viewport through unfinished positioning',async(t)=>{
  t.after(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide()));
  await page.evaluate(()=>mount(200,'paper-1'));
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].show());
  await page.evaluate(()=>window.selectExternally('paper-120'));
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  const thumb=await page.locator('.library-virtual-list').evaluate(element=>{
    window.dragPointerDowns=0;window.dragTops=[];
    element.addEventListener('pointerdown',()=>{window.dragPointerDowns++;window.dragStartTop=element.scrollTop;});
    element.addEventListener('scroll',()=>window.dragTops.push(element.scrollTop));
    const bounds=element.getBoundingClientRect();
    const height=Math.max(18,element.clientHeight*element.clientHeight/element.scrollHeight);
    return {x:bounds.right-3,y:bounds.top+(element.clientHeight-height)*element.scrollTop/(element.scrollHeight-element.clientHeight)+height/2,top:element.scrollTop};
  });
  await page.mouse.move(thumb.x,thumb.y);
  await page.mouse.down();
  try {
    await page.mouse.move(thumb.x,thumb.y-160,{steps:4});
  } finally {
    await page.mouse.up();
  }
  await page.waitForFunction(()=>window.dragTops.length>=2,undefined,{polling:'raf'});
  // Mouse dispatch completes before Chromium delivers the last native scroll.
  // Let that input reach two rendering opportunities before taking its position.
  const drag=await page.locator('.library-virtual-list').evaluate(element=>new Promise((resolve,reject)=>{
    const timeout=window.setTimeout(()=>reject(new Error('Native scrollbar input was not delivered within 2 seconds')),2000);
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      window.clearTimeout(timeout);
      resolve({pointerDowns:window.dragPointerDowns,startTop:window.dragStartTop,tops:window.dragTops,top:element.scrollTop});
    }));
  }));
  assert.equal(drag.pointerDowns,1,'A continuous native scrollbar drag has a single pointerdown');
  assert.ok(drag.tops.length>=2,'The native thumb must produce multiple scroll events');
  assert.ok(drag.top>0 && drag.top<drag.startTop-1000 && drag.top<drag.tops[0]-1000,'Later native thumb movements must advance beyond its first position');
  const settledTop=await settledLibraryScroll();
  assert.ok(Math.abs(settledTop-drag.top)<1,`Positioning retries must not undo later movements of the same thumb drag: ${JSON.stringify({drag,settledTop})}`);
});

test('replacing literature results cancels obsolete positioning even when selection disappears from a large list',async(t)=>{
  t.after(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide()));
  await page.evaluate(()=>mount(200,'paper-1'));
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  await prepareNativeWheel();
  await page.evaluate(()=>window.selectExternally('paper-120'));
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  await page.evaluate(()=>window.replaceLibraryResults('paper-120'));
  await expect.poll(() => page.getByTestId('literature-count').ariaSnapshot()).toBe('- text: 已加载 199 / 199 条');
  const nativeTop=await nativeWheel(-20000);
  assert.equal(nativeTop,0);
  assert.equal(await settledLibraryScroll(),nativeTop);
  await expect(page.getByTestId('literature-row-paper-120')).toHaveCount(0);
  await expect(page.getByTestId('literature-row-paper-0')).toHaveAttribute('tabindex','0');
});

test('interrupting a keyboard literature jump discards its pending focus and retains list navigation',async(t)=>{
  t.after(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].hide()));
  await page.evaluate(()=>mount(200,'paper-1'));
  await expect(page.getByTestId('literature-row-paper-1')).toBeVisible();
  await prepareNativeWheel();
  await page.getByTestId('literature-row-paper-1').focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('literature-row-paper-199')).toBeVisible();
  const nativeTop=await nativeWheel(-20000);
  assert.equal(await settledLibraryScroll(),nativeTop);
  await expect(page.getByTestId('literature-row-paper-199')).toHaveCount(0);
  await expect(page.getByTestId('literature-list-body')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('literature-row-paper-0')).toBeFocused();
});

test('large result sets window their rows and preserve selected items and keyboard navigation',async(t)=>{
  await page.evaluate(()=>mount(200,'paper-150'));
  await expect(page.getByTestId('literature-row-paper-150')).toBeVisible();
  const mounted=await page.locator('[data-testid^="literature-row-"]').count();
  assert.ok(mounted>0 && mounted<40,`Expected bounded DOM for 200 results, received ${mounted}`);
  t.diagnostic(`${mounted} mounted rows for 200 literature results`);
  await expect.poll(() => page.getByTestId('literature-count').ariaSnapshot()).toBe('- text: 已加载 200 / 200 条');
  await expect(page.getByTestId('literature-fulltext-paper-150')).toHaveText('已解析');
  await expect(page.getByTestId('literature-fulltext-paper-150')).toHaveAttribute('data-tone','neutral');
  await page.getByTestId('literature-row-paper-150').focus();
  await settledLibraryScroll();
  await page.locator('.library-virtual-list').evaluate(element=>element.scrollTo({top:0}));
  await expect(page.getByTestId('literature-row-paper-150')).toHaveCount(0);
  await expect(page.getByTestId('literature-list-body')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByTestId('literature-row-paper-199')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('literature-row-paper-0')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('literature-row-paper-1')).toBeFocused();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>window.opened.at(-1)),'paper-1');
  await expect(page.getByTestId('literature-row-paper-1')).toHaveAttribute('aria-current','true');
  await page.evaluate(()=>window.selectExternally('paper-120'));
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  await expect(page.getByTestId('literature-row-paper-120')).toHaveAttribute('tabindex','0');
  await page.evaluate(()=>{
    window.copiedKeys=[];
    Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async value=>{window.copiedKeys.push(value);}});
  });
  await page.getByTestId('literature-row-paper-120').focus();
  await page.keyboard.press('c');
  assert.deepEqual(await page.evaluate(()=>window.copiedKeys),['chen2024120']);
  await page.keyboard.press('a');
  assert.deepEqual(await page.evaluate(()=>window.asked),['paper-120']);
  await expect(page.getByTestId('literature-citekey-copy-paper-120')).toBeHidden();
  await expect(page.getByTestId('literature-ask-paper-120')).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('literature-more-paper-120')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('literature-row-menu')).toBeVisible();
  await expect(page.getByTestId('literature-row-menu-copy')).toBeEnabled();
  await expect(page.getByTestId('literature-row-menu-ask')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('literature-row-menu')).toBeHidden();
  await expect(page.getByTestId('literature-more-paper-120')).toBeFocused();
  await settledLibraryScroll();
  await page.locator('.library-virtual-list').evaluate(element=>element.scrollTo({top:0}));
  await expect(page.getByTestId('literature-row-paper-120')).toHaveCount(0);
  await expect(page.getByTestId('literature-list-body')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('literature-row-paper-121')).toBeFocused();
  await openFilters();
  await page.getByTestId('literature-sort').getByRole('radio', {name:'文献题名',exact:true}).click();
  await expect(page.getByTestId('literature-row-paper-120')).toBeVisible();
  await expect(page.getByTestId('literature-row-paper-120')).toHaveAttribute('aria-current','true');
  await page.getByTestId('literature-multiselect').click();
  await expect(page.getByTestId('literature-filter-popover')).toBeHidden();
  await openFilters();
  await page.getByRole('checkbox',{name:'选择已加载结果'}).check();
  await expect(page.getByTestId('literature-bulk-actions')).toContainText('已选 200 篇');
  await closeFilters();
  await page.getByTestId('literature-search').fill('120 Agent');
  await expect.poll(() => page.getByTestId('literature-count').ariaSnapshot()).toBe('- text: 已加载 1 / 1 条');
  await expect(page.getByTestId('literature-row-paper-120')).toHaveAttribute('aria-current','true');
  await expect(page.getByTestId('literature-bulk-actions')).toHaveCount(0);
  await expect(page.getByTestId('literature-row-paper-120')).toHaveAttribute('tabindex','0');
});

test('context literature counts follow item changes without rescanning on status changes',async()=>{
  await page.evaluate(()=>mount(200,'paper-150',true));
  await expect(page.getByTestId('literature-row-paper-150')).toBeVisible();
  const categories=page.getByTestId('context-drawer').locator('details');
  await categories.locator('summary').click();
  await expect(categories.getByRole('button',{name:'期刊论文 200 条'})).toBeVisible();
  await expect(page.getByTestId('context-zotero')).toContainText('0 条已收录');
  await page.evaluate(()=>{window.categoryReads=0;window.setLibraryStatus('error');});
  await expect(page.getByRole('alert')).toContainText('Library unavailable');
  await page.evaluate(()=>window.setLibraryStatus('ready'));
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.equal(await page.evaluate(()=>window.categoryReads),0,'Status updates must not rescan every bibliography category');
  await page.evaluate(()=>window.appendLibraryItem());
  await expect(categories.getByRole('button',{name:'图书 1 条'})).toBeVisible();
  await expect(page.getByTestId('context-zotero')).toContainText('1 条已收录');
  await expect.poll(() => page.getByTestId('literature-count').ariaSnapshot()).toBe('- text: 已加载 201 / 201 条');
  await categories.getByRole('button',{name:'图书 1 条'}).click();
  await expect(page.getByTestId('literature-row-paper-added')).toBeVisible();
  await expect(page.locator('[data-testid^="literature-row-"]')).toHaveCount(1);
});

test('hidden context navigation retains reading state while query and project changes invalidate selection',async()=>{
  await page.evaluate(()=>mount(200,'paper-150',true));
  await expect(page.getByTestId('literature-row-paper-150')).toBeVisible();
  const categories=page.getByTestId('context-drawer').locator('details');
  await categories.locator('summary').click();
  await categories.getByRole('button',{name:'期刊论文 200 条'}).click();
  await page.getByTestId('literature-search').fill('Agent');
  await openFilters();
  await page.getByTestId('literature-sort').getByRole('radio', {name:'文献题名',exact:true}).click();
  await page.getByTestId('literature-archived-toggle').check();
  await page.getByTestId('literature-multiselect').click();
  await page.getByTestId('literature-row-paper-150').locator('..').getByRole('checkbox').check();
  await expect(page.getByTestId('literature-bulk-actions')).toContainText('已选 1 篇');
  await page.locator('.library-virtual-list').evaluate(element=>element.scrollTo({top:1000}));
  await expect.poll(()=>page.locator('.library-virtual-list').evaluate(element=>element.scrollTop)).toBeGreaterThan(900);
  await page.getByTestId('adjacent-control').focus();
  const before=await settledLibraryScroll();
  await page.evaluate(()=>window.showNavigation(false));
  await expect(page.getByTestId('navigation')).toBeHidden();
  await page.evaluate(()=>window.setLibraryStatus('loading'));
  await page.evaluate(()=>window.showNavigation(true));
  await expect(page.getByTestId('navigation')).toBeVisible();
  await expect(page.getByTestId('adjacent-control')).toBeFocused();
  await expect(page.getByTestId('literature-search')).toHaveValue('Agent');
  await expect(page.getByTestId('literature-filter-toggle')).toHaveAttribute('aria-pressed','true');
  await expect(categories).toHaveAttribute('open','');
  await expect(categories.getByRole('button',{name:'期刊论文 200 条'})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTestId('literature-bulk-actions')).toContainText('已选 1 篇');
  await expect.poll(async()=>Math.abs(await page.locator('.library-virtual-list').evaluate(element=>element.scrollTop)-before)).toBeLessThan(2);
  await openFilters();
  await expect(page.getByTestId('literature-sort').getByRole('radio', {name:'文献题名',exact:true})).toBeChecked();
  await expect(page.getByTestId('literature-multiselect')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTestId('literature-refresh')).toBeDisabled();
  await page.evaluate(()=>window.setLibraryStatus('ready'));
  await expect(page.getByTestId('literature-refresh')).toBeEnabled();
  await closeFilters();
  await page.getByTestId('adjacent-control').focus();
  await expect.poll(async()=>Math.abs(await page.locator('.library-virtual-list').evaluate(element=>element.scrollTop)-before)).toBeLessThan(2);

  await page.evaluate(()=>window.showNavigation(false));
  await page.evaluate(()=>window.setLibraryQuery('no-result'));
  await expect(page.getByTestId('literature-search')).toHaveValue('no-result');
  await expect(page.getByTestId('literature-bulk-actions')).toHaveCount(0);
  await page.evaluate(()=>window.setLibraryQuery('Agent'));
  await expect(page.getByTestId('literature-search')).toHaveValue('Agent');
  await page.evaluate(()=>window.showNavigation(true));
  await expect(page.getByTestId('adjacent-control')).toBeFocused();
  await openFilters();
  await expect(page.getByTestId('literature-multiselect')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByTestId('literature-sort').getByRole('radio', {name:'文献题名',exact:true})).toBeChecked();
  await closeFilters();
  await expect(page.getByTestId('literature-bulk-actions')).toHaveCount(0);
  await page.locator('.library-virtual-list').evaluate(element=>element.scrollTo({top:150*64}));
  await expect(page.getByTestId('literature-row-paper-150')).toBeVisible();
  await page.getByTestId('literature-row-paper-150').locator('..').getByRole('checkbox').check();
  await expect(page.getByTestId('literature-bulk-actions')).toContainText('已选 1 篇');
  await page.getByTestId('adjacent-control').focus();
  await page.evaluate(()=>window.showNavigation(false));
  await page.evaluate(()=>window.setLibraryProject('project-next'));
  await expect(page.getByTestId('literature-bulk-actions')).toHaveCount(0);
  await page.evaluate(()=>window.showNavigation(true));
  await expect(page.getByTestId('adjacent-control')).toBeFocused();
  await expect(page.getByTestId('literature-bulk-actions')).toHaveCount(0);
});

test('Inspector navigation direction follows the visible sorted order', async () => {
  await page.evaluate(() => {window.mount(3, null); window.reverseLibraryTitles();});
  await openFilters();
  await page.getByTestId('literature-sort').getByRole('radio', {name:'文献题名',exact:true}).click();
  await closeFilters();
  await page.getByTestId('literature-row-paper-2').click();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('literature-row-paper-1')).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('literature-row-paper-2')).toBeFocused();
  await page.keyboard.press('Space');
  assert.deepEqual(await page.evaluate(() => window.inspections), [
    {id:'paper-2',direction:0}, {id:'paper-1',direction:1}, {id:'paper-2',direction:-1}
  ]);
});
