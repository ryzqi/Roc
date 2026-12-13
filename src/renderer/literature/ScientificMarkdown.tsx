import {isValidElement, memo, useLayoutEffect, useMemo, useRef} from 'react';
import Markdown, {type Components} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import katex from 'katex';
import {MarkdownLink} from '../assistant/blocks/markdown-link';
import 'katex/dist/katex.min.css';
import './scientific-markdown.css';

const remarkPlugins = [remarkGfm, remarkMath];
const components: Components = {
  // remark-math owns syntax; all visible formulas use the app's supported
  // KaTeX instance and matching CSS, including fenced math blocks.
  code: ({children, className}) => {
    if (!className?.split(/\s+/u).includes('language-math')) return <code className={className}>{children}</code>;
    const text = String(children).replace(/\n$/u, '');
    const displayMode = !className.split(/\s+/u).includes('math-inline');
    return <ScientificMath text={text} displayMode={displayMode}/>;
  },
  pre: ({children}) => {
    if (isValidElement<{className?: string}>(children) && children.props.className?.split(/\s+/u).includes('language-math')) return children;
    return <pre>{children}</pre>;
  },
  a: MarkdownLink,
  // Reading a note must not fetch arbitrary remote tracking images.
  img: ({alt}: {alt?: string}) => <span className="text-ink-muted">{alt || '图片'}</span>
};

function ScientificMath({text, displayMode}: {text: string; displayMode: boolean}): React.JSX.Element {
  const target = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (target.current) katex.render(text, target.current, {displayMode, trust: false, strict: 'ignore', throwOnError: false, maxExpand: 1000});
  }, [text, displayMode]);
  return <span ref={target}/>;
}

/** Safe, shared scientific prose. Raw HTML stays inert; math retains its source on error. */
const ScientificMarkdown = memo(function ScientificMarkdown({text, className = ''}: {
  text: string;
  className?: string;
}): React.JSX.Element {
  return <div className={`roc-prose scientific-markdown ${className}`}>
    <Markdown remarkPlugins={remarkPlugins} components={components} skipHtml>
      {text}
    </Markdown>
  </div>;
});

export default ScientificMarkdown;

/** Formula drafts update before insertion; incomplete input is recoverable. */
export function FormulaPreview({text, displayMode = false}: {text: string; displayMode?: boolean}): React.JSX.Element {
  const rendered = useMemo(() => {
    if (!text.trim()) return null;
    try {
      return {html: katex.renderToString(text, {
        displayMode, trust: false, strict: 'ignore', throwOnError: true, maxExpand: 1000
      }), error: false};
    } catch {
      return {html: null, error: true};
    }
  }, [text, displayMode]);
  return <div className="reading-formula-preview" data-testid="notes-formula-preview" aria-label="公式实时预览">
    {rendered === null ? <span className="text-ink-muted">输入 LaTeX 后预览</span> : rendered.error ?
      <span className="text-ink-muted">公式尚未完整，继续输入即可更新预览。</span> :
      <div dangerouslySetInnerHTML={{__html: rendered.html!}}/>}
  </div>;
}
