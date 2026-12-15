import {after, before, test} from 'node:test';
import {choiceByLabel} from './fixtures/choose-option.mjs';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-literature-action-guards-'));
  await buildViteRenderer({directory, script: `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
    import {requestNavigation} from './src/renderer/app/navigation-guard';
    import ReadingDiscoveryPanel from './src/renderer/literature/ReadingDiscoveryPanel';
    import AcademicRadarPanel from './src/renderer/literature/AcademicRadarPanel';
    import {LibraryList} from './src/renderer/literature/LibraryList';
    import {LiteratureScopeProvider} from './src/renderer/literature/literature-scope';
    import {ViewActivity} from './src/renderer/shared/view-activity';
    import {literatureAddSchema} from './src/shared/schemas/literature-import';
    import {researchLibraryDeleteRequestSchema} from './src/shared/schemas/research-library';
    import {readingDiscoveryRequestSchema, readingDiscoveryResultSchema, radarArticleSchema,
      radarFeedSchema, radarFeedSaveSchema, radarImportSchema, radarRefreshSchema,radarBrowserRequestSchema,
      radarCapturePageSchema,radarRecommendSchema}
      from './src/shared/schemas/research-reading';
    const root = createRoot(document.getElementById('root'));
    const ok = data => ({ok:true, data});
    const feed = id => radarFeedSchema.parse({id,projectId:'project-a',title:id,url:'https://example.invalid/'+id,
      pinned:false,archived:false,revision:1,refreshedAt:null,error:null});
    const article = (id, importedItemId = null) => radarArticleSchema.parse({id,feedId:'feed-a',
      title:id,url:'https://example.invalid/'+id,summary:('Evidence from a long scientific abstract, with methods and observed limitations. '.repeat(25))+id,authors:[],publishedAt:null,
      arxivId:null,doi:null,read:false,importedItemId,score:null});
    const rows = [article('paper-a'), article('paper-b'), article('paper-saved','saved-item')];
    window.discovery = readingDiscoveryResultSchema.parse({articles:rows,source:'Synthetic source',
      fetchedAt:'2026-11-12',cached:false,nextOffset:null,warnings:[]});
    const schemas = {discoverReadingRelations:readingDiscoveryRequestSchema, importRadarArticle:radarImportSchema,
      saveRadarFeed:radarFeedSaveSchema, refreshRadarFeed:radarRefreshSchema,radarBrowser:radarBrowserRequestSchema,
      captureRadarPage:radarCapturePageSchema,recommendRadar:radarRecommendSchema,addLiterature:literatureAddSchema,
      deleteLibraryItem:researchLibraryDeleteRequestSchema};
    function call(method,input,data) {
      schemas[method]?.parse(input);
      calls.push({method,input});
      if (held.has(method)) return new Promise(resolve => pending.push({method,input,resolve}));
      return Promise.resolve(ok(data));
    }
    const client = {api:{window:{showContextMenu:input=>call('showContextMenu',input,'delete')},research:{
      discoverReadingRelations:input => call('discoverReadingRelations',input,discovery),
      importRadarArticle:input => call('importRadarArticle',input,{itemId:'saved-'+input.articleId}),
      addLiterature:input => call('addLiterature',input,{counts:{created:1,linked:0,alreadyPresent:0,skippedArchived:0},items:[]}),
      deleteLibraryItem:input => call('deleteLibraryItem',input,{cleanupPending:false,preservedFiles:0}),
      listRadarFeeds:input => call('listRadarFeeds',input,[...radarFeeds.values()]),
      listRadarArticles:input => call('listRadarArticles',input,rows),
      saveRadarFeed:input => call('saveRadarFeed',input,{...feed(input.id),title:input.title,url:input.url,
        pinned:input.pinned,archived:input.archived,revision:input.expectedRevision+1}).then(result=>{
          if(result.ok)radarFeeds.set(result.data.id,result.data);return result;
        }),
      refreshRadarFeed:input => call('refreshRadarFeed',input,{}),
      markRadarArticle:input => call('markRadarArticle',input,{}),
      recommendRadar:input => call('recommendRadar',input,{date:'2026-11-20',cached:false,corpusSize:3,configId:'fixture',articles:[]}),
      radarBrowser:input => call('radarBrowser',input,input.source==='modelscope'
        ?{url:'https://modelscope.cn/papers',papers:[{title:'DOI paper',url:'https://doi.org/10.5555/fixture',doi:'10.5555/fixture',arxivId:null}]}
        :{url:'https://papers.cool/arxiv/cs.AI',papers:[{title:'Browser paper',url:'https://papers.cool/arxiv/2601.12345',doi:null,arxivId:'2601.12345'}]}),
      captureRadarPage:input => call('captureRadarPage',input,article('captured-paper'))
    }}};
    window.clear = () => flushSync(() => root.render(null));
    function Retained({children}) {
      const [active,setActive]=useState(true);window.setPanelActive=value=>flushSync(()=>setActive(value));
      return <><button data-testid="outside-radar" style={{position:'fixed',top:0,right:0}}>Other workspace</button>
        <ViewActivity active={active}><div hidden={!active} style={{height:700}}>{children}</div></ViewActivity></>;
    }
    window.navigateAway=()=>requestNavigation({page:'project',projectId:'project-b'},()=>window.navigations++);
    function LibraryFixture() {
      const [options,setOptions]=useState({projectId:'project-a',writable:true,renderWritable:true});
      const [items,setItems]=useState([{id:'paper-copy',revision:7,updatedAt:'2026-11-27',
        metadata:{title:'Citation paper',authors:[],publishedYear:2026,citationCount:null,source:'doi'},
        bibliography:{citationKey:'author2026paper',entryType:'article',fields:{}},projectIds:['project-a','project-b'],archived:false}]);
      window.updateLibraryOptions=patch=>flushSync(()=>setOptions(current=>({...current,...patch})));
      const library={...options,client,items,status:'ready',
        total:items.length,hasMore:false,loadingMore:false,loadMoreError:null,loadMore:()=>{},
        query:'',selectedId:null,includeArchived:false,action:{error:null},
        setQuery:()=>{},reload:()=>{},setIncludeArchived:()=>{},select:()=>{},
        forgetDeletedItems:ids=>{window.forgotten.push(...ids);setItems(current=>current.filter(item=>!ids.includes(item.id)));}};
      return <LiteratureScopeProvider value={library}><LibraryList writable={options.renderWritable} onRequestImport={()=>{}}/></LiteratureScopeProvider>;
    }
    function RadarFixture({onImported}) {
      const [writable,setWritable]=useState(true);
      window.setRadarWritable=value=>flushSync(()=>setWritable(value));
      return <AcademicRadarPanel client={client} projectId="project-a" writable={writable} active onImported={onImported}/>;
    }
    window.mountPanels = kind => {
      clear(); window.calls=[]; window.pending=[]; window.held=new Set(); window.imported=0;
      window.forgotten=[];
      window.navigations=0; window.radarFeeds=new Map(['feed-a','feed-b'].map(id=>[id,feed(id)]));
      const onImported = () => window.imported++;
      flushSync(() => root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict><Retained>
        {kind==='discovery'
          ? <ReadingDiscoveryPanel client={client} projectId="project-a" itemId="item-a" writable onImported={onImported}/>
          :kind==='library'?<LibraryFixture/>
          : <RadarFixture onImported={onImported}/>}
      </Retained></LazyMotion></MotionConfig>));
    };
    window.resolveNext = (method,response) => {
      const index=pending.findIndex(entry => entry.method===method);
      if(index<0) throw new Error('No pending '+method);
      pending.splice(index,1)[0].resolve(response);
    };
    window.resolveBrowser = (action,response) => {
      const request=calls.find(call=>call.method==='radarBrowser'&&call.input.action===action);
      const index=pending.findIndex(entry=>entry.method==='radarBrowser'&&entry.input===request?.input);
      if(index<0)throw new Error('No pending browser '+action);
      pending.splice(index,1)[0].resolve(response);
    };
  `, style: 'html,body{margin:0}body{padding:16px;background:var(--bg);color:var(--ink)}'});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory,'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:false,width:1100,height:850})
      .loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory,'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(4000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mountPanels === 'function');
});
after(async () => {
  await page?.evaluate(() => clear()).catch(() => {});
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive:true,force:true});}
  assert.deepEqual(errors, []);
});

