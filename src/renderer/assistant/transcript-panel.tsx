import {DesktopIcon} from '../shared/DesktopIcon';
import type {OpenResearchArtifact, ReadResearchGateContext} from '../artifacts/artifact-interactions';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import * as motion from 'motion/react-m';
import {ChevronDown} from 'reicon-react/icons/ChevronDown';
import {Loader} from 'reicon-react/icons/Loader';
import {IconTransition} from '../shared/IconTransition';
import { Virtuoso, type SizeFunction, type VirtuosoHandle } from 'react-virtuoso';
import type { ChatResumeDecision } from '../../shared/types';
import { getMotionVariants } from '../shared/motion';
import { useEffectiveReducedMotion } from '../shared/motion-preference';
import type { ChatTranscriptMessage } from './transcript';
import { ChatMessageRow } from './blocks/message-row';
import {MessageDisclosureProvider, retainDisclosureState, type MessageDisclosure} from './blocks/disclosure-state';

/**
 * Transcript panel (T4.3), ported from `chat/chat-transcript-panel.tsx`.
 *
 * `react-virtuoso` is kept because gate 6 requires 500 messages to stay smooth, and
 * the two subtle pieces of that are kept verbatim:
 *
 *   1. **`firstItemIndex` bookkeeping** (`useTranscriptFirstItemIndex` + the two key-diff
 *      helpers). Virtuoso needs a *stable* index space, but this transcript both prepends
 *      history and trims its tail. Adding the two revisions is what keeps scroll position
 *      from jumping when either happens. Highly unequal prepended rows also restore the
 *      visible message after Virtuoso replaces its initial height estimates.
 *   2. **Initial window** (`buildTranscriptVirtuosoWindow`): a reopened thread starts at
 *      the last item instead of animating from the top.
 *
 * Changed back: the 「滚动到最新」 button is again `motion`'s `AnimatePresence` + a fade with a
 * 4px rise. P1 replaced it with a conditional element plus a CSS transition because motion's
 * layout projection cost ~385 KB of eager JS against a 900 KB self-imposed ceiling; the real
 * budget in `check-renderer-chunks.mjs` is 1.7 MB and the app builds at 918 KB, so that trade
 * was for a constraint that no longer binds. It was also a behavioural compromise: fading out
 * with CSS means keeping the button mounted, which leaves an invisible 28px hit target over
 * the transcript. `AnimatePresence` removes it from the DOM once the exit finishes.
 */

export type ChatTranscriptPanelProps = {
  threadId: string | null;
  messages: ChatTranscriptMessage[];
  prependRevision: number;
  trimRevision: number;
  windowEpoch: number;
  tailTrimmed: boolean;
  hasMoreBefore: boolean;
  loadingOlder: boolean;
  loadingLatest?: boolean;
  /** Successful composer submissions explicitly return to the current output. */
  jumpToLatestRequest?: number;
  loadOlder(): Promise<void>;
  onJumpToLatest(): Promise<void>;
  onOpenArtifact: OpenResearchArtifact;
  onReadGateContext: ReadResearchGateContext;
  onApprovalDecision?: (approvalId: string, decisions: ChatResumeDecision[]) => void;
  approvalPending?: boolean;
  activeApprovalIds?: ReadonlySet<string>;
};

export type TranscriptVirtuosoWindow = {
  firstItemIndex: number;
  initialTopMostItemIndex?: number;
};

// Virtuoso 4.18 rounds each row to whole pixels. Keep subpixels so replacing
// preceding rows with padding preserves their height and the reading position.
const measureTranscriptItem: SizeFunction = (element, field) => {
  // ROC-005: Virtuoso needs the fractional size synchronously, before the next observer delivery.
  const size = element.getBoundingClientRect()[field === 'offsetHeight' ? 'height' : 'width'];
  const zoom = element.parentElement?.currentCSSZoom ?? 1;
  return zoom === 1 ? size : Math.round(size / zoom * 64) / 64;
};

