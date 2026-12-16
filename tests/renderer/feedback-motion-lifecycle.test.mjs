import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
const errors = [];

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-feedback-lifecycle-'));
  await buildViteRenderer({directory, plugins: [tailwindcss()], style: 'body{margin:0}', script: `
    import React,{useRef,useState} from 'react';
    import {createRoot} from 'react-dom/client';
    import {flushSync} from 'react-dom';
    import {LazyMotion,domMax} from 'motion/react';
    import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
    import {ActionStatus,TransientStatus} from './src/renderer/shared/action-status';
    import {ActionButton,Field} from './src/renderer/shared/form-ui';
    import {useUndoAction} from './src/renderer/shared/use-draft-undo';
    import {AnimatedCount} from './src/renderer/shared/AnimatedCount';
    import {ActivityRail} from './src/renderer/shell/ActivityRail';
    import {WindowChrome} from './src/renderer/shell/WindowChrome';
    import {DelayedFallback} from './src/renderer/shell/DelayedFallback';
    import './src/renderer/styles/index.css';
    function Feedback() {
      const [error,setError]=useState(null),[receipt,setReceipt]=useState(null),[revision,setRevision]=useState(0);
      const failures=useRef(0),completions=useRef(0);
      window.fail=text=>flushSync(()=>setError({text,id:++failures.current}));
      window.rerenderFeedback=()=>flushSync(()=>setRevision(value=>value+1));
      window.complete=label=>flushSync(()=>setReceipt({label,id:++completions.current}));
      window.retryCalls=0;
      return <section data-testid="feedback" data-revision={revision} style={{width:400}}>
        <Field label="草稿" issue={error?.text}><input aria-label="草稿" defaultValue="保留输入"/></Field>
        {error?<ActionStatus state="error" errorId={error.id} testId="failure">{error.text}
          <button className="ui-press" onClick={()=>window.retryCalls++}>重试</button>
        </ActionStatus>:null}
        <div data-item-index="0" data-testid="virtual-row">
          {error?<ActionStatus state="error" errorId={error.id} testId="virtual-failure">{error.text}</ActionStatus>:null}
        </div>
        <TransientStatus completionId={receipt?.id??null} testId="completion">{receipt?.label}</TransientStatus>
      </section>;
    }
    function Undo() {
      const first=useUndoAction(),second=useUndoAction();
      const [removed,setRemoved]=useState([]);
      const calls=useRef([]),requests=useRef([]);window.undoCalls=calls.current;window.undoRequests=requests.current;
      const remove=(id,undo)=>{setRemoved(value=>[...value,id]);undo.offer('已移除 '+id,async()=>{
        calls.current.push(id);
        if(window.deferUndo)await new Promise(resolve=>requests.current.push(resolve));
        setRemoved(value=>value.filter(entry=>entry!==id));
      });};
      return <section aria-label="撤销操作">
        <button onClick={()=>remove('甲',first)}>移除甲</button>
        <button onClick={()=>remove('乙',second)}>移除乙</button>
        <input aria-label="撤销期间的其他输入" defaultValue="继续编辑"/>
        <output>{removed.join(',')}</output>{first.notice}{second.notice}
      </section>;
    }
    function PendingUndoOwner({restore}) {
      const undo=useUndoAction();
      return <section data-testid="pending-undo-owner">
        <button onClick={()=>undo.offer('已移除临时项目',restore)}>移除临时项目</button>{undo.notice}
      </section>;
    }
    function UndoOwnerLifecycle() {
      const [visible,setVisible]=useState(true),[restored,setRestored]=useState(0);
      const requests=useRef([]);window.ownerUndoRequests=requests.current;
      window.detachUndoOwner=()=>flushSync(()=>setVisible(false));
      const restore=async()=>{await new Promise(resolve=>requests.current.push(resolve));setRestored(value=>value+1);};
      return <>
        <section><input aria-label="保留区域输入" defaultValue="保留草稿"/>
          <output data-testid="owner-restore-count">{restored}</output></section>
        {visible?<PendingUndoOwner restore={restore}/>:null}
      </>;
    }
    function Icons() {
      const [theme,setTheme]=useState('light'),[collapsed,setCollapsed]=useState(false);
      window.switchIcons=()=>flushSync(()=>{setTheme(value=>value==='light'?'dark':'light');setCollapsed(value=>!value);});
      return <>
        <WindowChrome projectName="项目" projectId="project" projects={[]} onOpenProject={()=>{}}
          onBackToPortal={()=>{}} onOpenSearch={()=>{}} sidebarCollapsed={collapsed} onToggleSidebar={()=>setCollapsed(value=>!value)}
          assistantOpen={false} onToggleAssistant={()=>{}} assistantRunning={false} onOpenGit={()=>{}}
          onOpenManagement={()=>{}} layoutPreset="research" onChangePreset={()=>{}}/>
        <ActivityRail view={null} onNavigate={()=>{}} themeOverride={theme} onCycleTheme={()=>setTheme(value=>value==='light'?'dark':'light')}
          onResetLayout={()=>{}} onOpenSettings={()=>{}}/>
      </>;
    }
    function Count() {
      const [count,setCount]=useState(19);
      window.setCount=value=>flushSync(()=>setCount(value));
      return <div data-testid="count"><AnimatedCount value={count}/></div>;
    }
    function Press() {
      return <>
        <ActionButton variant="unstyled" data-testid="owned">项目动作</ActionButton>
        <button data-testid="foreign">独立控件</button>
        <button className="ui-press" aria-disabled="true" data-testid="aria-disabled">不可用</button>
      </>;
    }
    const root=createRoot(document.getElementById('root'));let generation=0;
    window.mount=(mode='feedback')=>flushSync(()=>root.render(<LazyMotion features={domMax} strict>
      <MotionPreferenceProvider><main key={++generation} data-testid="fixture" style={{padding:24}}>
        {mode==='feedback'?<Feedback/>:mode==='undo'?<Undo/>:mode==='undo-owner'?<UndoOwnerLifecycle/>:mode==='icons'?<Icons/>:
          mode==='count'?<Count/>:mode==='loading'?<DelayedFallback/>:mode==='press'?<Press/>:null}
      </main></MotionPreferenceProvider></LazyMotion>));
    window.mount();
  `});
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:1184,height:800})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByTestId('fixture').waitFor();
});