const count = method => page.evaluate(method => calls.filter(call => call.method===method).length, method);
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function mount(kind) {
  await page.evaluate(kind => mountPanels(kind),kind);
  if (kind==='radar') {
    await expect(page.getByRole('button',{name:'paper-a',exact:true})).toBeVisible();
    await page.getByText('添加 RSS 订阅',{exact:true}).click();
  }
}
async function discovery() {
  await mount('discovery');
  await page.getByRole('button',{name:'发现论文',exact:true}).click();
  await expect(page.getByText('paper-a',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'全选',exact:true}).click();
}

test('discovery serializes repeated requests before React disables the controls', async () => {
  await mount('discovery');
  await page.evaluate(() => {
    held.add('discoverReadingRelations');
    const button=[...document.querySelectorAll('button')].find(button => button.textContent==='发现论文');
    button.click(); button.click();
  });
  assert.equal(await count('discoverReadingRelations'),1);
  await expect(choiceByLabel(page, '引文方向').getByRole('radio').first()).toBeDisabled();
  await page.evaluate(() => resolveNext('discoverReadingRelations',{ok:true,data:discovery}));
  await expect(page.getByRole('button',{name:'发现论文',exact:true})).toBeEnabled();
});

test('discovery batch keeps failed selections and reports only committed imports', async () => {
  await discovery();
  await page.evaluate(() => {
    held.add('importRadarArticle');
    const button=[...document.querySelectorAll('button')].find(button => button.textContent.startsWith('批量入库'));
    button.click(); button.click();
  });
  assert.equal(await count('importRadarArticle'),1);
  await page.evaluate(() => resolveNext('importRadarArticle',{ok:false,error:{message:'Synthetic import rejected'}}));
  await page.waitForFunction(() => calls.filter(call => call.method==='importRadarArticle').length===2);
  await page.evaluate(() => resolveNext('importRadarArticle',{ok:true,data:{itemId:'saved-paper-b'}}));
  await expect(page.getByRole('status').filter({hasText:'已加入文献库 1 篇'})).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('paper-a:');
  await expect(page.getByRole('alert')).toContainText('Synthetic import rejected');
  await expect(page.getByRole('button',{name:'批量入库 (1)',exact:true})).toBeEnabled();
  assert.equal(await page.evaluate(() => imported),1);
});

