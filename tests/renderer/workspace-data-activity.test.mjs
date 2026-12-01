import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import electronPath from 'electron';
import {_electron} from '@playwright/test';

let directory, app, page;
const errors = [];
before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-workspace-activity-'));
  await build({stdin: {resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React,{useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {SWRConfig} from 'swr';
    import {APP_SWR_CONFIG} from './src/renderer/app/swr-config';
    import {WindowActivity} from './src/renderer/shared/view-activity';
    import {useWorkspaceController} from './src/renderer/app/workspace-controller';
    import {usePanelController} from './src/renderer/app/panel-controller';
    const root=createRoot(document.getElementById('root'));
    const listeners=new Set();
    const ok=data=>({ok:true,data});
    window.wikiCalls=[];window.revision=0;
    const client={api:{research:{
      getProject:async({id})=>ok({id,title:id,status:'active',workspacePath:null}),
      listProjects:async()=>ok([]),
      listLibraryPage:async()=>ok({items:[],total:0,hasMore:false,nextCursor:null}),
      wikiSnapshot:async({projectId})=>{
        window.wikiCalls.push({projectId,revision:window.revision});
        return ok({claims:[{id:'claim-'+projectId,content:'Concept '+window.revision,evidenceIds:[]}],
          sources:[{evidence:{id:'evidence'}}],
          relations:window.revision>0?[{claimId:'claim-'+projectId,evidenceId:'evidence'}]:[],
          papers:[],revision:window.revision});
      },
      captureEvidence:async()=>{window.revision++;return ok({id:'evidence'});},
      listDocuments:async()=>ok([]),
      onLibraryChanged:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}
    },app:{onNavigate:()=>()=>{}},skills:{list:async()=>ok([])},sessions:{search:async()=>ok({items:[]})}}};
    window.changed=projectId=>{
      window.revision++;
      for(const listener of listeners)listener({affectedProjectIds:[projectId],affectedItemIds:[],changeKind:'update'});
    };
    const noop=()=>{};
    const layout={drawerFloating:false,assistantFloating:false,drawerOpen:true,setDrawerOpen:noop};
    const attention={taskCenter:{},taskCenterRequestId:0,researchTaskId:null,setAssistantThreadId:noop,
      seedAssistant:noop,selectTask:noop,showAllTasks:noop,adoptAcceptedRun:noop};
    function Store({route}) {
      const workspace=useWorkspaceController(client,route);
      window.workspace=workspace;
      window.panels=usePanelController(client,{route,navigate:window.navigate},layout,workspace,attention);
      return null;
    }
    function Harness() {
      const [route,setRoute]=useState({page:'research',projectId:'a',view:'overview',subview:null,
        tool:null,openFile:null,assistantOpen:false,layoutPreset:null,newProject:false});
      const [active,setActive]=useState(true);
      window.navigate=update=>flushSync(()=>setRoute(current=>({...current,...update})));
      window.setActive=value=>flushSync(()=>setActive(value));
      return <SWRConfig value={APP_SWR_CONFIG}><WindowActivity active={active}><Store route={route}/></WindowActivity></SWRConfig>;
    }
    window.mount=()=>flushSync(()=>root.render(<Harness/>));
  `}, outfile: join(directory, 'renderer.js'), bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent'});
  writeFileSync(join(directory, 'index.html'), '<main id="root"></main><script src="renderer.js"></script>');
  writeFileSync(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:600,height:400})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
  await page.clock.install();
  await page.evaluate(() => window.mount());
  await page.waitForFunction(() => Boolean(window.workspace?.literature.wikiSnapshot));
});
after(async () => {
  try {await app?.close();} finally {if (directory) rmSync(directory, {recursive: true, force: true});}
  assert.deepEqual(errors, []);
});
const count = () => page.evaluate(() => window.wikiCalls.length);
const navigate = update => page.evaluate(update => window.navigate(update), update);

test('overview, files and settings do not poll the full wiki; library and knowledge refresh on entry', async () => {
  const initial = await count();
  await page.clock.runFor(30_000);
  assert.equal(await count(), initial, 'idle overview must not rebuild every evidence and relation');
  await navigate({view: 'library'});
  assert.equal(await count(), initial + 1, 'entering the reader refreshes shared evidence immediately');
  await page.evaluate(() => {window.revision++;});
  // Commit each timer-driven React update before advancing to the next interval.
  for (let tick = 1; tick <= 3; tick++) {
    await page.clock.runFor(5100);
    await page.waitForFunction(expected => window.wikiCalls.length === expected, initial + 1 + tick);
  }
  await page.waitForFunction(() => window.workspace.literature.wikiSnapshot?.revision === window.revision);
  await navigate({subview: 'knowledge'});
  assert.equal(await count(), initial + 5, 'switching from reader to knowledge immediately rechecks relation changes');
  await navigate({view: 'writing', tool: 'files'});
  const files = await count();
  await page.clock.runFor(30_000);
  assert.equal(await count(), files);
  await navigate({view: 'library', subview: 'knowledge', tool: null});
  assert.equal(await count(), files + 1, 'knowledge and graph use a fresh snapshot on entry');
  await navigate({page: 'settings'});
  const settings = await count();
  await page.clock.runFor(30_000);
  assert.equal(await count(), settings);
  await navigate({page: 'research'});
  assert.equal(await count(), settings + 1);
});

test('project changes, evidence notifications, explicit refresh and window resume retain current data', async () => {
  await navigate({view: 'overview', subview: null});
  const beforeChange = await count();
  await page.evaluate(() => window.changed('a'));
  assert.equal(await count(), beforeChange + 1, 'backend changes refresh concepts even outside the reader');
  await page.waitForFunction(() => window.workspace.literature.wikiSnapshot?.revision === window.revision);
  assert.equal(await page.evaluate(() => window.workspace.conceptRows[0].subtitle), '引用 1 条证据');
  await page.evaluate(() => window.workspace.literature.reloadDerived());
  assert.equal(await count(), beforeChange + 2, 'successful writes can explicitly refresh their shared snapshot');
  assert.equal(await page.evaluate(() => window.workspace.literature.captureChunkEvidence('chunk-a')), true);
  await page.waitForFunction(() => window.workspace.literature.wikiSnapshot?.revision === window.revision);
  assert.equal(await count(), beforeChange + 3, 'capturing evidence refreshes without waiting for a timer');
  await navigate({projectId: 'b'});
  await page.waitForFunction(() => window.wikiCalls.at(-1)?.projectId === 'b');
  const nextProject = await count();
  await page.evaluate(() => window.changed('a'));
  assert.equal(await count(), nextProject, 'old-project events cannot reload the current scope');
  await navigate({view: 'library', subview: 'knowledge'});
  const beforeActiveSwitch = await count();
  await navigate({projectId: 'c'});
  await page.waitForFunction(() => window.workspace.literature.derivedStatus === 'ready');
  assert.equal(await count(), beforeActiveSwitch + 1, 'project switches make one initial read without a duplicate entry refresh');
  assert.equal(await page.evaluate(() => window.workspace.literature.claims[0].id), 'claim-c');
  await page.evaluate(() => window.setActive(false));
  const hidden = await count();
  await navigate({view: 'overview', subview: null});
  await navigate({view: 'library', subview: 'knowledge'});
  assert.equal(await count(), hidden, 'entering a consumer while the native window is hidden defers its refresh');
  await page.clock.runFor(30_000);
  assert.equal(await count(), hidden, 'hidden native window has no polling');
  await page.evaluate(() => window.setActive(true));
  assert.equal(await count(), hidden + 1, 'visible knowledge consumer catches up once');
  await navigate({projectId: null, view: 'overview', subview: null});
  assert.equal(await page.evaluate(() => window.workspace.literature.wikiSnapshot), null);
  const portal = await count();
  await page.clock.runFor(30_000);
  assert.equal(await count(), portal);
});

test('opening the command palette refreshes shared concepts after background relation changes', async () => {
  await navigate({projectId: 'a', view: 'overview', subview: null});
  await page.waitForFunction(() => window.workspace.literature.derivedStatus === 'ready');
  const beforeOpen = await count();
  await page.evaluate(() => {window.revision++;window.panels.openSearch();window.panels.setSearchQuery('Concept');});
  assert.equal(await count(), beforeOpen + 1, 'palette entry refreshes without enabling background polling');
  await page.waitForFunction(() => window.workspace.literature.wikiSnapshot?.revision === window.revision);
  assert.equal(await page.evaluate(() => window.panels.searchGroups.find(group => group.id === 'concepts').items[0].title),
    await page.evaluate(() => 'Concept ' + window.revision));
  await page.evaluate(() => window.panels.setSearchOpen(false));
  await page.clock.runFor(30_000);
  assert.equal(await count(), beforeOpen + 1);
});