function readTranscriptAnchor(scroller: HTMLElement, messages: readonly ChatTranscriptMessage[]): {key: string; offset: number} | null {
  // startReached can precede the DOM's move from the old tail to index zero.
  if (scroller.scrollTop <= 4) {
    const head = messages[0];
    return head === undefined ? null : {key: head.key, offset: scroller.scrollTop};
  }
  // ROC-005: Capture the scrolled viewport edge immediately before prepending history.
  const viewport = scroller.getBoundingClientRect();
  for (const row of scroller.querySelectorAll<HTMLElement>('[data-item-index]')) {
    // ROC-005: Observer sizes omit the visible row's offset from that edge.
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
    const message = messages[Number(row.dataset.index)];
    return message === undefined ? null : {key: message.key, offset: viewport.top - rect.top};
  }
  return null;
}

export function buildTranscriptVirtuosoWindow(input: {
  firstItemIndex: number;
  messageCount: number;
}): TranscriptVirtuosoWindow {
  if (input.messageCount === 0) {
    return { firstItemIndex: input.firstItemIndex };
  }
  return {
    firstItemIndex: input.firstItemIndex,
    initialTopMostItemIndex: input.firstItemIndex + input.messageCount - 1
  };
}

export function ChatTranscriptPanel({
  threadId,
  messages,
  prependRevision,
  trimRevision,
  windowEpoch,
  tailTrimmed,
  hasMoreBefore,
  loadingOlder,
  loadingLatest = false,
  jumpToLatestRequest = 0,
  loadOlder,
  onJumpToLatest,
  onApprovalDecision,
  approvalPending = false,
  activeApprovalIds,
  onOpenArtifact,
  onReadGateContext
}: ChatTranscriptPanelProps): React.JSX.Element {
  const virtuosoRef = useRef<VirtuosoHandle | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const manualScrollPending = useRef(false);
  const manualScrollTimer = useRef<number | null>(null);
  const [followOutput, setFollowOutput] = useState(true);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const initialFollowPending = useRef(true);
  const initialFollowMessageCount = useRef<number | null>(messages.length === 0 ? null : messages.length);
  const virtualIndex = useTranscriptFirstItemIndex({
    threadId,
    messageCount: messages.length,
    messageKeys: messages.map((message) => message.key),
    prependRevision,
    trimRevision,
    windowEpoch
  });
  const previousThreadIdRef = useRef<string | null>(threadId);
  const previousEpochRef = useRef(windowEpoch);
  const previousJumpRequest = useRef({threadId, windowEpoch, request: jumpToLatestRequest});
  const submissionJumpPending = useRef(false);
  const prependAnchor = useRef<{
    threadId: string | null; windowEpoch: number; revision: number; key: string; offset: number;
  } | null>(null);
  const latestResizeFollow = useRef<{
    threadId: string | null; windowEpoch: number; prependRevision: number; trimRevision: number;
  } | null>(null);
  const disclosure = useRef({threadId, windowEpoch, messages: new Map<string, MessageDisclosure>()});
  if (disclosure.current.threadId !== threadId || disclosure.current.windowEpoch !== windowEpoch) {
    disclosure.current = {threadId, windowEpoch, messages: new Map()};
  }
  retainDisclosureState(disclosure.current.messages, messages);
  const initialWindowRef = useRef<TranscriptVirtuosoWindow>(
    buildTranscriptVirtuosoWindow({ firstItemIndex: virtualIndex, messageCount: messages.length })
  );

  // A new thread (or a re-windowed history) recomputes where to start.
  if (previousThreadIdRef.current !== threadId || previousEpochRef.current !== windowEpoch) {
    previousThreadIdRef.current = threadId;
    previousEpochRef.current = windowEpoch;
    initialFollowPending.current = true;
    initialFollowMessageCount.current = messages.length === 0 ? null : messages.length;
    manualScrollPending.current = false;
    prependAnchor.current = null;
    setFollowOutput(true);
    setIsAtBottom(true);
    initialWindowRef.current = buildTranscriptVirtuosoWindow({
      firstItemIndex: virtualIndex,
      messageCount: messages.length
    });
  }

  // A tall initial message can grow after Virtuoso's first measurement. Re-apply the
  // initial end alignment after layout settles so the next live approval remains visible.
  useEffect(() => {
    if (!initialFollowPending.current || messages.length === 0) return;
    if (initialFollowMessageCount.current === null) {
      initialFollowMessageCount.current = messages.length;
    } else if (initialFollowMessageCount.current !== messages.length) {
      // A prepend, trim, or live append owns its own Virtuoso scroll behavior.
      initialFollowPending.current = false;
      return;
    }
    let settleFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      settleFrame = window.requestAnimationFrame(() => {
        if (!initialFollowPending.current) return;
        virtuosoRef.current?.scrollToIndex({index: 'LAST', align: 'end', behavior: 'auto'});
        initialFollowPending.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (settleFrame !== 0) window.cancelAnimationFrame(settleFrame);
    };
  }, [messages.length, threadId, windowEpoch]);

  const handleScrollBottomClick = useCallback((): void => {
    if (loadingLatest) return;
    manualScrollPending.current = false;
    prependAnchor.current = null;
    latestResizeFollow.current = {threadId, windowEpoch, prependRevision, trimRevision};
    setFollowOutput(true);
    if (tailTrimmed) {
      void onJumpToLatest();
      return;
    }
    virtuosoRef.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
  }, [loadingLatest, onJumpToLatest, prependRevision, tailTrimmed, threadId, trimRevision, windowEpoch]);

  useEffect(() => {
    const previous = previousJumpRequest.current;
    previousJumpRequest.current = {threadId, windowEpoch, request: jumpToLatestRequest};
    if (previous.threadId !== threadId || previous.windowEpoch !== windowEpoch) {
      submissionJumpPending.current = false;
    } else if (previous.request !== jumpToLatestRequest) {
      submissionJumpPending.current = true;
    }
    if (!submissionJumpPending.current) return;
    // The composer and the new transcript window can change in separate commits.
    // Let Virtuoso measure both before resolving LAST; a changed window restarts
    // this alignment, and native input can cancel it before it takes control.
    let settleFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      settleFrame = window.requestAnimationFrame(() => {
        if (!submissionJumpPending.current) return;
        submissionJumpPending.current = false;
        handleScrollBottomClick();
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (settleFrame !== 0) window.cancelAnimationFrame(settleFrame);
    };
  }, [handleScrollBottomClick, jumpToLatestRequest, messages.length, threadId, windowEpoch]);

  // A tall retained row makes Virtuoso overestimate newly prepended short rows.
  // Resolve the original visible message after that estimate is applied; index
  // scrolling then retries against actual measurements instead of clamping to LAST.
  useEffect(() => {
    const anchor = prependAnchor.current;
    if (anchor === null || anchor.threadId !== threadId || anchor.windowEpoch !== windowEpoch) return;
    if (anchor.revision === prependRevision) {
      if (!loadingOlder) prependAnchor.current = null;
      return;
    }
    const index = messages.findIndex(message => message.key === anchor.key);
    if (index === -1) { prependAnchor.current = null; return; }
    let settleFrame = 0;
    const firstFrame = window.requestAnimationFrame(() => {
      settleFrame = window.requestAnimationFrame(() => {
        if (prependAnchor.current !== anchor) return;
        setFollowOutput(false);
        virtuosoRef.current?.scrollToIndex({index, align: 'start', offset: anchor.offset, behavior: 'auto'});
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (settleFrame !== 0) window.cancelAnimationFrame(settleFrame);
    };
  }, [loadingOlder, messages, prependRevision, threadId, windowEpoch]);

  const setScrollerRef = useCallback((scroller: HTMLElement | Window | null): void => {
    scrollerRef.current = scroller instanceof HTMLElement ? scroller : null;
  }, []);

  const handleTotalListHeightChanged = useCallback((): void => {
    // Lazy Markdown can resize prepended rows after the initial compensation.
    // Keep the reading anchor until native input or an explicit latest jump
    // takes ownership, just as latest following survives late measurements.
    const anchor = prependAnchor.current;
    if (anchor !== null && anchor.threadId === threadId && anchor.windowEpoch === windowEpoch
      && anchor.revision !== prependRevision) {
      const index = messages.findIndex(message => message.key === anchor.key);
      if (index !== -1) {
        virtuosoRef.current?.scrollToIndex({index, align: 'start', offset: anchor.offset, behavior: 'auto'});
        return;
      }
    }
    // Lazy Markdown can resize a turn after Virtuoso's short follow-output
    // measurement window. Extend an explicit latest jump only within its owned
    // window; prepends and retention trims keep Virtuoso's history anchor.
    const owner = latestResizeFollow.current;
    if (!followOutput || manualScrollPending.current || tailTrimmed || owner === null
      || owner.threadId !== threadId || owner.windowEpoch !== windowEpoch
      || owner.prependRevision !== prependRevision || owner.trimRevision !== trimRevision) return;
    virtuosoRef.current?.scrollToIndex({index: 'LAST', align: 'end', behavior: 'auto'});
  }, [followOutput, messages, prependRevision, tailTrimmed, threadId, trimRevision, windowEpoch]);

  useEffect(() => () => {
    if (manualScrollTimer.current !== null) window.clearTimeout(manualScrollTimer.current);
  }, []);

  function preserveManualViewport(scroller: HTMLElement): void {
    // Virtuoso 4.18 cancels a previous index retry when a new index target is
    // issued. A same-position smooth target completes synchronously, leaving
    // no new retry to compete with the browser's subsequent native scrolling.
    // Its scroll adapter rounds up: normalize only for this synchronous cancel,
    // then restore subpixels before paint. Never round each native scroll event.
    const top = scroller.scrollTop;
    const integerTop = Math.max(0, Math.floor(top));
    if (integerTop !== top) scroller.scrollTop = integerTop;
    try {
      virtuosoRef.current?.scrollToIndex({index: 0, align: 'start', behavior: 'smooth', offset: integerTop});
    } finally {
      if (integerTop !== top) scroller.scrollTop = top;
    }
    if (manualScrollTimer.current !== null) window.clearTimeout(manualScrollTimer.current);
    // Clicking or pressing a key may leave the viewport at the bottom. Resume
    // following after that input settles; actual bottom recovery is immediate.
    manualScrollTimer.current = window.setTimeout(() => {
      if (manualScrollPending.current && prependAnchor.current === null && scrollerRef.current === scroller
        && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 4) {
        setFollowOutput(true);
      }
      manualScrollPending.current = false;
      manualScrollTimer.current = null;
    }, 200);
  }

  function requestManualScroll(): void {
    prependAnchor.current = null;
    initialFollowPending.current = false;
    submissionJumpPending.current = false;
    manualScrollPending.current = true;
    setFollowOutput(false);
    if (scrollerRef.current !== null) preserveManualViewport(scrollerRef.current);
  }

  return (
    <div className="relative min-h-0 flex-1" data-testid="assistant-transcript-host"
      onWheelCapture={requestManualScroll} onPointerDownCapture={requestManualScroll}
      onKeyDownCapture={event => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) requestManualScroll();
      }}>
      <Virtuoso
        key={`${threadId === null ? 'none' : threadId}:${windowEpoch}:${messages.length === 0 ? 'empty' : 'loaded'}`}
        ref={virtuosoRef}
        scrollerRef={setScrollerRef}
        className="h-full ui-scroll-region"
        data-testid="assistant-transcript"
        data-message-count={messages.length}
        data-prepend-revision={prependRevision}
        data-first-item-index={virtualIndex}
        data-has-more-before={hasMoreBefore}
        data-loading-older={loadingOlder}
        style={{ height: '100%' }}
        alignToBottom
        data={messages}
        firstItemIndex={virtualIndex}
        // A last message can exceed the viewport; start at its end so live output follows.
        initialTopMostItemIndex={initialWindowRef.current.initialTopMostItemIndex === undefined
          ? undefined
          : {index: initialWindowRef.current.initialTopMostItemIndex, align: 'end'}}
        computeItemKey={(_index, message) => message.key}
        itemSize={measureTranscriptItem}
        increaseViewportBy={240}
        // Only native input suspends following, not transient resize notices
        // while Virtuoso measures a retained history window.
        followOutput={followOutput ? 'auto' : false}
        totalListHeightChanged={handleTotalListHeightChanged}
        onScrollCapture={event => {
          const scroller = event.currentTarget;
          // A paused scrollbar drag can resume without another pointerdown.
          // Bottom recovery outlives the short measurement-retry handoff.
          if (!followOutput && prependAnchor.current === null
            && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 4) {
            manualScrollPending.current = false;
            setFollowOutput(true);
          }
        }}
        atBottomStateChange={setIsAtBottom}
        itemContent={(_index, message) => (
          <MessageDisclosureProvider state={disclosure.current.messages.get(message.key)!}>
            <ChatMessageRow message={message} onOpenArtifact={onOpenArtifact} onReadGateContext={onReadGateContext}
              onApprovalDecision={onApprovalDecision} approvalPending={approvalPending} activeApprovalIds={activeApprovalIds} />
          </MessageDisclosureProvider>
        )}
        startReached={() => {
          if (hasMoreBefore && !loadingOlder) {
            const scroller = scrollerRef.current;
            if (!followOutput && scroller !== null) {
              const anchor = readTranscriptAnchor(scroller, messages);
              if (anchor !== null) prependAnchor.current = {threadId, windowEpoch, revision: prependRevision, ...anchor};
            }
            void loadOlder();
          }
        }}
      />
      <AnimatePresence>
        {isAtBottom && !tailTrimmed ? null : (
          <ScrollToLatest loading={loadingLatest} onClick={handleScrollBottomClick} />
        )}
      </AnimatePresence>
    </div>
  );
}

function ScrollToLatest({loading, onClick}: {loading: boolean; onClick(): void}): React.JSX.Element {
  const present = useIsPresent();
  const reduced = useEffectiveReducedMotion();
  return (
    <motion.button
      type="button"
      aria-label={loading ? '正在读取最新记录' : '滚动到最新'}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      inert={!present}
      aria-hidden={!present || undefined}
      data-testid="assistant-scroll-bottom"
      onClick={present && !loading ? onClick : undefined}
      variants={getMotionVariants('popover', reduced)}
      transformTemplate={reduced ? () => 'none' : undefined}
      initial="initial" animate="animate" exit="exit"
      className="ui-press absolute bottom-2 left-1/2 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full border-[0.5px] border-line-default bg-surface-raised text-ink-muted shadow-[var(--shadow-popover)] hover:text-ink-primary active:bg-[var(--overlay-active)]"
    >
      <IconTransition identity={loading ? 'loading' : 'latest'}>
        {loading ? <DesktopIcon glyph={Loader} className="motion-safe:animate-spin"/> : <DesktopIcon glyph={ChevronDown}/>}
      </IconTransition>
    </motion.button>
  );
}

export function countLeadingKeysAdded(previous: readonly string[], next: readonly string[]): number {
  const firstPrevious = previous[0];
  if (firstPrevious === undefined) {
    return 0;
  }
  const index = next.indexOf(firstPrevious);
  return index === -1 ? 0 : index;
}

export function countLeadingKeysRemoved(previous: readonly string[], next: readonly string[]): number {
  if (previous.length === 0) {
    return 0;
  }
  const nextKeys = new Set(next);
  let removed = 0;
  for (const key of previous) {
    if (nextKeys.has(key)) {
      break;
    }
    removed += 1;
  }
  return removed;
}

/**
 * Keeps Virtuoso's index space stable across prepends and tail trims.
 *
 * Both directions matter: prepending older history shifts everything up (subtract the
 * keys that appeared at the front), trimming the tail removes keys from the end without
 * changing the front (add the keys that disappeared). Getting either wrong makes the
 * viewport jump when the user is reading.
 */
export function useTranscriptFirstItemIndex(input: {
  threadId: string | null;
  messageCount: number;
  messageKeys: readonly string[];
  prependRevision: number;
  trimRevision: number;
  windowEpoch: number;
}): number {
  const state = useRef({
    threadId: input.threadId,
    index: 1_000_000,
    messageCount: input.messageCount,
    messageKeys: input.messageKeys,
    prependRevision: input.prependRevision,
    trimRevision: input.trimRevision,
    windowEpoch: input.windowEpoch
  });
  if (state.current.threadId !== input.threadId || state.current.windowEpoch !== input.windowEpoch) {
    state.current = {
      threadId: input.threadId,
      index: 1_000_000,
      messageCount: input.messageCount,
      messageKeys: input.messageKeys,
      prependRevision: input.prependRevision,
      trimRevision: input.trimRevision,
      windowEpoch: input.windowEpoch
    };
  } else {
    if (state.current.trimRevision !== input.trimRevision) {
      state.current.index += countLeadingKeysRemoved(state.current.messageKeys, input.messageKeys);
      state.current.trimRevision = input.trimRevision;
    }
    if (state.current.prependRevision !== input.prependRevision) {
      state.current.index -= countLeadingKeysAdded(state.current.messageKeys, input.messageKeys);
      state.current.prependRevision = input.prependRevision;
    }
    state.current.messageCount = input.messageCount;
    state.current.messageKeys = input.messageKeys;
  }
  return state.current.index;
}