test('discovery unmount stops the remaining batch requests and late refresh callback', async () => {
  await discovery();
  await page.evaluate(() => held.add('importRadarArticle'));
  await page.getByRole('button',{name:'批量入库 (2)',exact:true}).click();
  assert.equal(await count('importRadarArticle'),1);
  await page.evaluate(() => {clear(); resolveNext('importRadarArticle',{ok:true,data:{itemId:'saved-paper-a'}});});
  await settle();
  assert.equal(await count('importRadarArticle'),1);
  assert.equal(await page.evaluate(() => imported),0);
});

test('hidden radar drops article markup but preserves feed drafts, selection, detail and scroll', async () => {
  await mount('radar');
  await page.getByLabel('选择 paper-a',{exact:true}).check();
  await page.getByRole('button',{name:'paper-a',exact:true}).click();
  await page.getByLabel('订阅名称',{exact:true}).fill('Retained subscription');
  const top=await page.locator('.radar-detail').evaluate(node=>{node.scrollTop=140;return node.scrollTop;});
  assert.ok(top>0);
  await page.getByLabel('订阅名称',{exact:true}).evaluate(node=>{window.retainedFeedInput=node;});
  await page.evaluate(()=>window.setPanelActive(false));
  await expect(page.getByTestId('radar-articles').locator('article')).toHaveCount(0);
  await expect(page.locator('.radar-detail .whitespace-pre-wrap')).toHaveCount(0);
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Retained subscription');
  await page.getByTestId('outside-radar').focus();
  await page.evaluate(()=>window.setPanelActive(true));
  await expect(page.getByLabel('选择 paper-a',{exact:true})).toBeChecked();
  await expect(page.locator('.radar-detail')).toContainText('observed limitations');
  await expect.poll(()=>page.locator('.radar-detail').evaluate(node=>node.scrollTop)).toBe(top);
  assert.equal(await page.getByLabel('订阅名称',{exact:true}).evaluate(node=>node===window.retainedFeedInput),true);
  await expect(page.getByTestId('outside-radar')).toBeFocused();
  await page.getByRole('button',{name:'关闭详情',exact:true}).click();
  await expect(page.getByRole('button',{name:'paper-a',exact:true})).toBeFocused();
  await page.evaluate(()=>navigateAway());
  await expect(page.getByTestId('literature-editor-discard')).toBeVisible();
  assert.equal(await page.evaluate(()=>navigations),0);
});

test('radar feed submission locks its fields and does not refresh a saved feed after unmount', async () => {
  await mount('radar');
  await page.getByLabel('订阅名称',{exact:true}).fill('Submitted feed');
  await page.getByLabel('RSS 地址',{exact:true}).fill('https://example.invalid/feed');
  await page.evaluate(() => {
    held.add('saveRadarFeed'); const form=document.querySelector('form');
    form.requestSubmit(); form.requestSubmit();
  });
  assert.equal(await count('saveRadarFeed'),1);
  await expect(page.getByLabel('订阅名称',{exact:true})).toBeDisabled();
  await expect(page.getByLabel('RSS 地址',{exact:true})).toBeDisabled();
  await page.evaluate(() => {
    const input=calls.find(call => call.method==='saveRadarFeed').input;
    clear(); resolveNext('saveRadarFeed',{ok:true,data:{...input,revision:1,refreshedAt:null,error:null}});
  });
  await settle();
  assert.equal(await count('refreshRadarFeed'),0);
});

