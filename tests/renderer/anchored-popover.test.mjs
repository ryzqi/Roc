import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import electronPath from 'electron';
import {_electron, expect} from './fixtures/electron.mjs';
import tailwindcss from '@tailwindcss/vite';
import {buildViteRenderer} from './fixtures/build-vite-renderer.mjs';

let directory, app, page, audit;
const errors = [];
const capture = process.env.ROC_POPOVER_CAPTURE;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-anchored-popover-'));
  if (capture) await mkdir(capture, {recursive: true});
  audit = await readFile('scripts/ui-audit/clip-audit.js', 'utf8');
  await buildViteRenderer({
    directory, plugins: [tailwindcss()],
    style: 'html,body,#root{height:100%;margin:0}body{background:var(--surface-app);color:var(--ink-primary)}button,select{padding:8px}',
    script: `
      import React,{useState,useRef,useId} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {LazyMotion,MotionConfig,domAnimation} from 'motion/react';
      import {AnchoredPopover} from './src/renderer/shell/AnchoredPopover';
      import {TechnicalDetails} from './src/renderer/shared/TechnicalDetails';
      import {ViewActivity} from './src/renderer/shared/view-activity';
      import {ModalShell} from './src/renderer/shell/ModalShell';
      import {useOverlayBehavior} from './src/renderer/shell/use-overlay-behavior';
      import {hasOpenDialog,topOverlayId} from './src/renderer/shell/overlay-stack';
      import './src/renderer/styles/index.css';

      window.anchoredAnimations=[];window.freezeAnchored=false;
      const nativeAnimate=Element.prototype.animate;
      Element.prototype.animate=function(frames,options){
        const animation=nativeAnimate.call(this,frames,options);
        if(this.matches('.anchored-popover-frame,.anchored-popover-surface,[role="menuitem"],[role="option"]')){
          window.anchoredAnimations.push({element:this,animation});
          if(window.freezeAnchored){animation.pause();animation.currentTime=0;}
        }
        return animation;
      };
      window.rect=element=>{const {left,top,width,height}=element.getBoundingClientRect();return {left,top,width,height};};
      window.finishAnchored=()=>{for(const {animation} of window.anchoredAnimations){if(animation.playState!=='idle')animation.finish();}};

      function Filter({prefix}) {
        const [open,setOpen]=useState(false);
        const [label,setLabel]=useState('筛选');
        if(prefix==='popover') {
          window.closeFilterSynchronously=()=>flushSync(()=>setOpen(false));
          window.setFilterSynchronously=value=>flushSync(()=>setOpen(value));
          window.chooseFilterSynchronously=()=>flushSync(()=>{setLabel('已选择较长筛选名称');setOpen(false);});
        }
        return <AnchoredPopover open={open} onOpenChange={setOpen} label="筛选"
          testId={prefix+'-filter'} renderTrigger={props=><button {...props} data-testid={prefix+'-trigger'}>{label}</button>}>
          <div style={{display:'flex',flexDirection:'column',gap:8,minWidth:180}}>
            <label><input data-testid={prefix+'-checkbox'} type="checkbox"/> 已归档</label>
            <select aria-label="来源" data-testid={prefix+'-select'}><option>全部来源</option><option>DOI</option></select>
            <button data-testid={prefix+'-apply'}>应用</button>
          </div>
        </AnchoredPopover>;
      }
      function Harness() {
        const [menu,setMenu]=useState(false),[point,setPoint]=useState({x:100,y:100}),[count,setCount]=useState(3);
        const [flexOpen,setFlexOpen]=useState(false);
        const [ambient,setAmbient]=useState(false),[modal,setModal]=useState(false);
        const [technicalSelected,setTechnicalSelected]=useState(true);
        const panel=useRef(null),row=useRef(null),id=useId();
        useOverlayBehavior({open:ambient,panelRef:panel,overlayId:id,layer:'ambient',inertBackground:false,modal:false,
          onRequestClose:()=>setAmbient(false),canClose:()=>true});
        window.openAt=(x,y)=>{setPoint({x,y});setMenu(true);};window.closeMenu=()=>setMenu(false);
        window.setMenuSynchronously=value=>flushSync(()=>setMenu(value));
        window.setPointSynchronously=point=>flushSync(()=>setPoint(point));
        window.setAmbient=setAmbient;window.setMenuCount=setCount;window.openModal=()=>setModal(true);
        window.hasOpenDialog=hasOpenDialog;window.topOverlayId=topOverlayId;
        window.selectTechnical=setTechnicalSelected;
        return <>
          <main ref={panel} data-testid="popover-frame" data-ambient={ambient}
            style={{width:240,height:440,overflow:'hidden',padding:32}}>
            <div data-testid="popover-toolbar" style={{display:'flex',height:40,alignItems:'center',gap:8}}>
              <button data-testid="popover-before">前项</button><Filter prefix="popover"/>
              <button data-testid="popover-after" onClick={()=>window.outerClicks++}>后项</button>
            </div>
            <div data-testid="popover-track" style={{height:300,overflow:'auto',scrollbarGutter:'stable'}}>
              <div style={{height:900,paddingTop:160}}><button ref={row} data-testid="popover-row">文献</button></div>
            </div>
            <button data-testid="popover-open-modal" onClick={()=>setModal(true)}>设置</button>
            <AnchoredPopover open={flexOpen} onOpenChange={setFlexOpen} label="可滚动模型" role="listbox"
              testId="popover-flex" className="flex flex-col p-0 w-[260px] h-[200px]"
              renderTrigger={props=><button {...props} data-testid="popover-flex-trigger">模型</button>}>
              <div data-testid="popover-flex-header" className="shrink-0 h-8">模型列表</div>
              <div data-testid="popover-flex-items" className="min-h-0 flex-1 overflow-y-auto">
                {Array.from({length:60},(_,index)=><button role="option" key={index} className="block w-full h-8 truncate">
                  {index===0?'长模型名称与完整说明'.repeat(8):'模型 '+index}</button>)}
              </div>
              <div data-testid="popover-flex-footer" className="shrink-0 h-8">提供商状态</div>
            </AnchoredPopover>
            <div hidden={!technicalSelected}><ViewActivity active={technicalSelected}>
              <TechnicalDetails testId="technical-trigger"><button data-testid="technical-action">复制校验信息</button></TechnicalDetails>
            </ViewActivity></div>
            <AnchoredPopover open={menu} onOpenChange={setMenu} label="文献操作" role="menu"
              anchor={point} returnFocusRef={row} testId="popover-menu">
              <div style={{display:'flex',flexDirection:'column',minWidth:160}}>
                {Array.from({length:count},(_,index)=><button key={index} role="menuitem" disabled={index===1}
                  data-testid={'popover-menu-'+index}>{index===0?'打开':index===1?'暂不可用':'归档 '+index}</button>)}
              </div>
            </AnchoredPopover>
          </main>
          <ModalShell open={modal} title="设置" onClose={()=>setModal(false)} testId="popover-modal">
            <Filter prefix="modal"/><button data-testid="modal-after">保存</button>
            <TechnicalDetails label="完整原始记录" testId="modal-details">
              <pre style={{width:560,maxWidth:'100%',whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{'source='.repeat(200)}</pre>
            </TechnicalDetails>
          </ModalShell>
        </>;
      }
      const root=createRoot(document.getElementById('root'));let key=0;
      window.withSynchronousCommit=flushSync;
      window.mount=()=>{window.outerClicks=0;window.freezeAnchored=false;window.anchoredAnimations=[];flushSync(()=>root.render(<MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict><Harness key={++key}/></LazyMotion>
      </MotionConfig>));};
      window.mount();
    `
  });
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(join(directory, 'data'))});
    app.whenReady().then(()=>new BrowserWindow({show:true,width:700,height:550})
      .loadFile(${JSON.stringify(join(directory, 'index.html'))}));`);
  app = await _electron.launch({executablePath: electronPath, args: [join(directory, 'main.cjs')]});
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => typeof window.mount === 'function');
});

after(async () => {
  try {
    await app?.close();
  } finally {
    if (directory) await rm(directory, {recursive: true, force: true});
  }
  assert.deepEqual(errors, []);
});

async function mount() {
  await page.evaluate(() => window.mount());
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
}

async function openFilter(prefix = 'popover') {
  await page.getByTestId(`${prefix}-trigger`).click();
  await expect(page.getByTestId(`${prefix}-filter`)).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId(`${prefix}-checkbox`)).toBeFocused();
}

test('technical details release their portal and Escape ownership when the retained view becomes hidden', async () => {
  await mount();
  await page.evaluate(() => window.setAmbient(true));
  await page.getByTestId('technical-trigger').click();
  await expect(page.getByTestId('technical-action')).toBeFocused();
  await page.evaluate(() => {
    window.withSynchronousCommit(() => window.selectTechnical(false));
    document.querySelector('[data-testid="popover-after"]').focus();
  });
  await expect(page.getByTestId('technical-action')).toBeHidden();
  await expect(page.getByTestId('popover-after')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-frame')).toHaveAttribute('data-ambient', 'false');
  await page.evaluate(() => window.selectTechnical(true));
  await expect(page.getByTestId('technical-trigger')).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('technical-trigger').click();
  await expect(page.getByTestId('technical-action')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('technical-trigger')).toBeFocused();
});

test('filter focus waits for positioning without changing the list or background access', async () => {
  await mount();
  await page.getByTestId('popover-track').evaluate(element => element.scrollTop = 120);
  const measure = () => page.evaluate(() => Object.fromEntries(['frame', 'toolbar', 'track', 'row'].map(name => {
    const element = document.querySelector(`[data-testid="popover-${name}"]`);
    const rect = element.getBoundingClientRect();
    return [name, {x: rect.x, y: rect.y, width: rect.width, height: rect.height, scrollTop: element.scrollTop}];
  })));
  const before = await measure();
  await openFilter();
  if (capture) await page.screenshot({path: join(capture, 'popover-filter-light.png')});
  await expect(page.getByTestId('popover-filter')).toHaveCSS('position', 'fixed');
  assert.equal(await page.getByTestId('popover-filter').evaluate(element => element.closest('#root')), null);
  assert.deepEqual(await measure(), before);
  assert.equal(await page.evaluate(() => document.getElementById('root').getAttribute('aria-hidden')), null);
  assert.equal(await page.evaluate(() => window.hasOpenDialog()), false);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-trigger')).toBeFocused();
  assert.deepEqual(await measure(), before);
});

test('trigger toggle and outside actions close once and preserve the chosen focus', async () => {
  await mount();
  await openFilter();
  await page.getByTestId('popover-trigger').click();
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await expect(page.getByTestId('popover-trigger')).toBeFocused();
  await openFilter();
  await page.getByTestId('popover-after').click();
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await expect(page.getByTestId('popover-after')).toBeFocused();
  assert.equal(await page.evaluate(() => window.outerClicks), 1);
});

test('Escape and trigger close can reopen the retained portal before its exit finishes', async () => {
  for (const close of ['Escape', 'trigger']) {
    await mount();
    await page.getByTestId('popover-trigger').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('popover-checkbox')).toBeFocused();
    const retained = await page.evaluate(close => {
      const trigger = document.querySelector('[data-testid="popover-trigger"]');
      const surface = document.querySelector('[data-testid="popover-filter"]');
      window.withSynchronousCommit(() => {
        if (close === 'Escape') {
          document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
        } else {
          trigger.click();
        }
      });
      const retained = surface === document.querySelector('[data-testid="popover-filter"]') && surface.inert;
      trigger.focus({preventScroll: true});
      trigger.click();
      return retained;
    }, close);
    assert.equal(retained, true, `${close} must retain the exit portal for this regression`);
    await expect(page.getByTestId('popover-filter')).toBeVisible();
    await expect(page.getByTestId('popover-filter')).toHaveAttribute('data-state', 'open');
    await expect(page.getByTestId('popover-checkbox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('popover-trigger')).toBeFocused();
  }
});

test('portal Tab and Shift+Tab follow the trigger position in the document', async () => {
  await mount();
  await openFilter();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('popover-select')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('popover-apply')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('popover-after')).toBeFocused();
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await openFilter();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('popover-trigger')).toBeFocused();
});

test('closing content immediately stops interaction and rapid toggles settle correctly', async () => {
  await mount();
  await openFilter();
  const closing = await page.evaluate(() => {
    window.closeFilterSynchronously();
    const element = document.querySelector('[data-testid="popover-filter"]');
    return {inert: element.inert, hidden: element.getAttribute('aria-hidden'), pointerEvents: getComputedStyle(element).pointerEvents};
  });
  assert.deepEqual(closing, {inert: true, hidden: 'true', pointerEvents: 'none'});
  await expect(page.getByTestId('popover-trigger')).toBeFocused();
  await page.getByTestId('popover-after').click();
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await expect(page.getByTestId('popover-after')).toBeFocused();
  for (let index = 0; index < 9; index++) await page.getByTestId('popover-trigger').click();
  await expect(page.getByTestId('popover-filter')).toBeVisible();
  await expect(page.getByTestId('popover-filter')).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('popover-checkbox')).toBeFocused();
  await expect(page.getByTestId('popover-filter').locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
});

test('coordinate menu arrows skip disabled items and Escape returns without scrolling', async () => {
  await mount();
  await page.getByTestId('popover-row').focus();
  const scroll = await page.getByTestId('popover-track').evaluate(element => element.scrollTop);
  await page.evaluate(() => window.openAt(360, 240));
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('popover-menu-2')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByTestId('popover-menu-2')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-row')).toBeFocused();
  assert.equal(await page.getByTestId('popover-track').evaluate(element => element.scrollTop), scroll);
});

test('coordinate menus retain their complete shadows at every viewport corner', async () => {
  await mount();
  for (const width of [700, 380]) {
    await app.evaluate(({BrowserWindow}, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 518), width);
    const viewport = await page.evaluate(() => ({width: innerWidth, height: innerHeight}));
    for (const theme of ['light', 'dark']) for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right']) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      await page.getByTestId('popover-row').focus();
      const x = corner.endsWith('left') ? 0 : viewport.width - 1;
      const y = corner.startsWith('top') ? 0 : viewport.height - 1;
      await page.evaluate(({x, y}) => window.openAt(x, y), {x, y});
      await expect(page.getByTestId('popover-menu')).toHaveAttribute('data-state', 'open');
      await expect(page.getByTestId('popover-menu').locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
      await page.getByTestId('popover-menu').hover();
      if (capture && width === 380 && corner === 'bottom-right') {
        await page.screenshot({path: join(capture, `popover-menu-${theme}-380.png`)});
      }
      const result = await page.evaluate(source => (0, eval)(source)({viewport: true}), audit);
      assert.equal(result.cut, 0, JSON.stringify({width, theme, corner, result}));
      assert.equal(result.hidden, 0, JSON.stringify({width, theme, corner, result}));
      await page.evaluate(() => window.closeMenu());
      await expect(page.getByTestId('popover-menu')).toHaveCount(0);
    }
  }
});

test('long menus scroll within the viewport and reduced motion removes travel', async () => {
  await mount();
  await page.emulateMedia({reducedMotion: 'reduce'});
  try {
    await page.getByTestId('popover-row').focus();
    await page.evaluate(() => {window.setMenuCount(80); window.openAt(379, 517);});
    await expect(page.getByTestId('popover-menu')).toHaveAttribute('data-state', 'open');
    const bounds = await page.getByTestId('popover-menu').evaluate(element => {
      const surface = element.querySelector('.anchored-popover-surface');
      const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--shadow-popover-gutter'));
      const rect = element.getBoundingClientRect();
      return {height: rect.height, maxHeight: innerHeight - 2 * gutter, overflow: surface.scrollHeight > surface.clientHeight};
    });
    assert.ok(bounds.height <= bounds.maxHeight + 1, JSON.stringify(bounds));
    assert.equal(bounds.overflow, true);
    await expect(page.getByTestId('popover-menu').locator('.anchored-popover-surface')).toHaveCSS('transform', 'none');
  } finally {
    await page.emulateMedia({reducedMotion: 'no-preference'});
  }
});

test('ambient drawer delegates Tab to its portaled child and one Escape closes only the child', async () => {
  await mount();
  await page.evaluate(() => window.setAmbient(true));
  await openFilter();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('popover-select')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-trigger')).toBeFocused();
  await expect(page.getByTestId('popover-frame')).toHaveAttribute('data-ambient', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-frame')).toHaveAttribute('data-ambient', 'false');
});

test('wide modal disclosures keep their complete shadows inside the parent panel', async () => {
  await mount();
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900));
  await page.getByTestId('popover-open-modal').click();
  await expect(page.getByTestId('popover-modal-panel')).toHaveCSS('transform', 'none');
  const trigger = page.getByTestId('modal-details');
  await trigger.click();
  const disclosure = page.locator('[id="' + await trigger.getAttribute('aria-controls') + '"]');
  await expect(disclosure).toHaveAttribute('data-state', 'open');
  await expect(disclosure.locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
  const bounds = await disclosure.evaluate(element => {
    const panel = document.querySelector('[data-testid="popover-modal-panel"]').getBoundingClientRect();
    const surface = element.getBoundingClientRect();
    const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--shadow-popover-gutter'));
    return {left: surface.left - panel.left, right: panel.right - surface.right,
      top: surface.top - panel.top, bottom: panel.bottom - surface.bottom, gutter};
  });
  for (const side of ['left', 'right', 'top', 'bottom']) {
    assert.ok(bounds[side] >= bounds.gutter - 1, JSON.stringify(bounds));
  }
  const result = await page.evaluate(`(${audit})({root:'body',viewport:true})`);
  assert.equal(result.cut, 0, JSON.stringify(result.issues));
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('popover-modal')).toBeVisible();
});

test('modal child owns Tab and Escape while its parent keeps background modality', async () => {
  await mount();
  await page.getByTestId('popover-open-modal').click();
  await openFilter('modal');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('modal-select')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('modal-trigger')).toBeFocused();
  await expect(page.getByTestId('modal-filter')).toHaveCount(0);
  await expect(page.getByTestId('popover-modal')).toBeVisible();
  assert.equal(await page.evaluate(() => document.getElementById('root').getAttribute('aria-hidden')), 'true');
  assert.equal(await page.evaluate(() => window.hasOpenDialog()), true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-modal')).toHaveCount(0);
  await expect(page.getByTestId('popover-open-modal')).toBeFocused();
  assert.equal(await page.evaluate(() => document.getElementById('root').getAttribute('aria-hidden')), null);
});

test('a later modal still hides the background when a non-modal filter was already open', async () => {
  await mount();
  await openFilter();
  await page.evaluate(() => window.openModal());
  await expect(page.getByTestId('popover-modal')).toBeVisible();
  assert.equal(await page.evaluate(() => document.getElementById('root').getAttribute('aria-hidden')), 'true');
  assert.equal(await page.evaluate(() => window.hasOpenDialog()), true);
});

test('composition Escape leaves the floating surface open until composition ends', async () => {
  await mount();
  await openFilter();
  await page.getByTestId('popover-checkbox').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true})));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-filter')).not.toHaveAttribute('aria-hidden', 'true');
  await page.getByTestId('popover-checkbox').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true})));
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
});

const nearRect = (actual, expected, tolerance = .6) => {
  for (const key of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(actual[key] - expected[key]) < tolerance, `${key}: ${actual[key]} != ${expected[key]}`);
  }
};
const freeze = () => page.evaluate(() => {window.freezeAnchored = true;});
const seek = time => page.evaluate(time => {
  for (const {animation} of window.anchoredAnimations) if (animation.playState !== 'idle') animation.currentTime = time;
}, time);
const finish = () => page.evaluate(() => window.finishAnchored());
const frame = () => page.getByTestId('popover-filter').locator('.anchored-popover-frame');
const surface = () => page.getByTestId('popover-filter').locator('.anchored-popover-surface');

test('opaque frame grows from the real trigger while content and hit areas retain final coordinates', async () => {
  await mount();
  await freeze();
  const trigger = await page.getByTestId('popover-trigger').evaluate(element => window.rect(element));
  await openFilter();
  const geometry = await frame().evaluate(element => {
    const surface = element.nextElementSibling, checkbox = surface.querySelector('input');
    const animation = element.getAnimations()[0];
    const rect = checkbox.getBoundingClientRect();
    window.originalFrame = element;
    return {frame: window.rect(element), surface: window.rect(surface), checkbox: window.rect(checkbox),
      transform: getComputedStyle(surface).transform, opacity: getComputedStyle(element).opacity,
      background: getComputedStyle(element).backgroundColor, duration: animation.effect.getTiming().duration,
      hit: document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === checkbox,
      frameKeys: animation.effect.getKeyframes().flatMap(keyframe => Object.keys(keyframe))};
  });
  nearRect(geometry.frame, trigger);
  assert.equal(geometry.transform, 'none');
  assert.equal(geometry.opacity, '1');
  assert.ok(!geometry.background.endsWith(', 0)') && geometry.background !== 'transparent', geometry.background);
  assert.equal(geometry.duration, 280);
  assert.equal(geometry.hit, true);
  for (const key of ['width', 'height', 'top', 'margin', 'left']) assert.equal(geometry.frameKeys.includes(key), false);
  await seek(139);
  await expect(surface()).toHaveCSS('opacity', '0');
  nearRect(await page.getByTestId('popover-checkbox').evaluate(element => window.rect(element)), geometry.checkbox);
  if (capture) await page.screenshot({path: join(capture, 'popover-source-growth-midpoint-2x.png')});
  await seek(280);
  nearRect(await frame().evaluate(element => window.rect(element)), geometry.surface);
  await finish();
  await expect(frame()).toHaveCSS('transform', 'none');
  await expect(surface()).toHaveCSS('mask-image', 'none');
  assert.equal(await frame().evaluate(element => element === window.originalFrame), true);
  nearRect(await surface().evaluate(element => window.rect(element)), geometry.surface);
});

test('mid-animation close and reopen inherit the same frame and current opacity', async () => {
  await mount();
  await freeze();
  await openFilter();
  await seek(170);
  const reversal = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="popover-filter"]');
    const frame = root.querySelector('.anchored-popover-frame'), surface = root.querySelector('.anchored-popover-surface');
    const previous = frame.getAnimations()[0], before = window.rect(frame), opacity = getComputedStyle(surface).opacity;
    window.setFilterSynchronously(false);
    const close = {rect: window.rect(frame), opacity: getComputedStyle(surface).opacity,
      duration: frame.getAnimations()[0].effect.getTiming().duration, inert: root.inert};
    frame.getAnimations()[0].currentTime = 64;
    for (const animation of surface.getAnimations()) animation.currentTime = 64;
    const middle = window.rect(frame), middleOpacity = getComputedStyle(surface).opacity;
    window.setFilterSynchronously(true);
    return {before, opacity, close, middle, middleOpacity, reopened: window.rect(frame),
      reopenedOpacity: getComputedStyle(surface).opacity,
      same: frame === document.querySelector('[data-testid="popover-filter"] .anchored-popover-frame'),
      previousState: previous.playState};
  });
  nearRect(reversal.close.rect, reversal.before);
  assert.equal(reversal.close.opacity, reversal.opacity);
  nearRect(reversal.reopened, reversal.middle);
  assert.equal(reversal.reopenedOpacity, reversal.middleOpacity);
  assert.equal(reversal.same, true);
  assert.equal(reversal.previousState, 'idle');
  assert.equal(reversal.close.duration, 280);
  assert.equal(reversal.close.inert, true);
  await finish();
  await expect(surface()).toHaveCSS('opacity', '1');
  await expect(page.getByTestId('popover-checkbox')).toBeFocused();
});

test('selection that widens its trigger keeps the closing frame until it reaches the updated source', async () => {
  await mount();
  await freeze();
  await openFilter();
  await finish();
  const closing = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="popover-filter"]');
    const frame = root.querySelector('.anchored-popover-frame');
    const before = window.rect(frame);
    window.chooseFilterSynchronously();
    const first = window.rect(frame), transform = root.style.transform;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return {before, first, after: window.rect(frame), opacity: getComputedStyle(frame).opacity,
      animations: frame.getAnimations().length, unchangedPosition: root.style.transform === transform,
      trigger: window.rect(document.querySelector('[data-testid="popover-trigger"]'))};
  });
  nearRect(closing.first, closing.before);
  nearRect(closing.after, closing.before);
  assert.equal(closing.opacity, '1');
  assert.equal(closing.animations, 1);
  assert.equal(closing.unchangedPosition, true);
  await seek(280);
  nearRect(await frame().evaluate(element => window.rect(element)), closing.trigger);
  await finish();
});

test('pending coordinate updates cannot shift an exit and reopening at a new point inherits its viewport frame', async () => {
  await mount();
  await freeze();
  await page.evaluate(() => window.openAt(300, 260));
  const menu = page.getByTestId('popover-menu');
  await expect(menu).toHaveAttribute('data-state', 'open');
  await seek(170);
  const closing = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="popover-menu"]');
    const frame = root.querySelector('.anchored-popover-frame');
    const before = window.rect(frame), position = root.style.transform;
    window.setPointSynchronously({x: 560, y: 300});
    window.setMenuSynchronously(false);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return {before, after: window.rect(frame), position, exitPosition: root.style.transform,
      animations: frame.getAnimations().length, opacity: getComputedStyle(frame).opacity};
  });
  nearRect(closing.after, closing.before);
  assert.equal(closing.exitPosition, closing.position);
  assert.equal(closing.opacity, '1');
  assert.equal(closing.animations, 1);
  const reopening = await page.evaluate(async () => {
    const root = document.querySelector('[data-testid="popover-menu"]');
    const frame = root.querySelector('.anchored-popover-frame');
    frame.getAnimations()[0].currentTime = 60;
    const before = window.rect(frame);
    window.setMenuSynchronously(true);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return {before, after: window.rect(frame), position: root.style.transform,
      animations: frame.getAnimations().length};
  });
  nearRect(reopening.after, reopening.before);
  assert.notEqual(reopening.position, closing.position);
  assert.equal(reopening.animations, 1);
  await finish();
  nearRect(await menu.locator('.anchored-popover-frame').evaluate(element => window.rect(element)),
    await menu.locator('.anchored-popover-surface').evaluate(element => window.rect(element)));
});

test('coordinate source, 25ms visible-item stagger and keyboard 224ms retain menu order', async () => {
  await mount();
  await freeze();
  await page.getByTestId('popover-row').click();
  await page.evaluate(() => window.openAt(360, 240));
  await expect(page.getByTestId('popover-menu')).toHaveAttribute('data-state', 'open');
  const opening = await page.getByTestId('popover-menu').evaluate(element => {
    const frame = element.querySelector('.anchored-popover-frame');
    return {rect: window.rect(frame), delays: [...element.querySelectorAll('[role="menuitem"]')].map(item => ({
      delay: item.getAnimations()[0].effect.getTiming().delay,
      opacity: getComputedStyle(item).opacity,
      destinationOpacity: item.getAnimations()[0].effect.getKeyframes().at(-1).opacity
    }))};
  });
  nearRect(opening.rect, {left: 360, top: 240, width: 1, height: 1});
  assert.deepEqual(opening.delays.map(item => item.delay), [140, 165, 190]);
  assert.deepEqual(opening.delays.map(item => item.opacity), ['0', '0', '0']);
  await finish();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-menu')).toHaveCount(0);
  await page.getByTestId('popover-trigger').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('popover-filter')).toHaveAttribute('data-state', 'open');
  assert.equal(await frame().evaluate(element => element.getAnimations()[0].effect.getTiming().duration), 224);
  await finish();
});

test('live reduced motion removes geometry and uses 150ms opacity for both input types', async () => {
  await mount();
  await freeze();
  await openFilter();
  await seek(65);
  await page.emulateMedia({reducedMotion: 'reduce'});
  try {
    await expect(page.getByTestId('popover-filter')).toHaveAttribute('data-motion-reduced', 'true');
    const reduced = await frame().evaluate(element => ({transform: getComputedStyle(element).transform,
      effects: [...element.getAnimations(), ...element.nextElementSibling.getAnimations()].map(animation => ({
        duration: animation.effect.getTiming().duration, keys: animation.effect.getKeyframes().flatMap(keyframe => Object.keys(keyframe))
      }))}));
    assert.equal(reduced.transform, 'none');
    assert.ok(reduced.effects.length >= 2);
    assert.ok(reduced.effects.every(effect => effect.duration === 150 && !effect.keys.includes('transform')));
    await expect(surface()).toHaveCSS('mask-image', 'none');
    await finish();
    await page.keyboard.press('Escape');
    assert.equal(await frame().evaluate(element => element.getAnimations()[0].effect.getTiming().duration), 150);
    await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  } finally { await page.emulateMedia({reducedMotion: 'no-preference'}); }
});

test('window resize, split geometry and relevant scrolling settle without continuing motion', async () => {
  await mount();
  await freeze();
  await openFilter();
  await seek(70);
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(880, 640));
  await expect(frame()).toHaveCSS('transform', 'none');
  assert.equal(await frame().evaluate(element => element.getAnimations().length), 0);
  await page.evaluate(() => window.setFilterSynchronously(false));
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await openFilter();
  await page.getByTestId('popover-toolbar').evaluate(element => {element.style.width = '300px';});
  await expect(frame()).toHaveCSS('transform', 'none');
  await page.evaluate(() => window.setFilterSynchronously(false));
  await expect(page.getByTestId('popover-filter')).toHaveCount(0);
  await openFilter();
  await surface().evaluate(element => element.dispatchEvent(new Event('scroll')));
  await expect(frame()).toHaveCSS('transform', 'none');
  await expect(surface()).toHaveCSS('mask-image', 'none');
  nearRect(await frame().evaluate(element => window.rect(element)), await surface().evaluate(element => window.rect(element)));
  await page.evaluate(() => window.setFilterSynchronously(false));
  assert.equal(await frame().evaluate(element => element.getAnimations().length), 1);
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setContentSize(900, 660));
  await expect(frame()).toHaveCSS('opacity', '0');
  assert.equal(await frame().evaluate(element => element.getAnimations().length), 0);
});

test('composition and a handled arrow key leave the menu keyboard owner unchanged', async () => {
  await mount();
  await page.evaluate(() => window.openAt(360, 240));
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.getByTestId('popover-menu-0').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', {bubbles: true})));
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.getByTestId('popover-menu-0').evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', {bubbles: true})));
  await page.getByTestId('popover-menu-0').evaluate(element => {
    const stop = event => event.preventDefault();
    element.addEventListener('keydown', stop, {once: true});
    element.dispatchEvent(new KeyboardEvent('keydown', {key: 'End', bubbles: true, cancelable: true}));
  });
  await expect(page.getByTestId('popover-menu-0')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByTestId('popover-menu-2')).toBeFocused();
});

test('direct flex children retain their constrained scroller and empty content never replays geometry', async () => {
  await mount();
  await page.getByTestId('popover-flex-trigger').click();
  await expect(page.getByTestId('popover-flex')).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('popover-flex').locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
  const layout = await page.getByTestId('popover-flex').evaluate(root => {
    const surface = root.querySelector('.anchored-popover-surface');
    const header = document.querySelector('[data-testid="popover-flex-header"]');
    const items = document.querySelector('[data-testid="popover-flex-items"]');
    const footer = document.querySelector('[data-testid="popover-flex-footer"]');
    return {surface: window.rect(surface), header: window.rect(header), footer: window.rect(footer),
      direct: [header, items, footer].every(element => element.parentElement === surface),
      overflow: items.scrollHeight > items.clientHeight, scroller: window.rect(items),
      offscreenAnimations: items.lastElementChild.getAnimations().length};
  });
  assert.equal(layout.direct, true);
  assert.equal(layout.surface.height, 200);
  assert.equal(layout.header.height, 32);
  assert.equal(layout.footer.height, 32);
  assert.equal(layout.overflow, true);
  assert.equal(layout.offscreenAnimations, 0);
  assert.ok(layout.scroller.height < 200 && layout.scroller.height > 100);
  await page.keyboard.press('End');
  await expect(page.getByRole('option', {name: '模型 59', exact: true})).toBeFocused();
  await expect(page.getByTestId('popover-flex').locator('.anchored-popover-frame')).toHaveCSS('transform', 'none');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('popover-flex-trigger')).toBeFocused();
  await page.evaluate(() => {window.setMenuCount(0); window.openAt(400, 300);});
  await expect(page.getByTestId('popover-menu')).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('popover-menu').locator('.anchored-popover-surface')).toHaveCSS('opacity', '1');
  const empty = await page.getByTestId('popover-menu').evaluate(root => ({
    items: root.querySelectorAll('[role="menuitem"]').length,
    width: root.getBoundingClientRect().width,
    height: root.getBoundingClientRect().height
  }));
  assert.equal(empty.items, 0);
  assert.ok(empty.width > 0 && empty.height > 0);
});