after(async () => {
  try {await app?.close();} finally {if (directory) await rm(directory, {recursive:true, force:true});}
  assert.deepEqual(errors, []);
});

async function mount(mode) {
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(async mode => {
    delete document.body.dataset.reduceMotion;
    window.mount(mode);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  }, mode);
}

test('new errors commit final height and shake once without remounting inputs or interpolating virtual row heights', async () => {
  await mount('feedback');
  await page.getByLabel('草稿').fill('继续保留输入');
  const result = await page.evaluate(async () => {
    const input=document.querySelector('input');window.fail('服务暂时不可用');
    for (let frame=0;frame<60 && !document.querySelector('[data-testid="failure"] .ui-error-motion');frame++) await new Promise(requestAnimationFrame);
    const root=document.querySelector('[data-testid="failure"] .ui-error-motion');
    const content=root.querySelector('.ui-error-motion__clip > *');
    const heights=[],offsets=[];
    // Frame counts are not durations on a 120Hz display. Observe the complete
    // 240ms shake before checking that an unrelated render cannot restart it.
    const started=performance.now();
    do {
      heights.push(root.getBoundingClientRect().height);
      offsets.push(new DOMMatrix(getComputedStyle(content).transform).m41);
      await new Promise(requestAnimationFrame);
    } while(performance.now()-started<320);
    const sameInput=input===document.querySelector('input') && input===document.activeElement;
    const virtual=document.querySelector('[data-testid="virtual-failure"] .ui-error-motion');
    window.rerenderFeedback();
    const quiet=[];
    const quietStarted=performance.now();
    do {
      quiet.push(new DOMMatrix(getComputedStyle(content).transform).m41);
      await new Promise(requestAnimationFrame);
    } while(performance.now()-quietStarted<320);
    const sameError=content===root.querySelector('.ui-error-motion__clip > *');
    window.fail('服务暂时不可用');
    const replay=[];
    for(let frame=0;frame<30;frame++) {replay.push(new DOMMatrix(getComputedStyle(content).transform).m41);await new Promise(requestAnimationFrame);}
    return {heights,offsets,quiet,sameInput,sameError,replay,sameRetry:content===root.querySelector('.ui-error-motion__clip > *'),
      virtualTransition:getComputedStyle(virtual).transitionProperty};
  });
  assert.ok(Math.max(...result.heights)-Math.min(...result.heights)<0.1, JSON.stringify(result));
  assert.ok(result.offsets.some(offset=>Math.abs(offset)>0.1), JSON.stringify(result));
  assert.ok(result.offsets.every(offset=>Math.abs(offset)<=3.1), JSON.stringify(result));
  assert.ok(result.quiet.every(offset=>Math.abs(offset)<0.01), JSON.stringify(result));
  assert.equal(result.sameInput,true);
  assert.equal(result.sameError,true);
  assert.ok(result.replay.some(offset=>Math.abs(offset)>0.1),JSON.stringify(result));
  assert.equal(result.sameRetry,true);
  assert.equal(result.virtualTransition,'none');
  await expect(page.getByLabel('草稿')).toHaveValue('继续保留输入');
  await expect(page.getByTestId('failure')).toHaveAttribute('role','alert');
  await page.getByRole('button',{name:'重试',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.retryCalls),1);
});