test('radar bulk selection excludes imported rows and freezes the chosen import set', async () => {
  await mount('radar');
  await page.getByRole('button',{name:'全选',exact:true}).click();
  await expect(page.getByRole('button',{name:'入库所选 (2)',exact:true})).toBeVisible();
  await expect(page.getByLabel('选择 paper-saved',{exact:true})).toBeDisabled();
  await page.evaluate(() => {
    held.add('importRadarArticle');
    const button=[...document.querySelectorAll('button')].find(button => button.textContent.startsWith('入库所选'));
    button.click(); button.click();
  });
  assert.equal(await count('importRadarArticle'),1);
  await expect(page.getByLabel('选择 paper-a',{exact:true})).toBeDisabled();
  await expect(page.getByRole('button',{name:'全选',exact:true})).toBeDisabled();
  await page.evaluate(() => {clear(); resolveNext('importRadarArticle',{ok:true,data:{itemId:'saved-paper-a'}});});
  await settle();
  assert.equal(await count('importRadarArticle'),1);
  assert.equal(await page.evaluate(() => imported),0);
});

test('radar refresh stops later feeds after the current panel is unmounted', async () => {
  await mount('radar');
  await page.evaluate(() => held.add('refreshRadarFeed'));
  await page.getByRole('button',{name:'刷新全部',exact:true}).click();
  assert.equal(await count('refreshRadarFeed'),1);
  await page.evaluate(() => {clear(); resolveNext('refreshRadarFeed',{ok:true,data:{}});});
  await settle();
  assert.equal(await count('refreshRadarFeed'),1);
});

test('reselecting the current radar source clears selection and detail', async () => {
  await mount('radar');
  await page.getByLabel('选择 paper-a',{exact:true}).check();
  await page.getByRole('button',{name:'paper-a',exact:true}).click();
  await expect(page.locator('.radar-detail')).toBeVisible();
  await page.getByRole('tab',{name:'RSS 订阅',exact:true}).click();
  await expect(page.locator('.radar-detail')).toHaveCount(0);
  await expect(page.getByLabel('选择 paper-a',{exact:true})).not.toBeChecked();
});

test('radar source handoff preserves the expanded control area height at both pane widths', async () => {
  await mount('radar');
  await page.getByText('管理订阅',{exact:true}).click();
  for (const width of [1000, 600]) {
    await page.getByTestId('radar-panel').evaluate((node,width)=>{node.style.width=`${width}px`;},width);
    const geometry=await page.getByTestId('radar-panel').evaluate(node=>{
      const controls=node.querySelector('.radar-controls');
      return {height:node.clientHeight,limit:parseFloat(getComputedStyle(controls).maxHeight),
        controls:controls.getBoundingClientRect().height};
    });
    assert.ok(Math.abs(geometry.limit-geometry.height*.42)<1,'controls keep the full workspace height as their limit');
    assert.ok(geometry.controls<=geometry.limit+1,'expanded controls remain inside the existing scrolling area');
  }
});

test('radar feed form ignores composition confirmation and allows the next deliberate Enter', async () => {
  await mount('radar');
  const input=page.getByLabel('订阅名称',{exact:true});
  await input.fill('Chinese feed');
  await page.getByLabel('RSS 地址',{exact:true}).fill('https://example.invalid/feed');
  await input.focus();
  await input.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));
  await page.keyboard.press('Enter');
  assert.equal(await count('saveRadarFeed'),0);
  await input.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})));
  await page.keyboard.press('Enter');
  assert.equal(await count('saveRadarFeed'),0);
  await page.evaluate(() => held.add('saveRadarFeed'));
  await page.keyboard.press('Enter');
  assert.equal(await count('saveRadarFeed'),1);
});

test('RSS drafts survive source tabs and independently guard project navigation and native unload', async () => {
  await mount('radar'); await page.getByLabel('订阅名称',{exact:true}).fill('Draft feed');
  await page.getByLabel('RSS 地址',{exact:true}).fill('https://example.invalid/draft');
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  await page.getByRole('tab',{name:'每日 arXiv',exact:true}).click();
  await page.getByRole('tab',{name:'RSS 订阅',exact:true}).click();
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Draft feed');
  await expect(page.getByLabel('RSS 地址',{exact:true})).toHaveValue('https://example.invalid/draft');
  await page.evaluate(() => navigateAway());
  await page.getByTestId('literature-editor-discard-cancel').click();
  await expect(page.getByTestId('literature-editor-discard')).toHaveCount(0);
  assert.equal(await page.evaluate(() => navigations),0);
  await page.evaluate(() => {
    window.otherVeto=event=>event.preventDefault();window.addEventListener('roc:before-navigate',window.otherVeto);navigateAway();
  });
  await expect(page.getByTestId('literature-editor-discard')).toHaveCount(0);
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Draft feed');
  assert.equal(await page.evaluate(() => navigations),0);
  await page.evaluate(() => {window.removeEventListener('roc:before-navigate',window.otherVeto); navigateAway();});
  await page.getByTestId('literature-editor-discard-confirm').click();
  await expect(page.getByTestId('literature-editor-discard')).toHaveCount(0);
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('');
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false);
});

