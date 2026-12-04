import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-view-transition-scopes-'));
  await buildViteRenderer({directory, style: 'body{margin:0}#root{height:100vh}', script: `
    import React, {useRef, useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {ListMotion} from './src/renderer/shared/ListMotion';
    import {SharedTitle} from './src/renderer/shared/SharedTitle';
    import {useSharedNavigation} from './src/renderer/shared/use-shared-navigation';
    import {useContentHandoff} from './src/renderer/shared/use-content-handoff';
    import {changeWorkspaceLayout} from './src/renderer/app/workspace-layout-motion';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import './src/renderer/styles/motion.css';
    window.captures = [];
    for (const prototype of [Document.prototype, Element.prototype]) {
      const start = prototype.startViewTransition;
      prototype.startViewTransition = function(update) {
        const root = this;
        const entry = {root, skipped:false, finished:false,
          conflicts:window.captures.filter(other => !other.skipped && !other.finished &&
            (other.root.contains(root) || root.contains(other.root))).length};
        const hold = window.holdNextCapture;
        window.holdNextCapture = false;
        const transition = start.call(root, hold ? () => new Promise(resolve => {
          window.releaseCapture = () => resolve(update());
        }) : update);
        entry.transition = transition;
        const skip = transition.skipTransition.bind(transition);
        transition.skipTransition = () => {entry.skipped = true; skip();};
        window.captures.push(entry);
        transition.ready.then(() => {
          requestAnimationFrame(() => {
            if (entry.skipped || entry.finished) return;
            for (const animation of root.getAnimations({subtree:true})) {
              if (animation.effect?.pseudoElement) {animation.pause(); animation.currentTime = 60;}
            }
            entry.ready = true;
          });
        }, () => {});
        transition.finished.then(() => {entry.finished = true;}, () => {entry.finished = true;});
        return transition;
      };
    }
    function List({name}) {
      const regionRef = useRef(null);
      const [ids, setIds] = useState(['a','b','c']);
      window['change'+name] = ids => flushSync(() => setIds(ids));
      return <div ref={regionRef} data-testid={name} style={{width:280,height:220,overflow:'auto'}}>
        <ListMotion regionRef={regionRef} ids={ids} scope={name}>
          {ids.map(id => <button key={id} data-motion-row={name+id} data-testid={name+id}
            style={{display:'block',height:48,width:240}} onClick={event => window.clicked={id,trusted:event.isTrusted}}>
            <SharedTitle>{name+' '+id}</SharedTitle></button>)}
        </ListMotion>
      </div>;
    }
    function Harness() {
      const source = useRef(null), target = useRef(null), regionRef = useRef(null);
      const [selected,setSelected] = useState(false), [tab,setTab] = useState(0), [wide,setWide] = useState(false);
      const navigation = useSharedNavigation({scopeKey:'fixture',active:true});
      const content = useContentHandoff({scopeKey:'fixture',active:true,regionRef});
      window.navigate = () => navigation.run(() => setSelected(value => !value), {
        from: () => ({title:source.current}), to: () => ({title:target.current}),
        focus: () => target.current.focus()
      });
      window.handoff = () => content.run(() => setTab(value => value+1));
      window.resizePane = () => changeWorkspaceLayout(() => setWide(value => !value));
      return <main data-testid="canvas-column" style={{width:wide?760:700,height:540,padding:24}}>
        <h1 ref={source}><SharedTitle>Shared title</SharedTitle></h1>
        <h2 ref={target} tabIndex={-1} data-testid="target"><SharedTitle>Shared title</SharedTitle></h2>
        <output data-testid="selected">{String(selected)}</output>
        <section ref={regionRef} data-testid="content" style={{display:'flex',width:600,height:260}}>
          <div><output data-testid="tab">{tab}</output><List name="first"/></div>
          <List name="second"/>
        </section>
      </main>;
    }
    createRoot(document.getElementById('root')).render(<MotionPreferenceProvider><Harness/></MotionPreferenceProvider>);
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1000,height:700})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(5000);
});
after(async () => {
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive:true,force:true});}
  assert.deepEqual(errors, []);
});
async function fresh() {
  await page.reload();
  await page.getByTestId('firsta').waitFor();
  await page.emulateMedia({reducedMotion:'no-preference'});
}
async function capture(action) {
  const count = await page.evaluate(() => window.captures.length);
  await page.evaluate(action);
  await page.waitForFunction(count => window.captures.length > count && window.captures.at(-1).ready, count);
  return count;
}
async function checkScopes() {
  assert.deepEqual(await page.evaluate(() => window.captures.map(entry => entry.conflicts)),
    await page.evaluate(() => window.captures.map(() => 0)), 'native captures must not nest');
}

test('list removal interrupts document navigation before native capture and keeps trusted input live', async () => {
  await fresh();
  const navigation = await capture(() => window.navigate());
  await capture(() => window.changefirst(['b','c']));
  assert.equal(await page.evaluate(index => window.captures[index].skipped, navigation), true);
  await checkScopes();
  await expect(page.getByTestId('firsta')).toHaveCount(0);
  await expect(page.getByTestId('selected')).toHaveText('true');
  await page.getByTestId('firstb').click();
  assert.deepEqual(await page.evaluate(() => window.clicked), {id:'b',trusted:true});
});

test('independent lists continue together and document navigation settles both', async () => {
  await fresh();
  const first = await capture(() => window.changefirst(['c','b','a']));
  const second = await capture(() => window.changesecond(['b','a','c']));
  assert.deepEqual(await page.evaluate(() => window.captures.map(entry => entry.skipped)), [false,false]);
  await capture(() => window.navigate());
  assert.deepEqual(await page.evaluate(indices => indices.map(index => window.captures[index].skipped), [first,second]), [true,true]);
  await checkScopes();
  await expect(page.getByTestId('target')).toBeFocused();
});

test('content and workspace transitions settle nested list captures in both directions', async () => {
  await fresh();
  await capture(() => window.changefirst(['c','a','b']));
  await capture(() => window.handoff());
  await expect(page.getByTestId('tab')).toHaveText('1');
  await capture(() => window.changefirst(['b','c']));
  await capture(() => window.resizePane());
  await capture(() => window.changesecond(['c','b']));
  await checkScopes();
  assert.deepEqual(await page.evaluate(() => window.captures.slice(0,-1).map(entry => entry.skipped)), [true,true,true,true]);
  assert.equal((await page.getByTestId('canvas-column').boundingBox()).width,760);
});

test('takeover commits pending logical input once without awaiting the old native callback', async () => {
  await fresh();
  await page.evaluate(() => {window.holdNextCapture = true; window.handoff();});
  await page.waitForFunction(() => typeof window.releaseCapture === 'function');
  await page.evaluate(() => window.navigate());
  await expect(page.getByTestId('tab')).toHaveText('1');
  await expect(page.getByTestId('selected')).toHaveText('true');
  await page.evaluate(() => window.releaseCapture());
  await page.waitForFunction(() => window.captures.every(entry => entry.ready || entry.finished));
  await expect(page.getByTestId('tab')).toHaveText('1');
  await checkScopes();
  await page.evaluate(() => {window.navigate(); window.handoff();});
  await expect(page.getByTestId('selected')).toHaveText('false');
  await expect(page.getByTestId('tab')).toHaveText('2');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByTestId('selected')).toHaveText('false');
  await checkScopes();
});
