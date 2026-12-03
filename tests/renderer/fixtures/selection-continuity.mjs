export const selectionContinuityScript = `
import React, {StrictMode, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {SelectionIndicator} from './src/renderer/shared/SelectionIndicator';
import {SegmentedControl} from './src/renderer/shared/SegmentedControl';
import {MotionPreferenceProvider} from './src/renderer/shared/motion-preference';
import {WorkspaceCanvas} from './src/renderer/canvas/WorkspaceCanvas';
import {AppNavigation} from './src/renderer/shell/AppNavigation';

const originalAnimate = Element.prototype.animate;
window.holdSelection = true;
window.selectionAnimations = [];
Element.prototype.animate = function(frames, options) {
  const animation = originalAnimate.call(this, frames, options);
  if (this instanceof HTMLElement && this.dataset.selectionId) {
    window.selectionAnimations.push(animation);
    if (window.holdSelection) {animation.pause(); animation.currentTime = 0;}
  }
  return animation;
};
window.rect = element => {
  const {left, top, width, height} = element.getBoundingClientRect();
  return {left, top, width, height};
};
window.finishSelection = () => {for (const animation of window.selectionAnimations) if (animation.playState !== 'idle') animation.finish();};
const root = createRoot(document.getElementById('root'));
let mount = 0;
const choices = [{value:'overview',label:'概览'}, {value:'records',label:'研究资料与执行记录'}, {value:'settings',label:'设置'}];
function DuplicateGroup({name}) {
  const [value, setValue] = useState(0);
  return <div role="group" aria-label={name} className="duplicate-group">
    {[0,1].map(index => <button key={index} type="button" aria-pressed={value===index}
      className="relative isolate rounded-control px-3 py-2" onClick={() => setValue(index)}>
      {value===index ? <SelectionIndicator layoutId="reused-reader-id" testId={name+'-indicator'}
        className="inset-0 -z-10 rounded-[inherit] bg-[var(--overlay-active)]"/> : null}{name} {index+1}
    </button>)}
  </div>;
}
function Harness() {
  const [value, setValue] = useState('overview');
  const [subview, setSubview] = useState(null);
  const [mode, setMode] = useState('overview');
  const [visible, setVisible] = useState(true);
  window.selectNow = next => flushSync(() => setValue(next));
  window.toggleSelection = next => flushSync(() => setVisible(next));
  return <MotionPreferenceProvider><header className="fixture-titlebar drag-region">Roc</header>
    <main className="fixture-workspace">
      <aside className="fixture-rail"><AppNavigation view={mode} onNavigate={setMode}/></aside>
      <section className="fixture-content">
        <div className="fixture-scroll" data-testid="selection-scroll">
          <div className="fixture-options" data-testid="selection-split">
            {visible ? <SegmentedControl ariaLabel="研究设置" value={value} options={choices}
              onChange={setValue} testId="continuity"/> : null}
          </div>
        </div>
        <div className="fixture-canvas"><WorkspaceCanvas activeTab="overview" subview={subview}
          onTabChange={next => setSubview(next==='overview'?null:next)}><p className="p-4">项目正文</p></WorkspaceCanvas></div>
        <DuplicateGroup name="left"/><DuplicateGroup name="right"/>
        <textarea aria-label="草稿" defaultValue="保留编辑器焦点和内容"/>
      </section>
    </main></MotionPreferenceProvider>;
}
window.mountSelection = () => {
  window.finishSelection();
  flushSync(() => root.render(null));
  window.selectionAnimations = [];
  window.holdSelection = true;
  document.documentElement.removeAttribute('data-reduced-motion');
  flushSync(() => root.render(<StrictMode><Harness key={++mount}/></StrictMode>));
};
window.unmountSelection = () => flushSync(() => root.render(null));
`;

export const selectionContinuityStyle = `
html,body{margin:0;overflow:hidden;background:var(--surface-base);color:var(--ink-primary)}
.fixture-titlebar{height:40px;padding-left:84px;display:flex;align-items:center;background:var(--surface-rail)}
.fixture-workspace{display:flex;gap:24px;padding:24px}
.fixture-rail{width:44px;flex:none}
.fixture-content{display:grid;gap:24px;min-width:0;width:100%}
.fixture-scroll{width:100%;overflow-x:auto;padding:4px}
.fixture-options{width:100%;min-width:500px}
.fixture-options .ui-segmented{display:flex;width:100%}
.fixture-canvas{height:160px}
.duplicate-group{display:flex;gap:4px}
textarea{min-height:76px;border:.5px solid var(--border-default);border-radius:var(--r-control);padding:12px}
@media(max-width:950px){.fixture-workspace{gap:16px;padding:16px}.fixture-options{min-width:600px}}
`;