test('RSS shortcut subscription preserves the unrelated form draft and source tabs move physical focus', async () => {
  await mount('radar'); await page.getByLabel('订阅名称',{exact:true}).fill('Draft feed');
  await page.getByLabel('RSS 地址',{exact:true}).fill('https://example.invalid/draft');
  await page.getByRole('button',{name:'订阅 cs.AI',exact:true}).click();
  await expect(page.getByRole('button',{name:'订阅 cs.AI',exact:true})).toBeEnabled();
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Draft feed');
  await expect(page.getByLabel('RSS 地址',{exact:true})).toHaveValue('https://example.invalid/draft');
  const rss=page.getByRole('tab',{name:'RSS 订阅',exact:true}),daily=page.getByRole('tab',{name:'每日 arXiv',exact:true});
  await rss.focus(); await page.keyboard.press('End');
  await expect(daily).toBeFocused();await expect(daily).toHaveAttribute('aria-selected','true');
  await expect(rss).toHaveAttribute('tabindex','-1');
  await page.keyboard.press('ArrowLeft');
  await expect(rss).toBeFocused();await expect(rss).toHaveAttribute('tabindex','0');
  await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Draft feed');
});

test('RSS archive undo restores only archived state with the latest saved revision', async () => {
  await mount('radar'); await page.getByText('管理订阅',{exact:true}).click();
  const row = page.getByLabel('重命名 feed-a',{exact:true}).locator('..');
  await row.getByRole('button',{name:'移除',exact:true}).click();
  await expect(page.getByTestId('draft-undo-toast')).toContainText('已移除订阅');
  assert.equal(await page.evaluate(()=>radarFeeds.get('feed-a').archived),true);
  await page.evaluate(()=>{
    const saved=radarFeeds.get('feed-a');
    radarFeeds.set('feed-a',{...saved,title:'Later name',pinned:true,revision:saved.revision+1});
  });
  await page.getByTestId('draft-undo').click();
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
  assert.deepEqual(await page.evaluate(()=>{
    const {title,pinned,archived,revision}=radarFeeds.get('feed-a');
    return {title,pinned,archived,revision};
  }),{title:'Later name',pinned:true,archived:false,revision:4});
  assert.equal(await page.evaluate(()=>calls.filter(call=>call.method==='saveRadarFeed').at(-1).input.expectedRevision),3);
});

test('RSS archive undo rechecks permission after its read and can retry after access returns', async () => {
  await mount('radar'); await page.getByText('管理订阅',{exact:true}).click();
  const row=page.getByLabel('重命名 feed-a',{exact:true}).locator('..');
  await row.getByRole('button',{name:'移除',exact:true}).click();
  await expect(row.getByRole('button',{name:'恢复',exact:true})).toBeEnabled();
  await expect(page.getByTestId('draft-undo-toast')).toContainText('已移除订阅');
  assert.equal(await count('saveRadarFeed'),1);
  await page.evaluate(()=>held.add('listRadarFeeds'));
  await page.getByTestId('draft-undo').click();
  await expect.poll(()=>page.evaluate(()=>pending.filter(entry=>entry.method==='listRadarFeeds').length)).toBe(1);
  await expect(page.getByTestId('draft-undo')).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>{
    window.setRadarWritable(false);
    resolveNext('listRadarFeeds',{ok:true,data:[...radarFeeds.values()]});
  });
  await expect(page.getByTestId('draft-undo-toast').getByRole('alert')).toHaveText('当前无法恢复订阅');
  await expect(page.getByTestId('draft-undo')).toBeDisabled();
  assert.equal(await count('saveRadarFeed'),1);
  assert.equal(await page.evaluate(()=>radarFeeds.get('feed-a').archived),true);
  await page.evaluate(()=>navigateAway());
  assert.equal(await page.evaluate(()=>navigations),1,'failed undo must release its pending navigation guard');
  await page.evaluate(()=>{held.delete('listRadarFeeds');window.setRadarWritable(true);});
  await expect(page.getByTestId('draft-undo')).toBeEnabled();
  await page.getByTestId('draft-undo').click();
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
  assert.equal(await count('saveRadarFeed'),2);
  assert.equal(await page.evaluate(()=>radarFeeds.get('feed-a').archived),false);
  assert.equal(await page.evaluate(()=>calls.filter(call=>call.method==='saveRadarFeed').at(-1).input.expectedRevision),2);
});

