import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {PDFDocument, StandardFonts} from 'pdf-lib';
import {createFilesystemMiddleware} from 'deepagents';
import * as esbuild from 'esbuild';

let directory, workspace, backend, RipgrepFilesystemBackend, NativePdfReadCache;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-workspace-pdf-read-'));
  await symlink(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
  const outfile = join(directory, 'backend.mjs');
  await esbuild.build({entryPoints: ['src/main/services/deep-agent/ripgrep-filesystem-backend.ts'],
    outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'});
  ({RipgrepFilesystemBackend} = await import(outfile));
  const cacheModule = join(directory, 'pdf-cache.mjs');
  await esbuild.build({entryPoints: ['src/main/services/deep-agent/workspace-pdf-read.ts'],
    outfile: cacheModule, bundle: true, packages: 'external', format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent'});
  ({NativePdfReadCache} = await import(cacheModule));
  workspace = join(directory, 'workspace');
  await mkdir(workspace);
  backend = new RipgrepFilesystemBackend({isAvailable: () => false}, {rootDir: workspace, virtualMode: true});
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const lines of [
    ['Article title', 'Method: bounded extraction', 'Results: readable evidence'],
    ['Second page', 'Conclusion: retain source text']
  ]) {
    const page = pdf.addPage([600, 800]);
    lines.forEach((line, lineIndex) => page.drawText(line, {x: 30, y: 750 - lineIndex * 30, size: 12, font}));
  }
  await writeFile(join(workspace, 'article.pdf'), await pdf.save());
  const blank = await PDFDocument.create(); blank.addPage();
  await writeFile(join(workspace, 'scanned.pdf'), await blank.save());
  await writeFile(join(workspace, 'invalid.pdf'), '%PDF-1.7\ninvalid');
  await writeFile(join(workspace, 'notes.txt'), 'first\nsecond\nthird');
  await writeFile(join(workspace, 'image.png'), Buffer.from([137, 80, 78, 71]));
  await writeFile(join(directory, 'outside.pdf'), await pdf.save());
  await symlink(join(directory, 'outside.pdf'), join(workspace, 'escape.pdf'));
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

test('workspace PDF reads expose source text with stable line pagination instead of binary payloads', async () => {
  let offset = 0, reconstructed = '', totalLines;
  do {
    const result = await backend.read('/article.pdf', offset, 2);
    assert.equal(result.error, undefined);
    assert.equal(result.mimeType, 'text/plain');
    assert.equal(typeof result.content, 'string');
    assert.ok(result.content.split('\n').length <= 2);
    assert.equal(result.startLine, offset + 1);
    totalLines ??= result.totalLines;
    assert.equal(result.totalLines, totalLines);
    assert.ok(result.endLine <= offset + 2);
    reconstructed += result.content + '\n';
    if (result.nextOffset !== undefined) assert.ok(result.nextOffset > offset);
    offset = result.nextOffset;
  } while (offset !== undefined);
  for (const text of ['[Page 1]', 'Article title', 'Method: bounded extraction', 'Results: readable evidence',
    '[Page 2]', 'Second page', 'Conclusion: retain source text']) assert.ok(reconstructed.includes(text), text);
  const normalized = await backend.read('/article.pdf', 1.9, 1.9);
  assert.equal(normalized.startLine, 2);
  assert.equal(normalized.endLine, 2);
  assert.equal(normalized.nextOffset, 2);
  const eof = await backend.read('/article.pdf', totalLines, 2);
  assert.match(eof.error, /offset.*exceeds.*length/i);
  const empty = await backend.read('/article.pdf', 0, 0);
  assert.equal(empty.content, '');
  assert.equal(empty.nextOffset, undefined, 'an empty window must not suggest a continuation at the same offset');
});

test('filesystem read_file delivers PDF text and a continuation header to the model', async () => {
  const middleware = createFilesystemMiddleware({backend, tools: ['read_file'], toolTokenLimitBeforeEvict: null});
  const tool = middleware.tools.find(tool => tool.name === 'read_file');
  const result = await tool.invoke({file_path: '/article.pdf', offset: 0, limit: 2});
  const content = typeof result === 'string' ? result : JSON.stringify(result);
  assert.match(content, /Article title/);
  assert.match(content, /next offset 2/);
  assert.doesNotMatch(content, /JVBER|application\/pdf/);
});

test('read_file paginates published OCR text and falls back after the PDF bytes change', async () => {
  const path = join(workspace, 'replaceable.pdf');
  const scanned = await readFile(join(workspace, 'scanned.pdf'));
  await writeFile(path, scanned);
  const sourceHash = createHash('sha256').update(scanned).digest('hex');
  const parsedBackend = new RipgrepFilesystemBackend({isAvailable: () => false}, {rootDir: workspace, virtualMode: true,
    async readPublishedPdfText(hash, size) {
      return hash === sourceHash && size === scanned.length ? '[Page 1]\nOCR results\n\n[Page 2]\nOCR conclusion' : null;
    }});
  const middleware = createFilesystemMiddleware({backend: parsedBackend, tools: ['read_file'], toolTokenLimitBeforeEvict: null});
  const tool = middleware.tools.find(tool => tool.name === 'read_file');
  const first = await tool.invoke({file_path: '/replaceable.pdf', offset: 0, limit: 2});
  assert.match(JSON.stringify(first), /OCR results/);
  assert.match(JSON.stringify(first), /next offset 2/);
  const second = await tool.invoke({file_path: '/replaceable.pdf', offset: 2, limit: 3});
  assert.match(JSON.stringify(second), /\[Page 2\]/);
  assert.match(JSON.stringify(second), /OCR conclusion/);
  assert.doesNotMatch(JSON.stringify(second), /next offset/);

  await writeFile(path, await readFile(join(workspace, 'article.pdf')));
  const replaced = await parsedBackend.read('/replaceable.pdf', 0, 2);
  assert.match(replaced.content, /Article title/);
  assert.doesNotMatch(replaced.content, /OCR/);
});

test('PDF reads report invalid and textless documents without offering encoded content', async () => {
  const invalid = await backend.read('/invalid.pdf');
  assert.match(invalid.error, /pdf_text_extraction_failed/);
  const scanned = await backend.read('/scanned.pdf');
  assert.match(scanned.error, /pdf_text_unavailable.*OCR/);
  assert.equal(scanned.content, undefined);
});

test('PDF reads retain workspace confinement, binary downloads, and other file reads', async () => {
  for (const path of ['/../outside.pdf', '/escape.pdf']) {
    const result = await backend.read(path);
    assert.ok(result.error, path);
    assert.equal(result.content, undefined);
  }
  const text = await backend.read('/notes.txt', 1, 1);
  assert.equal(text.content, 'second');
  const image = await backend.read('/image.png');
  assert.equal(image.mimeType, 'image/png');
  assert.ok(image.content instanceof Uint8Array);
  const [download] = await backend.downloadFiles(['/article.pdf']);
  assert.equal(download.error, null);
  assert.deepEqual(Buffer.from(download.content), await readFile(join(workspace, 'article.pdf')));
});

test('native pagination and overlapping reads share one extraction for identical bytes', async () => {
  const input = Buffer.from('fixture'), key = createHash('sha256').update(input).digest('hex');
  let release, calls = 0;
  const waiting = new Promise(resolve => {release = resolve;});
  const cached = new NativePdfReadCache(async bytes => {
    assert.equal(bytes, input); calls++; await waiting; return '[Page 1]\nfirst\nsecond';
  });
  const pages = [cached.read(key, input, 0, 1), cached.read(key, input, 1, 1)];
  assert.equal(calls, 1);
  release();
  assert.deepEqual((await Promise.all(pages)).map(page => page.content), ['[Page 1]', 'first']);
  assert.equal((await cached.read(key, input, 2, 1)).content, 'second');
  assert.equal(calls, 1);
});

test('native read cache preserves retries, rejects oversize retention and evicts stale LRU entries', async () => {
  let calls = 0;
  const cached = new NativePdfReadCache(async bytes => {
    calls++;
    const type = bytes.toString();
    if (type === 'retry' && calls === 1) throw new Error('temporary parser failure');
    if (type === 'large') return 's'.repeat(1_000_001);
    return type;
  });
  const read = (type, limit = 1) => {
    const bytes = Buffer.from(type);
    return cached.read(createHash('sha256').update(bytes).digest('hex'), bytes, 0, limit);
  };
  await assert.rejects(read('retry'), /temporary parser failure/);
  assert.equal((await read('retry')).content, 'retry');
  await read('large', 0); await read('large', 0);
  assert.equal(calls, 4);
  await read('b'); await read('c'); await read('b');
  assert.equal(calls, 6);
  await read('retry');
  assert.equal(calls, 7);
});

test('a new published PDF projection wins over a warmed native result and is not cached as an authorization', async () => {
  let projection = null, lookups = 0;
  const scoped = new RipgrepFilesystemBackend({isAvailable: () => false}, {
    rootDir: workspace, virtualMode: true, async readPublishedPdfText() {lookups++; return projection;}
  });
  assert.match((await scoped.read('/article.pdf', 1, 1)).content, /Article title/);
  projection = '[Page 1]\nPublished';
  assert.equal((await scoped.read('/article.pdf', 1, 1)).content, 'Published');
  projection = null;
  assert.match((await scoped.read('/article.pdf', 1, 1)).content, /Article title/);
  assert.equal(lookups, 3);
});
