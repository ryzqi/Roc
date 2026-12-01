import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Streamdown } from 'streamdown';
import { markdownComponents } from './markdown-components';
import { MarkdownView } from './markdown-view';
import { StreamingBlock } from './streaming-paragraph';
import './streaming-markdown.css';

/**
 * Streaming Markdown (T4.4), ported from `chat/streaming-markdown-view.tsx`.
 *
 * While a run is producing tokens, `Streamdown` renders incomplete Markdown without
 * flickering between half-parsed states; once the block settles it hands over to
 * `MarkdownView`, which is also used for history. The compatibility gate records
 * parser and scroll-anchor differences, so keep this split until they are resolved.
 *
 * The streaming renderer remains behind the transcript's lazy boundary. See
 * `tests/renderer/markdown-renderers.test.mjs` before changing the settled parser.
 */
export type StreamingMarkdownViewProps = {
  text: string;
  isStreaming: boolean;
};

export const StreamingMarkdownView = memo(
  function StreamingMarkdownView({ text, isStreaming }: StreamingMarkdownViewProps): React.JSX.Element {
    const frameText = useFrameText(text, isStreaming);
    if (!isStreaming) {
      return <MarkdownView text={text} />;
    }

    return (
      <div className="roc-prose" data-testid="assistant-streaming-markdown">
        <Streamdown className="assistant-streaming-blocks space-y-(--roc-prose-paragraph-spacing)" animated={false} components={markdownComponents} BlockComponent={StreamingBlock} isAnimating={isStreaming}>
          {frameText}
        </Streamdown>
      </div>
    );
  },
  (prev, next) => prev.text === next.text && prev.isStreaming === next.isStreaming
);

/**
 * Streamdown 2.8 already incrementally parses its tail and memoizes settled blocks.
 * Keep that parser: definitions, HTML and ambiguous list/fence boundaries require
 * its document-wide fallback. Coalesce only presentation updates, never receipts.
 */
function useFrameText(text: string, streaming: boolean): string {
  const [frameText, setFrameText] = useState(text);
  const latest = useRef(text);
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => {
    latest.current = text;
    if (!streaming) {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
      setFrameText(text);
      return;
    }
    if (frame.current === null && frameText !== text) {
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        setFrameText(latest.current);
      });
    }
  }, [text, streaming, frameText]);
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  // Completion and replacement are authoritative, even while a frame is queued.
  return !streaming || !text.startsWith(frameText) ? text : frameText;
}