test('RSS rename draft has explicit save, one pending request and preserves failure for exact retry', async () => {
  await mount('radar');await page.getByText('管理订阅',{exact:true}).click();
  const input=page.getByLabel('重命名 feed-a',{exact:true});
  await input.fill('Renamed feed');
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  await page.evaluate(() => {
    held.add('saveRadarFeed');
    const row=[...document.querySelectorAll('input')].find(input=>input.getAttribute('aria-label')==='重命名 feed-a').parentElement;
    const save=[...row.querySelectorAll('button')].find(button=>button.textContent==='保存名称');
    save.click();save.click();
  });
  assert.equal(await count('saveRadarFeed'),1);await expect(input).toBeDisabled();
  await page.evaluate(() => resolveNext('saveRadarFeed',{ok:false,error:{message:'Synthetic rename rejected'}}));
  await expect(page.getByRole('alert')).toContainText('Synthetic rename rejected');
  await expect(input).toHaveValue('Renamed feed');await expect(input).toBeEnabled();
  await input.locator('..').getByRole('button',{name:'保存名称',exact:true}).click();
  await page.evaluate(() => {
    const requests=calls.filter(call=>call.method==='saveRadarFeed');
    if(JSON.stringify(requests[0].input)!==JSON.stringify(requests[1].input))throw new Error('rename retry changed its revision');
    const input=requests[1].input;
    resolveNext('saveRadarFeed',{ok:true,data:{...input,revision:2,refreshedAt:null,error:null}});
  });
  await expect(page.getByLabel('重命名 Renamed feed',{exact:true})).toHaveValue('Renamed feed');
  assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false);
});