test('reduced error feedback preserves its alert and warning icon without moving or changing input focus', async () => {
  await mount('feedback');
  await page.getByLabel('草稿').focus();
  const result=await page.evaluate(async()=>{
    document.body.dataset.reduceMotion='true';
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    window.fail('请检查字段');
    for (let frame=0;frame<60 && !document.querySelector('[data-testid="failure"] .ui-error-motion');frame++) await new Promise(requestAnimationFrame);
    const root=document.querySelector('[data-testid="failure"] .ui-error-motion');
    const content=root.querySelector('.ui-error-motion__clip > *');
    const transforms=[];
    const started=performance.now();
    do {transforms.push(getComputedStyle(content).transform);await new Promise(requestAnimationFrame);}
    while(performance.now()-started<160);
    return {transforms,opacity:getComputedStyle(content).opacity,icons:root.querySelectorAll('svg').length};
  });
  assert.ok(result.transforms.every(transform=>transform==='none'),JSON.stringify(result));
  assert.equal(result.opacity,'1');assert.equal(result.icons,1);
  await expect(page.getByLabel('草稿')).toBeFocused();
  await expect(page.getByTestId('failure')).toContainText('请检查字段');
});

test('enabling reduced motion during an error shake stops it and returning to normal does not replay the same error', async () => {
  await mount('feedback');
  await page.getByLabel('草稿').fill('动态偏好保留草稿');
  const result=await page.evaluate(async()=>{
    const input=document.querySelector('input');window.fail('相同错误仍需处理');
    for (let frame=0;frame<60 && !document.querySelector('[data-testid="failure"] .ui-error-motion');frame++) await new Promise(requestAnimationFrame);
    const root=document.querySelector('[data-testid="failure"] .ui-error-motion');
    const content=root.querySelector('.ui-error-motion__clip > *'),retry=content.querySelector('button');
    const nextFrame=()=>new Promise(requestAnimationFrame);
    const offset=()=>new DOMMatrix(getComputedStyle(content).transform).m41;
    let moving=0;
    for(let frame=0;frame<60;frame++) {
      await nextFrame();moving=offset();if(Math.abs(moving)>0.1)break;
    }
    document.body.dataset.reduceMotion='true';
    for(let frame=0;frame<20 && root.dataset.motionReduced!=='true';frame++)await nextFrame();
    const reducedApplied=root.dataset.motionReduced==='true';
    const stopped=getComputedStyle(content).transform;
    await nextFrame();await nextFrame();
    delete document.body.dataset.reduceMotion;
    for(let frame=0;frame<20 && root.dataset.motionReduced==='true';frame++)await nextFrame();
    const normalApplied=root.dataset.motionReduced!=='true',quiet=[];
    window.rerenderFeedback();
    const started=performance.now();
    do {quiet.push(offset());await nextFrame();}while(performance.now()-started<320);
    return {moving,reducedApplied,stopped,normalApplied,quiet,
      sameInput:input===document.querySelector('input') && input===document.activeElement,
      sameError:content===root.querySelector('.ui-error-motion__clip > *'),sameRetry:retry===content.querySelector('button')};
  });
  assert.ok(Math.abs(result.moving)>0.1,'precondition: the preference must change during a real shake');
  assert.equal(result.reducedApplied,true);assert.equal(result.stopped,'none');
  assert.equal(result.normalApplied,true);
  assert.ok(result.quiet.every(offset=>Math.abs(offset)<0.01),JSON.stringify(result));
  assert.equal(result.sameInput,true);assert.equal(result.sameError,true);assert.equal(result.sameRetry,true);
  await expect(page.getByLabel('草稿')).toHaveValue('动态偏好保留草稿');
  await expect(page.getByTestId('failure')).toHaveAttribute('role','alert');
});

