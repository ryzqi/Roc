import { memo, useLayoutEffect, useRef } from 'react';
import { Block, type BlockProps } from 'streamdown';

/**
 * Streamdown still splits and repairs the document. Only its unambiguous, single
 * plain paragraph skips the second inline parse; all Markdown uses its own Block.
 * Keep this allowlist narrow: punctuation can become syntax with the next token.
 */
function isPlainParagraph(text: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,;!?%+=\-…，。！？；：、\u00a0]*$/u.test(text)
    && !/^\d+[.](?:\s|$)/u.test(text)
    && !/www\./iu.test(text);
}

export const StreamingBlock = memo(function StreamingBlock(props: BlockProps): React.JSX.Element {
  if (props.dir !== undefined || props.animatePlugin != null || props.shouldNormalizeHtmlIndentation
    || !isPlainParagraph(props.content)) {
    return <Block {...props} />;
  }
  // CommonMark drops trailing ASCII spaces, but preserves NBSP and other content.
  return <AppendingParagraph text={props.content.replace(/ +$/u, '')} />;
});

/**
 * This leaf owns its text node. Appending only the suffix lets Chromium retain
 * the already laid-out lines and keeps native selections in the unchanged prefix.
 * Rich Markdown still goes through Streamdown; replacements use the full text.
 */
function AppendingParagraph({ text }: { text: string }): React.JSX.Element {
  const paragraph = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const element = paragraph.current;
    if (element === null) return;
    const node = element.firstChild;
    if (node instanceof Text) {
      const previous = node.data;
      if (text === previous) return;
      if (text.startsWith(previous)) node.appendData(text.slice(previous.length));
      else node.data = text;
    } else {
      element.replaceChildren(document.createTextNode(text));
    }
  }, [text]);
  return <p ref={paragraph} />;
}