async function browser(inspect=true) {
  await mount('radar');await page.getByRole('tab',{name:'Cool Papers',exact:true}).click();
  await page.waitForFunction(()=>calls.some(call=>call.method==='radarBrowser'&&call.input.action==='open'));
  if(inspect){
    await page.getByRole('button',{name:'读取当前页论文 / 入库',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Browser paper',exact:true})).toBeVisible();
  }
}

test('browser inspection is synchronous and protects native unload until its actual receipt', async () => {
  await browser(false);
  await page.evaluate(()=>{
    held.add('radarBrowser');const button=[...document.querySelectorAll('button')].find(button=>button.textContent==='读取当前页论文 / 入库');
    button.click();button.click();
  });
  assert.equal(await page.evaluate(()=>calls.filter(call=>call.method==='radarBrowser'&&call.input.action==='inspect').length),1);
  await expect(page.getByRole('button',{name:'读取当前页论文 / 入库',exact:true})).toBeDisabled();
  assert.equal(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  await page.evaluate(()=>resolveBrowser('inspect',{ok:false,error:{message:'Synthetic inspection rejected'}}));
  await expect(page.getByRole('alert')).toContainText('Synthetic inspection rejected');
  await expect(page.getByRole('button',{name:'读取当前页论文 / 入库',exact:true})).toBeEnabled();
  assert.equal(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),false);
});

test('browser import locks both its request and parent source selection before React renders', async () => {
  await browser();
  await page.evaluate(()=>{
    held.add('captureRadarPage');
    const button=[...document.querySelectorAll('button')].find(button=>button.textContent==='加入文献库');
    button.click();button.click();
    [...document.querySelectorAll('[role="tab"]')].find(tab=>tab.textContent==='RSS 订阅').click();
  });
  assert.equal(await count('captureRadarPage'),1);
  await expect(page.getByRole('tab',{name:'Cool Papers',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('tab',{name:'RSS 订阅',exact:true})).toBeDisabled();
  await page.evaluate(()=>resolveNext('captureRadarPage',{ok:true,data:{id:'captured-paper'}}));
  await expect(page.getByRole('status').filter({hasText:'已入库：Browser paper'})).toBeVisible();
  assert.equal(await count('importRadarArticle'),1);assert.equal(await page.evaluate(()=>imported),1);
});

test('browser unmount stops the subsequent import stage and refresh callback', async () => {
  await browser();await page.evaluate(()=>held.add('captureRadarPage'));
  await page.getByRole('button',{name:'加入文献库',exact:true}).click();
  await page.evaluate(()=>{clear();resolveNext('captureRadarPage',{ok:true,data:{id:'captured-paper'}});});
  await settle();assert.equal(await count('importRadarArticle'),0);assert.equal(await page.evaluate(()=>imported),0);
});

test('ModelScope DOI imports request project fulltext processing', async () => {
  await mount('radar');
  await page.getByRole('tab',{name:'魔搭论文',exact:true}).click();
  await page.getByRole('button',{name:'读取当前页论文 / 入库',exact:true}).click();
  await page.getByRole('button',{name:'加入文献库',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'已入库：DOI paper'})).toContainText('全文处理进度见文献库');
  const input = await page.evaluate(() => calls.find(call => call.method==='addLiterature').input);
  assert.equal(input.projectId,'project-a');
  assert.equal(input.destination,'current_project');
  assert.equal(input.ingestionPolicy,'fulltext_auto');
  assert.deepEqual(input.entries,[{kind:'doi',doi:'10.5555/fixture'}]);
});

test('library citation copy exposes clipboard rejection and clears it after a successful retry', async () => {
  await mount('library');
  await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('Synthetic clipboard rejection');};});
  await page.getByTestId('literature-row-paper-copy').hover();
  await page.getByRole('button',{name:'复制引用键 author2026paper',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('剪贴板不可用，请手动复制。');
  await page.evaluate(()=>{navigator.clipboard.writeText=async value=>{window.copiedKey=value;};});
  await page.getByRole('button',{name:'复制引用键 author2026paper',exact:true}).click();
  await expect(page.getByRole('button',{name:'已复制引用键 author2026paper',exact:true})).toBeVisible();
  assert.equal(await page.evaluate(()=>copiedKey),'author2026paper');await expect(page.getByRole('alert')).toHaveCount(0);
});

async function openLibraryDelete() {
  await page.getByTestId('literature-row-paper-copy').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByTestId('literature-delete-confirm-cancel')).toBeFocused();
}

test('library permanent deletion requires confirmation, serializes requests and preserves failed revision for retry', async () => {
  await mount('library');
  await openLibraryDelete();
  const dialog=page.getByTestId('literature-delete-confirm');
  await expect(dialog).toContainText('Citation paper');
  await expect(dialog).toContainText('2 个项目中的关联');
  await expect(dialog).toContainText('无法撤销');
  assert.equal(await count('deleteLibraryItem'),0);
  const source=await readFile(join(process.cwd(),'scripts/ui-audit/clip-audit.js'),'utf8');
  for(const theme of ['light','dark']) for(const width of [1100,420]) {
    await page.setViewportSize({width,height:850});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await expect(page.getByTestId('literature-delete-confirm-confirm')).toBeVisible();
    await page.waitForTimeout(350);
    const audit=await page.evaluate(source=>(0,eval)(`(${source})`)({root:'body',viewport:true}),source);
    assert.equal(audit.cut,0,JSON.stringify(audit));
    if(process.env.ROC_REDESIGN_SCREENSHOTS) await page.screenshot({path:join(process.env.ROC_REDESIGN_SCREENSHOTS,`library-delete-${theme}-${width}.png`)});
  }
  await page.setViewportSize({width:1100,height:850});
  await page.getByTestId('literature-delete-confirm-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('literature-row-paper-copy')).toBeFocused();
  assert.equal(await count('deleteLibraryItem'),0);
  await openLibraryDelete();
  await page.evaluate(()=>{
    held.add('deleteLibraryItem');
    const button=document.querySelector('[data-testid="literature-delete-confirm-confirm"]');
    button.click();button.click();
  });
  assert.equal(await count('deleteLibraryItem'),1);
  await expect(page.getByTestId('literature-delete-confirm-cancel')).toBeDisabled();
  await page.evaluate(()=>resolveNext('deleteLibraryItem',{ok:false,error:{message:'Synthetic deletion rejected'}}));
  await expect(dialog.getByRole('alert')).toContainText('Synthetic deletion rejected');
  await expect(page.getByTestId('literature-row-paper-copy')).toHaveCount(1);
  await page.getByTestId('literature-delete-confirm-confirm').click();
  assert.deepEqual(await page.evaluate(()=>calls.filter(call=>call.method==='deleteLibraryItem').map(call=>call.input)),
    [{id:'paper-copy',expectedRevision:7},{id:'paper-copy',expectedRevision:7}]);
  await page.evaluate(()=>resolveNext('deleteLibraryItem',{ok:true,data:{cleanupPending:false,preservedFiles:1}}));
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('literature-row-paper-copy')).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'文献已删除，保留了 1 个'})).toBeVisible();
});

test('library deletion retains a cleanup retry after the paper is removed', async () => {
  await mount('library');
  await openLibraryDelete();
  await page.evaluate(()=>held.add('deleteLibraryItem'));
  await page.getByTestId('literature-delete-confirm-confirm').click();
  await page.evaluate(()=>resolveNext('deleteLibraryItem',{ok:true,data:{cleanupPending:true,preservedFiles:0}}));
  await expect(page.getByTestId('literature-row-paper-copy')).toHaveCount(0);
  await expect(page.getByTestId('literature-delete-confirm')).toContainText('文献文件仍待清理');
  await page.getByRole('button',{name:'重试清理',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>calls.filter(call=>call.method==='deleteLibraryItem').map(call=>call.input)),
    [{id:'paper-copy',expectedRevision:7},{id:'paper-copy',expectedRevision:7}]);
  await page.evaluate(()=>resolveNext('deleteLibraryItem',{ok:true,data:{cleanupPending:false,preservedFiles:0}}));
  await expect(page.getByTestId('literature-delete-confirm')).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'文献已永久删除。'})).toBeVisible();
});

