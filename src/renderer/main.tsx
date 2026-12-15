import React from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion } from 'motion/react';
import { App } from './App';
import { installWindowLeaveGuard } from './app/window-leave';
import { MotionPreferenceProvider } from './shared/motion-preference';
import './styles/index.css';

function reportRendererError(kind: 'error' | 'unhandled_rejection', error: unknown, line?: number, column?: number): void {
  const errorName = error instanceof Error ? error.name : undefined;
  const name = errorName === 'Error' || errorName === 'TypeError' || errorName === 'RangeError' ||
    errorName === 'ReferenceError' || errorName === 'SyntaxError' ? errorName : 'Other';
  void window.roc?.app?.reportRendererError?.({ kind, name, line, column }).catch(() => {});
}

window.addEventListener('error', event => reportRendererError('error', event.error, event.lineno, event.colno));
window.addEventListener('unhandledrejection', event => reportRendererError('unhandled_rejection', event.reason));

// Load animation and layout features after the first React commit. Keep the loader
// stable across renders; domMax preserves the shared tab indicator's layoutId.
const loadMotionFeatures = () => import('./shared/motion-features').then((module) => module.default);

const rootElement = document.getElementById('root');
if (rootElement === null) {
  throw new Error('Renderer root element is missing.');
}

if (typeof window.roc?.window?.onLeave === "function") installWindowLeaveGuard(window.roc.window);

createRoot(rootElement).render(
  <React.StrictMode>
    <MotionPreferenceProvider>
      <LazyMotion features={loadMotionFeatures} strict>
        <App />
      </LazyMotion>
    </MotionPreferenceProvider>
  </React.StrictMode>
);
