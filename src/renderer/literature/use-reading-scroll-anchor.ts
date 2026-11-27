import {useLayoutEffect, useRef, type RefObject} from 'react';

function visibleTextRange(scroller: HTMLElement, top: number): Range | null {
  // Inspect source text directly: an open tool popover may cover hit-testing coordinates.
  const nodes = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node !== null; node = nodes.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (length === 0 || !node.textContent?.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (range.getBoundingClientRect().bottom < top) continue;
    let start = 0, end = length - 1;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      range.setStart(node, middle); range.setEnd(node, middle + 1);
      if (range.getBoundingClientRect().bottom < top) start = middle + 1;
      else end = middle;
    }
    range.setStart(node, start); range.setEnd(node, start + 1);
    return range;
  }
  return null;
}

/** Preserve the visible source text when a comparison pane changes its wrapping. */
export function useReadingScrollAnchor(root: RefObject<HTMLElement | null>): (change: () => void) => void {
  const pending = useRef<{scroller: HTMLElement; range: Range | null; element: HTMLElement | null; top: number; scrollTop: number} | null>(null);
  const retained = useRef<typeof pending.current>(null);
  useLayoutEffect(() => {
    const anchor = pending.current;
    pending.current = null;
    if (anchor === null || !anchor.scroller.isConnected) return;
    const currentTop = anchor.range?.getBoundingClientRect().top ?? anchor.element?.getBoundingClientRect().top;
    anchor.scroller.scrollTop = currentTop === undefined ? anchor.scrollTop : anchor.scrollTop + currentTop - anchor.top;
    retained.current = {...anchor, scrollTop: anchor.scroller.scrollTop,
      top: anchor.range?.getBoundingClientRect().top ?? anchor.element?.getBoundingClientRect().top ?? anchor.top};
  });
  return change => {
    const scroller = root.current?.querySelector<HTMLElement>('[data-testid="reader-content-area"]');
    if (scroller !== null && scroller !== undefined && !scroller.hidden) {
      const bounds = scroller.getBoundingClientRect();
      // Reuse the exact source character on a reverse transition until the user
      // scrolls. A newly wrapped line can start before that character; capturing
      // its first character again would move the source by a line when closing.
      const previous = retained.current;
      const previousTop = previous?.range?.getBoundingClientRect().top;
      const unchanged = previous?.scroller === scroller && previous.range?.startContainer.isConnected &&
        Math.abs(previous.scrollTop - scroller.scrollTop) < 1 && previousTop !== undefined && Math.abs(previous.top - previousTop) < 1;
      const range = unchanged ? previous.range : visibleTextRange(scroller, bounds.top + 16);
      const element = range !== null ? null : Array.from(scroller.querySelectorAll<HTMLElement>('[data-block-id]'))
        .find(block => block.getBoundingClientRect().bottom > bounds.top) ?? null;
      pending.current = {scroller, range, element, top: range?.getBoundingClientRect().top ?? element?.getBoundingClientRect().top ?? bounds.top,
        scrollTop: scroller.scrollTop};
    }
    change();
  };
}