test('library deletion ignores a previous scope receipt and respects both read-only boundaries', async () => {
  await mount('library');
  await openLibraryDelete();
  await page.evaluate(()=>held.add('deleteLibraryItem'));
  await page.getByTestId('literature-delete-confirm-confirm').click();
  await page.evaluate(()=>updateLibraryOptions({projectId:'project-b'}));
  await expect(page.getByTestId('literature-delete-confirm')).toHaveCount(0);
  await page.evaluate(()=>resolveNext('deleteLibraryItem',{ok:true,data:{cleanupPending:false,preservedFiles:0}}));
  await settle();
  assert.deepEqual(await page.evaluate(()=>forgotten),[]);
  await expect(page.getByTestId('literature-row-paper-copy')).toHaveCount(1);
  for(const options of [{renderWritable:false,writable:true},{renderWritable:true,writable:false}]) {
    await page.evaluate(options=>updateLibraryOptions(options),options);
    await page.getByTestId('literature-more-paper-copy').click();
    await expect(page.getByRole('menu',{name:'文献操作',exact:true})).toBeVisible();
    await expect(page.getByRole('menuitem',{name:'永久删除文献',exact:true})).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  assert.equal(await count('deleteLibraryItem'),1);
  await page.evaluate(()=>updateLibraryOptions({writable:true,projectId:'project-a'}));
  await page.getByTestId('literature-more-paper-copy').click();
  await page.getByRole('menuitem',{name:'永久删除文献',exact:true}).evaluate(button=>{
    button.click();button.click();
    updateLibraryOptions({projectId:'project-b'});
  });
  await settle();
  await expect(page.getByTestId('literature-delete-confirm')).toHaveCount(0);
  assert.equal(await count('deleteLibraryItem'),1);
});


test('daily recommendation failures retain their actual stage without an enable-model empty-state diagnosis',async()=>{
  await mount('radar');
  await page.getByRole('tab',{name:'每日 arXiv',exact:true}).click();
  await page.evaluate(()=>held.add('recommendRadar'));
  await page.getByRole('button',{name:'获取今日推荐',exact:true}).click();
  await page.evaluate(()=>resolveNext('recommendRadar',{ok:false,error:{
    code:'research_radar_embedding_timeout',message:'推荐内容向量计算超时。请检查嵌入服务与网络后重试。',category:'external',retryable:true}}));
  await expect(page.getByRole('alert')).toContainText('推荐内容向量计算超时');
  await expect(page.getByText('根据项目文献生成今日推荐。需先启用嵌入模型。',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'重新计算',exact:true})).toBeEnabled();
});


test('radar detail uses the narrow workspace and returns keyboard focus without losing the subscription draft', async () => {
  await mount('radar');
  await page.getByLabel('订阅名称',{exact:true}).fill('Retained subscription');
  await page.locator('.radar-add-feed > summary').click();
  const source=await readFile(join(process.cwd(),'scripts/ui-audit/clip-audit.js'),'utf8');
  for(const theme of ['light','dark']) for(const width of [1100,420]) {
    await page.setViewportSize({width,height:850});
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    const opener=page.getByRole('button',{name:'paper-a',exact:true});
    await opener.click();
    await expect(page.getByRole('heading',{name:'paper-a',exact:true})).toBeFocused();
    const detail=page.getByRole('complementary',{name:'文章详情'});
    const box=await detail.boundingBox();
    assert.ok(box.width> (width===420?width-45:width*.45),JSON.stringify(box));
    if(width===420) await expect(page.getByTestId('radar-articles')).toBeHidden();
    const audit=await page.evaluate(source=>(0,eval)(`(${source})`)({root:'body',viewport:true}),source);
    assert.equal(audit.cut,0,JSON.stringify(audit));
    if(process.env.ROC_REDESIGN_SCREENSHOTS) await page.screenshot({path:join(process.env.ROC_REDESIGN_SCREENSHOTS,`radar-${theme}-${width}.png`)});
    await page.getByRole('button',{name:'关闭详情',exact:true}).click();
    await expect(opener).toBeFocused();
    await expect(page.getByLabel('订阅名称',{exact:true})).toHaveValue('Retained subscription');
  }
  await page.setViewportSize({width:1100,height:850});
});