test('theme and sidebar icons retain button identity, geometry and focus across normal and reduced switching', async () => {
  await mount('icons');
  await page.getByTestId('titlebar-toggle-sidebar').focus();
  const result=await page.evaluate(async()=>{
    const buttons=['activity-theme','titlebar-toggle-sidebar'].map(id=>document.querySelector('[data-testid="'+id+'"]'));
    const before=buttons.map(button=>({width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height}));
    window.switchIcons();await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    const slots=buttons.map(button=>button.querySelector('span[aria-hidden="true"]'));
    const retained=slots.map(slot=>slot.children.length);
    document.body.dataset.reduceMotion='true';await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    return {before,after:buttons.map(button=>({width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height})),
      retained,transforms:slots.flatMap(slot=>[...slot.children].map(glyph=>getComputedStyle(glyph).transform)),
      focused:buttons[1]===document.activeElement,same:buttons[1]===document.querySelector('[data-testid="titlebar-toggle-sidebar"]')};
  });
  assert.deepEqual(result.after,result.before);assert.deepEqual(result.retained,[2,2]);
  assert.ok(result.transforms.every(transform=>transform==='none'),JSON.stringify(result));
  assert.equal(result.focused,true);assert.equal(result.same,true);
  await expect(page.getByTestId('activity-theme')).toHaveAttribute('aria-label',/深色/);
});

test('counters animate carry digits and replace every glyph immediately with reduced motion', async () => {
  await mount('count');
  const result=await page.evaluate(async()=>{
    const count=document.querySelector('[data-testid="count"] > span'),visual=count.querySelector('[aria-hidden="true"]');
    const before=count.getBoundingClientRect().width;
    window.setCount(20);await new Promise(requestAnimationFrame);
    const carry=[...visual.children].map(slot=>slot.children.length);
    document.body.dataset.reduceMotion='true';await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    window.setCount(21);
    return {carry,before,after:count.getBoundingClientRect().width,label:count.querySelector('.sr-only').textContent,
      text:count.textContent,paint:[...visual.querySelectorAll('[data-count-glyph]')].map(node=>getComputedStyle(node,'::before').content),
      glyphs:[...visual.children].map(slot=>slot.children.length),animations:visual.getAnimations({subtree:true}).length};
  });
  assert.deepEqual(result.carry,[2,2]);assert.equal(result.after,result.before);
  assert.deepEqual(result.paint,['"2"','"1"']);
  assert.equal(result.label,'21');assert.equal(result.text,'21');assert.deepEqual(result.glyphs,[1,1]);assert.equal(result.animations,0);
});

