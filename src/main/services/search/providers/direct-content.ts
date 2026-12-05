import {Parser} from 'htmlparser2';
import {ReadTargetError} from '../errors/read-errors';

export const directOutputLimit = 2 * 1024 * 1024;
export type DirectContent = {content: string; warnings: string[]};

export function boundedDirectText(text: string): DirectContent {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength <= directOutputLimit) return {content: text.trim(), warnings: []};
  return {content: new TextDecoder().decode(bytes.subarray(0, directOutputLimit), {stream: true}).trim(),
    warnings: ['正文已在 2 MiB 输出上限处截断。']};
}

type HtmlNode = {tag: string; attrs: Record<string, string>; children: Array<HtmlNode | string>};
const skippedTags = new Set(['head', 'script', 'style', 'noscript', 'template', 'nav', 'footer', 'aside',
  'iframe', 'object', 'embed', 'svg', 'canvas', 'form', 'button', 'input', 'select', 'textarea']);
const blockTags = new Set(['article', 'main', 'section', 'div', 'p', 'ul', 'ol', 'blockquote', 'table',
  'tr', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'header', 'address']);

function safeLink(raw: string | undefined, base: string): string | null {
  if (!raw || raw.length > 8192) return null;
  try {
    const url = new URL(raw, base);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {return null;}
}

/** Bounded DOM construction; never execute scripts, resolve subresources, or trust a page's base tag. */
export function htmlToDirectContent(html: string, source: string, plainText: boolean, signal: AbortSignal): DirectContent {
  const root: HtmlNode = {tag: 'root', attrs: {}, children: []}, stack = [root];
  const main: HtmlNode[] = [], articles: HtmlNode[] = [], bodies: HtmlNode[] = [];
  let nodes = 0;
  const parser = new Parser({
    onopentag(tag, attrs) {
      signal.throwIfAborted();
      if (++nodes > 50_000 || stack.length >= 128) throw new ReadTargetError('content_too_complex');
      const node: HtmlNode = {tag, attrs: {href: attrs.href?.slice(0, 8192) ?? '', alt: attrs.alt?.slice(0, 8192) ?? ''}, children: []};
      // A preferred section must not reintroduce hidden/navigation content or duplicate nested sections.
      if (!stack.some(parent => skippedTags.has(parent.tag) || parent.tag === tag)) {
        if (tag === 'main') main.push(node);
        if (tag === 'article') articles.push(node);
        if (tag === 'body') bodies.push(node);
      }
      stack.at(-1)!.children.push(node); stack.push(node);
    },
    ontext(value) {
      if (++nodes > 50_000) throw new ReadTargetError('content_too_complex');
      stack.at(-1)!.children.push(value);
    },
    onclosetag() {if (stack.length > 1) stack.pop();}
  }, {decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true});
  parser.end(html);
  signal.throwIfAborted();
  const selected = main.length ? main : articles.length ? articles : bodies.length ? bodies : [root];
  const chunks: string[] = [];
  let outputBytes = 0, truncated = false;
  const write = (value: string) => {
    if (truncated) return;
    const bytes = Buffer.from(value, 'utf8'), remaining = directOutputLimit - outputBytes;
    if (bytes.byteLength > remaining) {
      chunks.push(new TextDecoder().decode(bytes.subarray(0, remaining), {stream: true}));
      truncated = true;
    } else {chunks.push(value); outputBytes += bytes.byteLength;}
  };
  const text = (value: string, pre: boolean) => {
    const normalized = pre ? value : value.replace(/\s+/gu, ' ');
    write(plainText || pre ? normalized : normalized.replace(/[\\`*_[\]<>]/gu, '\\$&'));
  };
  const visit = (node: HtmlNode | string, pre = false) => {
    if (truncated) return;
    signal.throwIfAborted();
    if (typeof node === 'string') {text(node, pre); return;}
    const {tag, attrs, children} = node;
    if (skippedTags.has(tag)) return;
    if (tag === 'br') {write('\n'); return;}
    if (tag === 'hr') {write(plainText ? '\n\n' : '\n\n---\n\n'); return;}
    if (tag === 'img') {if (attrs.alt) text(attrs.alt, false); return;}
    const heading = /^h[1-6]$/u.test(tag);
    const block = blockTags.has(tag) || heading || tag === 'pre' || tag === 'li';
    if (block) write('\n\n');
    if (heading && !plainText) write(`${'#'.repeat(Number(tag[1]))} `);
    if (tag === 'li' && !plainText) write('- ');
    if (tag === 'pre' && !plainText) write('```\n');
    const inlineCode = tag === 'code' && !pre;
    const delimiter = plainText ? '' : tag === 'strong' || tag === 'b' ? '**' : tag === 'em' || tag === 'i' ? '*' : inlineCode ? '`' : '';
    const href = tag === 'a' && !plainText ? safeLink(attrs.href, source) : null;
    if (href) write('[');
    if (delimiter) write(delimiter);
    for (const child of children) visit(child, pre || tag === 'pre');
    if (delimiter) write(delimiter);
    if (href) write(`](<${href}>)`);
    if (tag === 'pre' && !plainText) write('\n```');
    if (tag === 'td' || tag === 'th') write('\t');
    if (block) write('\n\n');
  };
  for (const node of selected) visit(node);
  const content = chunks.join('').replace(/[ \t]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim();
  if (!content) throw new ReadTargetError('content_empty');
  return {content, warnings: truncated ? ['正文已在 2 MiB 输出上限处截断。'] : []};
}
