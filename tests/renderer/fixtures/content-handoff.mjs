export const contentHandoffScript = String.raw`
import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {LazyMotion, MotionConfig, domMax} from 'motion/react';
import {ReaderInspector} from './src/renderer/literature/ReaderInspector';
import {LazyBoundary, retryableLazy, useLazyPreload} from './src/renderer/shell/LazyBoundary';
import {useViewSelected} from './src/renderer/shared/view-activity';
import './src/renderer/literature/reading.css';

const root = createRoot(document.getElementById('root'));
const nativeStart = document.startViewTransition?.bind(document);
window.nativeAvailable = typeof nativeStart === 'function';
window.holdTransitions = false;
window.transitions = [];
function observeTransition(update) {
  const entry = {asyncUpdate: false, finished: false};
  window.transitions.push(entry);
  const transition = nativeStart(() => {
    const result = update();
    entry.asyncUpdate = result instanceof Promise;
    return result;
  });
  transition.ready.then(() => {
    const region = [...document.querySelectorAll('[style]')].find(element => element.style.viewTransitionName.startsWith('roc-content-'));
    const name = region?.style.viewTransitionName;
    const animations = document.getAnimations().filter(animation => animation.animationName?.startsWith('roc-content-'));
    if (window.holdTransitions) animations.forEach(animation => {
      animation.pause(); animation.currentTime = Number(animation.effect.getTiming().duration) / 2;
    });
    entry.ready = {name, rootName: document.documentElement.style.viewTransitionName,
      groupAnimation: getComputedStyle(document.documentElement, '::view-transition-group('+name+')').animationName,
      oldAnimation: getComputedStyle(document.documentElement, '::view-transition-old('+name+')').animationName,
      newAnimation: getComputedStyle(document.documentElement, '::view-transition-new('+name+')').animationName,
      pointerEvents: getComputedStyle(document.documentElement, '::view-transition').pointerEvents,
      oldOpacity: Number(getComputedStyle(document.documentElement, '::view-transition-old('+name+')').opacity),
      newOpacity: Number(getComputedStyle(document.documentElement, '::view-transition-new('+name+')').opacity),
      animations: animations.map(animation => ({name: animation.animationName,
        duration: animation.effect.getTiming().duration, frames: animation.effect.getKeyframes().map(frame => ({opacity: frame.opacity, transform: frame.transform}))}))};
  }, error => {entry.skipped = error.name;});
  transition.finished.then(() => {entry.finished = true;}, error => {entry.finished = true; entry.error = error.message;});
  return transition;
}
window.enableNative = value => {document.startViewTransition = value ? observeTransition : undefined;};
window.enableNative(true);
window.finishAnimations = () => {for (const animation of document.getAnimations()) {try {animation.finish();} catch {animation.cancel();}}};

let session = 0;
function Content({name}) {
  const active = useViewSelected();
  const [draft, setDraft] = useState('original '+name);
  useEffect(() => {
    window.mounts[name] = (window.mounts[name] ?? 0) + 1;
    return () => {window.unmounts[name] = (window.unmounts[name] ?? 0) + 1;};
  }, []);
  return <section data-testid={name+'-content'} data-active={active}>
    <label>{name+' draft'}<input value={draft} onChange={event => setDraft(event.target.value)} data-testid={name+'-draft'}/></label>
    <button type="button">{name+' action'}</button><p>{name+' saved content'}</p>
  </section>;
}
function pendingModule(name, nested) {
  return retryableLazy(() => new Promise((resolve, reject) => {
    window.loads[name] = (window.loads[name] ?? 0) + 1;
    window.resolveModule[name] = () => resolve({
      default: nested ? () => <><Content name={name}/><LazyBoundary fallback={<p role="status">Nested pending</p>}><nested.Component/></LazyBoundary></> : () => <Content name={name}/>,
      ...(nested?.prepare ? {preload: attempt => nested.Component.preload(attempt)} : {})
    });
    window.rejectModule[name] = () => reject(new Error('Synthetic '+name+' load failure'));
  }));
}
function Harness({options}) {
  const [activeTab, setTab] = useState('notes');
  const [open, setOpen] = useState(true);
  const [locked, setLocked] = useState(false);
  const [scope, setScope] = useState('first');
  const preload = useLazyPreload();
  const [modules] = useState(() => {
    const Child = pendingModule('child');
    return {network: pendingModule('network', options.nested ? {Component: Child, prepare: !options.omitNested} : null),
      resources: pendingModule('resources')};
  });
  window.setOpen = value => flushSync(() => setOpen(value));
  window.setLocked = value => flushSync(() => setLocked(value));
  window.setScope = value => flushSync(() => setScope(value));
  window.selectedTab = activeTab;
  const Network = modules.network, Resources = modules.resources;
  return <div style={{position:'relative',height:520,width:360}}>
    <ReaderInspector open={open} activeTab={activeTab} scopeKey={scope} locked={locked}
      onTabChange={setTab} onClose={() => setOpen(false)}
      prepareTab={tab => preload(modules[tab] ? [modules[tab]] : [])}
      tabs={[
        {id:'notes',label:'Notes',content:<Content name="notes"/>},
        {id:'evidence',label:'Evidence',content:<Content name="evidence"/>},
        {id:'network',label:'Network',content:activeTab==='network'?<LazyBoundary fallback={<p role="status">Network pending</p>}><Network/></LazyBoundary>:null},
        {id:'resources',label:'Resources',content:activeTab==='resources'?<LazyBoundary fallback={<p role="status">Resources pending</p>}><Resources/></LazyBoundary>:null}
      ]}/>
  </div>;
}
window.mountHandoff = (options={}) => {
  window.finishAnimations();
  flushSync(() => root.render(null));
  window.loads = {}; window.mounts = {}; window.unmounts = {};
  window.resolveModule = {}; window.rejectModule = {}; window.transitions = [];
  window.holdTransitions = true;
  document.documentElement.removeAttribute('data-reduced-motion');
  flushSync(() => root.render(<MotionConfig reducedMotion="user"><LazyMotion features={domMax} strict>
    <Harness key={++session} options={options}/>
  </LazyMotion></MotionConfig>));
};
window.unmountHandoff = () => flushSync(() => root.render(null));
`;