test('fallbacks wait 150ms, breathe by opacity at 1.8s and stay static with reduced motion', async () => {
  await mount('empty');
  const result=await page.evaluate(async()=>{
    window.mount('loading');const immediate=document.querySelector('[data-testid="view-loading"]');
    await new Promise(resolve=>setTimeout(resolve,70));const early=document.querySelector('[data-testid="view-loading"]');
    await new Promise(resolve=>setTimeout(resolve,110));
    const root=document.querySelector('[data-testid="view-loading"]'),row=root.querySelector('.ui-skeleton > *');
    const moving={name:getComputedStyle(row).animationName,duration:getComputedStyle(row).animationDuration,background:getComputedStyle(row).backgroundImage};
    document.body.dataset.reduceMotion='true';await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    return {immediate:immediate!==null,early:early!==null,delay:root.dataset.hold,moving,reduced:getComputedStyle(row).animationName};
  });
  assert.equal(result.immediate,false);assert.equal(result.early,false);assert.equal(result.delay,'150');
  assert.deepEqual(result.moving,{name:'ui-skeleton-breathe',duration:'1.8s',background:'none'});assert.equal(result.reduced,'none');
});

test('press feedback covers owned unstyled actions without scaling unrelated or disabled controls', async () => {
  await mount('press');
  async function pressedScale(testId) {
    await page.getByTestId(testId).hover();await page.mouse.down();await page.waitForTimeout(100);
    const scale=await page.getByTestId(testId).evaluate(node=>getComputedStyle(node).scale);await page.mouse.up();return scale;
  }
  assert.equal(await pressedScale('owned'),'0.97');
  assert.ok(['none','1'].includes(await pressedScale('foreign')));
  assert.ok(['none','1'].includes(await pressedScale('aria-disabled')));
  await page.evaluate(()=>document.body.dataset.reduceMotion='true');
  assert.equal(await pressedScale('owned'),'1');
});

test('completion expires from the real receipt, closes inertly and cannot expire a newer receipt', async () => {
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+1000));
  await page.evaluate(()=>{delete document.body.dataset.reduceMotion;window.mount('feedback');window.complete('保存甲');});
  await page.clock.fastForward(2400);
  await page.evaluate(()=>window.rerenderFeedback());
  await page.clock.fastForward(99);
  await expect(page.locator('.ui-transient-status:not([inert])')).toHaveText('保存甲');
  await page.clock.fastForward(1);
  await expect(page.locator('.ui-transient-status[inert]')).toHaveAttribute('aria-hidden','true');
  await page.evaluate(()=>window.complete('保存乙'));
  await page.clock.fastForward(200);
  await expect(page.locator('.ui-transient-status')).toHaveCount(1);
  await expect(page.locator('.ui-transient-status:not([inert])')).toHaveText('保存乙');
  await page.clock.fastForward(2300);
  await expect(page.locator('.ui-transient-status[inert]')).toHaveCount(1);
  await page.clock.fastForward(200);
  await expect(page.getByTestId('completion')).toHaveCount(0);
});

