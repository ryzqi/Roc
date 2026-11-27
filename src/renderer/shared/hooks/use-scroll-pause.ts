import {useCallback, type RefCallback} from 'react';
import './scroll-pause.css';

/** Pause row hover decoration while the native scroller moves; focus stays live. */
export function useScrollPause<T extends HTMLElement>(): RefCallback<T> {
  return useCallback((element: T | null) => {
    if (element === null) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const scroll = (): void => {
      element.dataset.scrolling = 'true';
      clearTimeout(timeout);
      timeout = setTimeout(() => {delete element.dataset.scrolling;}, 120);
    };
    element.addEventListener('scroll', scroll, {passive: true, capture: true});
    return () => {
      clearTimeout(timeout);
      element.removeEventListener('scroll', scroll, true);
      delete element.dataset.scrolling;
    };
  }, []);
}
