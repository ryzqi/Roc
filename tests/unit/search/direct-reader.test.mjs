import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {DirectReadProvider} = await importTypeScriptModule('src/main/services/search/providers/direct-reader-provider.ts',
  {platform: 'node', external: ['htmlparser2'], tempDir: '.runtime/tmp'});
const freshSignal = () => new AbortController().signal;
const request = {url: 'https://arxiv.org/abs/2401.12345'};
const bytesResponse = (value, contentType = 'text/html; charset=utf-8', patch = {}) => ({
  bytes: typeof value === 'string' ? Buffer.from(value) : value, contentType,
  finalUrl: 'https://arxiv.org/html/2401.12345', status: 200, ...patch
});

test('Direct extracts bounded article Markdown locally, retains source/hash and never sends credentials', async () => {
  let call;
  const provider = new DirectReadProvider({fetchImpl: async (...args) => {
    call = args;
    return bytesResponse('<!doctype html><html><head><title>Document</title><script>secretScript()</script></head>' +
      '<body><nav>Unrelated navigation</nav><main><h1>Checkpoint architecture</h1><p>A &amp; B <strong>evidence</strong>.</p>' +
      '<p><a href="/docs#part">Docs</a> <a href="javascript:alert(1)">unsafe</a></p><ul><li>First</li></ul>' +
      '<pre><code>const value = 1;\nreturn value;</code></pre><img src="https://tracker.example/image" alt="Diagram">' +
      '<script>never include this</script></main><footer>Footer</footer></body></html>');
  }});
  const result = await provider.read({...request, timeoutSeconds: 30, noCache: true},
    {id: 'unused', plaintext: 'synthetic-secret-do-not-send'}, freshSignal());
  assert.equal(provider.estimateUsage(request), 1);assert.equal(provider.supportsAnonymous, true);
  assert.equal(call[0], request.url);
  assert.deepEqual(Object.keys(call[1]).sort(), ['maxBytes', 'signal', 'timeoutMs']);
  assert.equal(call[1].maxBytes, 8_000_000);assert.equal(call[1].timeoutMs, 30_000);
  assert.match(result.content, /# Checkpoint architecture/u);
  assert.match(result.content, /A & B \*\*evidence\*\*/u);
  assert.match(result.content, /\[Docs\]\(<https:\/\/arxiv.org\/docs#part>\)/u);
  assert.match(result.content, /- First/u);assert.match(result.content, /```\nconst value = 1;/u);
  assert.match(result.content, /Diagram/u);
  for (const excluded of ['Unrelated navigation', 'Footer', 'secretScript', 'javascript:', 'tracker.example', 'never include', 'synthetic-secret'])
    assert(!result.content.includes(excluded));
  assert.equal(result.source, 'https://arxiv.org/html/2401.12345');assert.equal(result.provider, 'direct');
  assert.equal(result.contentType, 'text/markdown');assert.equal(result.untrusted, true);
  assert.equal(result.contentHash, createHash('sha256').update(result.content).digest('hex'));
  assert.deepEqual(result.warnings, []);
});

test('Direct honors explicit text and HTML modes, decodes declared text encodings and rejects binary content', async () => {
  const html = '<article><h2>Title</h2><p>Hello <em>reader</em>.</p></article>';
  const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse(html)});
  const plain = await provider.read({...request, responseMode: 'text'}, null, freshSignal());
  assert.equal(plain.content, 'Title\n\nHello reader.');assert.equal(plain.contentType, 'text/plain');
  const raw = await provider.read({...request, responseMode: 'html'}, null, freshSignal());
  assert.equal(raw.content, html);assert.equal(raw.contentType, 'text/html');
  const encoded = new DirectReadProvider({fetchImpl: async () => bytesResponse(Buffer.from([99,97,102,233]), 'text/plain; charset=windows-1252')});
  assert.equal((await encoded.read(request, null, freshSignal())).content, 'café');
  for (const [body, type, code] of [[Buffer.from([255]), 'text/plain', 'unsupported_encoding'],
    ['binary', 'image/png', 'unsupported_content'], ['', 'text/plain', 'content_empty'],
    ['<html><body><script>onlyScript()</script></body></html>', 'text/html', 'content_empty']]) {
    const reader = new DirectReadProvider({fetchImpl: async () => bytesResponse(body, type)});
    await assert.rejects(reader.read(request, null, freshSignal()), error => error.code === code &&
      error.terminal === (code === 'unsupported_encoding'));
  }
});

test('Direct excludes preferred sections inside hidden containers and emits nested articles once', async () => {
  const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse(
    '<body><template><main>Hidden template</main></template><nav><main>Navigation</main></nav>' +
    '<article><h1>Visible</h1><article><p>Nested evidence</p></article></article></body>')});
  const result = await provider.read(request, null, freshSignal());
  assert.match(result.content, /# Visible/u);
  assert.equal(result.content.match(/Nested evidence/gu)?.length, 1);
  assert(!result.content.includes('Hidden template'));assert(!result.content.includes('Navigation'));
});

test('Direct rejects removed fields before quota or network and delegates supported selectors', async () => {
  let calls = 0;
  const provider = new DirectReadProvider({fetchImpl: async () => {calls++; return bytesResponse('unused');}});
  for (const patch of [{targetSelector: 'main'}, {removeSelector: 'nav'}]) {
    assert.throws(() => provider.estimateUsage({...request, ...patch}), {code: 'unsupported_request'});
    await assert.rejects(provider.read({...request, ...patch}, null, freshSignal()), {code: 'unsupported_request'});
  }
  const removed = {waitForSelector: 'main', keepImgDataUrl: false,
    robotsTxt: '*', doNotTrack: true, withGeneratedAlt: false, withImagesSummary: false, withLinksSummary: false,
    retainLinks: 'none', retainImages: 'none', retainMedia: 'none', preset: 'reader', withIframe: false,
    withShadowDom: false, engine: 'curl', locale: 'zh-CN', referer: 'https://example.org/', maxTokens: 500,
    assertStatusCode: 200, respondTiming: 'html', base: 'final', removeOverlay: false, detachInvisibles: false,
    markdownChunking: 'h1', markdown: {headingStyle: 'atx'}};
  for (const patch of [...Object.entries(removed).map(([key, value]) => ({[key]: value})),
    {responseMode: 'content'}, {responseMode: 'frontmatter'}, {responseMode: 'readerlm-v2'}]) {
    assert.throws(() => provider.estimateUsage({...request, ...patch}), {code: 'invalid_request'});
    await assert.rejects(provider.read({...request, ...patch}, null, freshSignal()), {code: 'invalid_request', terminal: true});
  }
  for (const patch of [{url: 'http://example.org/'}, {url: 'https://user:synthetic@example.org/'}, {timeoutSeconds: 0}, {unknown: true}])
    await assert.rejects(provider.read({...request, ...patch}, null, freshSignal()));
  assert.equal(calls, 0);
});

test('Direct truncates UTF-8 output safely, bounds input and rejects pathological HTML nesting', async () => {
  const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse('中'.repeat(800_000), 'text/plain')});
  const result = await provider.read(request, null, freshSignal());
  assert(Buffer.byteLength(result.content) <= 2 * 1024 * 1024);assert(result.content.length > 600_000);
  assert(!result.content.includes('\ufffd'));assert.match(result.warnings.join(' '), /截断/u);
  const large = new DirectReadProvider({fetchImpl: async () => bytesResponse(Buffer.alloc(8_000_001))});
  await assert.rejects(large.read(request, null, freshSignal()), error => error.code === 'content_too_large');
  const deep = new DirectReadProvider({fetchImpl: async () => bytesResponse('<div>'.repeat(200) + 'content' + '</div>'.repeat(200))});
  await assert.rejects(deep.read(request, null, freshSignal()), error => error.code === 'content_too_complex');
});

test('Direct preserves caller cancellation, reports its timeout, and sanitizes low-level failures', async t => {
  const provider = new DirectReadProvider({fetchImpl: async (_url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), {once: true});
  })});
  const caller = new AbortController(), reason = new Error('caller cancelled');
  const pending = provider.read(request, null, caller.signal);caller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const expired = provider.read(request, null, freshSignal());
  deadline.abort(new DOMException('deadline', 'TimeoutError'));
  await assert.rejects(expired, error => error.code === 'target_timeout');
  t.mock.restoreAll();
  const failing = new DirectReadProvider({fetchImpl: async () => {throw new Error('upstream-synthetic-secret');}});
  await assert.rejects(failing.read(request, null, freshSignal()), error => error.code === 'target_unavailable' &&
    !error.message.includes('synthetic') && !error.terminal);
});

async function makePdf(pages, text = true) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= pages; number++) {
    const page = doc.addPage([400, 400]);
    if (text) page.drawText(`Evidence page ${number}`, {font, x: 25, y: 350, size: 12});
  }
  return new Uint8Array(await doc.save());
}

test('Direct PDF uses installed PDF.js in a disposable worker with local bytes and bounded pages', async () => {
  const bytes = await makePdf(51);
  const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse(bytes, 'application/pdf')});
  const result = await provider.read(request, null, freshSignal());
  assert.match(result.content, /Evidence page 1/u);assert.match(result.content, /Evidence page 50/u);
  assert(!result.content.includes('Evidence page 51'));assert.match(result.warnings.join(' '), /50 页/u);
  assert.equal(result.provider, 'direct');assert.equal(result.contentType, 'text/markdown');
  const plain = await provider.read({...request, responseMode: 'text'}, null, freshSignal());
  assert(!plain.content.includes('## 第'));assert.match(plain.content, /Evidence page 1/u);
});

test('Direct rejects blank or damaged PDFs without OCR and cancels the parsing worker', async () => {
  for (const [bytes, code] of [[await makePdf(1, false), 'content_empty'], [Buffer.from('%PDF-damaged-fixture'), 'unsupported_content']]) {
    const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse(bytes, 'application/pdf')});
    await assert.rejects(provider.read(request, null, freshSignal()), error => error.code === code);
  }
  const bytes = await makePdf(30), caller = new AbortController(), reason = new Error('stop PDF extraction');
  const provider = new DirectReadProvider({fetchImpl: async () => bytesResponse(bytes, 'application/pdf')});
  const pending = provider.read(request, null, caller.signal);
  const timer = setTimeout(() => caller.abort(reason), 5);
  try {await assert.rejects(pending, error => error === reason);}
  finally {clearTimeout(timer);}
});