test('Undo exit isolates input immediately, restores focus and never clears a newer receipt', async () => {
  await page.evaluate(()=>window.mount('undo'));
  await page.getByRole('button',{name:'移除甲',exact:true}).click();
  await page.getByTestId('draft-undo').focus();
  await page.clock.fastForward(6000);
  const closed=await page.getByTestId('draft-undo-toast').evaluate(node=>{
    node.querySelector('button').click();
    return {inert:node.inert,hidden:node.getAttribute('aria-hidden'),duration:getComputedStyle(node).transitionDuration,calls:window.undoCalls.length};
  });
  assert.deepEqual(closed,{inert:true,hidden:'true',duration:'0.13s',calls:0});
  await page.clock.fastForward(32);
  await expect(page.getByRole('button',{name:'移除甲',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'移除乙',exact:true}).click();
  await page.clock.fastForward(200);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(1);
  await expect(page.getByTestId('draft-undo-toast')).toContainText('已移除 乙');
  await page.clock.fastForward(5800);
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('data-open','false');
  await page.getByRole('button',{name:'移除乙',exact:true}).click();
  await page.clock.fastForward(130);
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('data-open','true');
  await page.evaluate(()=>document.body.dataset.reduceMotion='true');
  await page.clock.fastForward(5870);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCSS('transition-duration','0.15s');
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('data-open','false');
  await page.clock.fastForward(149);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(1);
  await page.clock.fastForward(1);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
});

test('an old async Undo completion cannot close another owner receipt or steal its focus', async () => {
  await page.evaluate(()=>{delete document.body.dataset.reduceMotion;window.mount('undo');window.deferUndo=true;});
  await page.getByRole('button',{name:'移除甲',exact:true}).click();
  await page.getByTestId('draft-undo').click();
  await expect(page.getByTestId('draft-undo')).toHaveAttribute('aria-busy','true');
  await page.getByRole('button',{name:'移除乙',exact:true}).click();
  await expect(page.getByRole('button',{name:'移除乙',exact:true})).toBeFocused();
  await page.evaluate(async()=>{window.undoRequests[0]();await Promise.resolve();await Promise.resolve();});
  await page.clock.fastForward(32);
  await expect(page.getByTestId('draft-undo-toast')).toContainText('已移除 乙');
  await expect(page.getByTestId('draft-undo-toast')).toHaveAttribute('data-open','true');
  await expect(page.getByRole('button',{name:'移除乙',exact:true})).toBeFocused();
  assert.deepEqual(await page.evaluate(()=>window.undoCalls),['甲']);
  await page.evaluate(()=>window.deferUndo=false);
});

test('async Undo preserves a deliberate focus move while its original owner stays mounted', async () => {
  await page.evaluate(()=>{delete document.body.dataset.reduceMotion;window.mount('undo');window.deferUndo=true;});
  try {
    await page.getByRole('button',{name:'移除甲',exact:true}).click();
    await page.getByTestId('draft-undo').click();
    await expect(page.getByTestId('draft-undo')).toHaveAttribute('aria-busy','true');
    const input=page.getByLabel('撤销期间的其他输入');
    await input.fill('撤销等待时继续写作');
    await expect(input).toBeFocused();
    await page.evaluate(async()=>{window.undoRequests[0]();await Promise.resolve();await Promise.resolve();});
    await page.clock.fastForward(200);
    await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
    await expect(page.locator('section[aria-label="撤销操作"] output')).toHaveText('');
    await expect(input).toBeFocused();await expect(input).toHaveValue('撤销等待时继续写作');
    assert.deepEqual(await page.evaluate(()=>window.undoCalls),['甲']);
  } finally {await page.evaluate(()=>window.deferUndo=false);}
});

test('unmounting an async Undo owner removes its notice and ignores the late completion for focus', async () => {
  await page.evaluate(()=>{delete document.body.dataset.reduceMotion;window.mount('undo-owner');});
  await page.getByRole('button',{name:'移除临时项目',exact:true}).click();
  await page.getByTestId('draft-undo').click();
  await expect(page.getByTestId('draft-undo')).toHaveAttribute('aria-busy','true');
  await page.evaluate(()=>window.detachUndoOwner());
  await expect(page.getByTestId('pending-undo-owner')).toHaveCount(0);
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
  const input=page.getByLabel('保留区域输入');
  await input.fill('owner 卸载后继续编辑');
  await page.evaluate(async()=>{window.ownerUndoRequests[0]();await Promise.resolve();await Promise.resolve();});
  await page.clock.fastForward(200);
  await expect(page.getByTestId('owner-restore-count')).toHaveText('1');
  await expect(page.getByTestId('draft-undo-toast')).toHaveCount(0);
  await expect(input).toBeFocused();await expect(input).toHaveValue('owner 卸载后继续编辑');
});
