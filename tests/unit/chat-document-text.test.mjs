import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import yauzl from 'yauzl';
import yazl from 'yazl';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { extractChatDocumentText } = await importTypeScriptModule(
  'src/main/plugins/agent/chat-document-text.ts',
  { platform: 'node', external: ['yauzl', 'fast-xml-parser', 'fast-xml-validator'], tempDir: resolve('.runtime/tmp') }
);
const nativeWordOptions = { skip: process.platform !== 'darwin', timeout: 30_000 };
const source = '# 中文文档\n\n**Markdown**、plain text & emoji 😀\n\n- 项目一\n- item two\n';

function makeWord(text, extension) {
  const result = spawnSync('/usr/bin/textutil', [
    '-convert', extension.slice(1), '-format', 'txt', '-inputencoding', 'UTF-8', '-stdin', '-stdout'
  ], { input: Buffer.from(text), timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.equal(result.stderr.toString(), '');
  assert.ok(result.stdout.length > 0);
  return result.stdout;
}

async function makeZip(parts) {
  const zip = new yazl.ZipFile(), chunks = [];
  for (const [name, text] of parts) zip.addBuffer(Buffer.from(text), name);
  zip.end();
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function wordParts(bytes) {
  const zip = await yauzl.fromBufferPromise(bytes, { lazyEntries: true }), parts = [];
  try {
    for await (const entry of zip.eachEntry()) {
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      parts.push([entry.fileName, Buffer.concat(chunks)]);
    }
  } finally { zip.close(); }
  return parts;
}

function assertCode(promise, message) {
  return assert.rejects(promise, error => error instanceof Error && error.message === message);
}

async function withExecFileMock(t, implementation, run) {
  const replacement = t.mock.method(childProcess, 'execFile', implementation);
  syncBuiltinESMExports();
  try { await run(); }
  finally { replacement.mock.restore(); syncBuiltinESMExports(); }
}

// A structurally plausible CFB header lets subprocess fault tests run without native fixtures.
function docHeader() {
  const bytes = Buffer.alloc(1024);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes);
  bytes.writeUInt16LE(3, 26);
  bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30);
  return bytes;
}

test('UTF-8 Markdown and TXT preserve Chinese, syntax, whitespace and line endings with or without a BOM', async () => {
  const text = `  ${source}\r\n\tfinal line  \r\n`;
  for (const extension of ['.md', '.txt']) {
    for (const bom of ['', '\ufeff']) {
      assert.equal(await extractChatDocumentText(Buffer.from(bom + text), extension), text);
    }
    // A literal replacement character is valid text, not evidence of a decoding failure.
    assert.equal(await extractChatDocumentText(Buffer.from('valid \ufffd text'), extension), 'valid \ufffd text');
  }
});

test('BOM-marked UTF-16LE and UTF-16BE preserve Chinese, Markdown and surrogate pairs', async () => {
  const littleEndian = Buffer.from('\ufeff' + source, 'utf16le');
  for (const extension of ['.md', '.txt']) {
    assert.equal(await extractChatDocumentText(littleEndian, extension), source);
    assert.equal(await extractChatDocumentText(Buffer.from(littleEndian).swap16(), extension), source);
  }
});

test('empty, BOM-only and whitespace-only text are rejected', async () => {
  for (const extension of ['.md', '.txt', '.doc', '.docx']) {
    await assertCode(extractChatDocumentText(Buffer.alloc(0), extension), 'chat_document_empty');
  }
  for (const bytes of [Buffer.from('\ufeff'), Buffer.from(' \t\r\n\f'), Buffer.from('\ufeff \r\n', 'utf16le')]) {
    await assertCode(extractChatDocumentText(bytes, '.txt'), 'chat_document_empty');
  }
});

test('malformed UTF-8, unsupported encodings and incomplete UTF-16 are rejected without replacement decoding', async () => {
  for (const bytes of [
    Buffer.from([0xc3, 0x28]), Buffer.from([0xc0, 0xaf]), Buffer.from([0xed, 0xa0, 0x80]),
    Buffer.from([0xe4, 0xb8]), Buffer.from([0xe9]), Buffer.from([0xff, 0xfe, 0x61]),
    Buffer.from([0xff, 0xfe, 0x00, 0xd8]), Buffer.from([0xfe, 0xff, 0xdc, 0x00]),
    Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x61, 0, 0, 0]), Buffer.from([0, 0, 0xfe, 0xff])
  ]) {
    for (const extension of ['.md', '.txt']) {
      await assertCode(extractChatDocumentText(bytes, extension), 'chat_document_invalid_encoding');
    }
  }
});

test('binary control bytes are rejected even when they form valid UTF-8', async () => {
  for (const text of ['before\0after', '\u0001binary', 'binary\u001b[31m', 'binary\u007f', 'binary\u009f']) {
    await assertCode(extractChatDocumentText(Buffer.from(text), '.txt'), 'chat_document_unreadable');
  }
  await assertCode(extractChatDocumentText(Buffer.from('a\0b\0'), '.txt'), 'chat_document_unreadable');
});

test('the 200000-character limit counts UTF-16 code units, excludes a BOM and never truncates text', async () => {
  for (const text of ['a'.repeat(200_000), '中'.repeat(200_000), '😀'.repeat(100_000)]) {
    assert.equal(await extractChatDocumentText(Buffer.from('\ufeff' + text), '.md'), text);
    const utf16 = Buffer.from('\ufeff' + text, 'utf16le');
    assert.equal(await extractChatDocumentText(utf16, '.txt'), text);
    assert.equal(await extractChatDocumentText(Buffer.from(utf16).swap16(), '.txt'), text);
    await assertCode(extractChatDocumentText(Buffer.from(text + 'x'), '.txt'), 'chat_document_too_long');
    await assertCode(extractChatDocumentText(Buffer.from('\ufeff' + text + 'x', 'utf16le'), '.md'), 'chat_document_too_long');
  }
  await assertCode(extractChatDocumentText(Buffer.from('中'.repeat(200_002)), '.txt'), 'chat_document_too_long');
});

for (const extension of ['.doc', '.docx']) {
  test(`real ${extension} roundtrip extracts Chinese and Markdown text entirely through pipes`, nativeWordOptions, async () => {
    const bytes = makeWord(source, extension), original = Buffer.from(bytes);
    assert.equal(await extractChatDocumentText(bytes, extension), source);
    assert.deepEqual(bytes, original);
  });

  test(`real ${extension} rejects empty extracted content and corrupt payloads`, nativeWordOptions, async () => {
    await assertCode(extractChatDocumentText(makeWord(' \t\n', extension), extension), 'chat_document_empty');
    const valid = makeWord(source, extension);
    for (const bytes of [valid.subarray(0, 20), valid.subarray(0, valid.length - 20),
      ...(extension === '.doc' ? [docHeader()] : [])]) {
      await assertCode(extractChatDocumentText(bytes, extension), 'chat_document_unreadable');
    }
    await assertCode(extractChatDocumentText(makeWord(source, extension === '.doc' ? '.docx' : '.doc'), extension), 'chat_document_unreadable');
  });

  test(`real ${extension} enforces the output limit for ASCII and multibyte text`, nativeWordOptions, async () => {
    // textutil preserves a final paragraph newline; include it in the exact boundary fixture.
    const boundary = '中'.repeat(199_999) + '\n';
    assert.equal(await extractChatDocumentText(makeWord(boundary, extension), extension), boundary);
    for (const text of ['a'.repeat(200_001), '中'.repeat(200_001), '中'.repeat(250_000)]) {
      await assertCode(extractChatDocumentText(makeWord(text, extension), extension), 'chat_document_too_long');
    }
  });
}

test('renamed plaintext, RTF, binary and non-Word ZIPs fail Word format validation', async () => {
  const arbitraryZip = await makeZip([['notes.txt', 'not a Word document']]);
  const missingParts = await makeZip([['word/document.xml', '<w:document/>']]);
  for (const extension of ['.doc', '.docx']) {
    for (const bytes of [Buffer.from(source), Buffer.from('{\\rtf1 not binary DOC}'), Buffer.alloc(1024), arbitraryZip, missingParts]) {
      await assertCode(extractChatDocumentText(bytes, extension), 'chat_document_unreadable');
    }
  }
});

test('DOCX rejects duplicate required parts and excessive archive members before conversion', async t => {
  const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const relationships = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const document = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
  const duplicate = await makeZip([
    ['[Content_Types].xml', types], ['_rels/.rels', relationships],
    ['word/document.xml', document], ['word/document.xml', document]
  ]);
  const excessive = await makeZip(Array.from({ length: 4097 }, (_, index) => [`part-${index}`, 'x']));
  await withExecFileMock(t, () => assert.fail('invalid containers must not reach textutil'), async () => {
    for (const bytes of [duplicate, excessive]) {
      await assertCode(extractChatDocumentText(bytes, '.docx'), 'chat_document_unreadable');
    }
  });
});

test('DOCX rejects corrupt XML, incorrect package metadata, external main parts and CRC mismatches', nativeWordOptions, async () => {
  const parts = await wordParts(makeWord(source, '.docx'));
  for (const name of ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']) {
    const corrupt = await makeZip(parts.map(([key, bytes]) => [key, key === name ? 'corrupt XML' : bytes]));
    await assertCode(extractChatDocumentText(corrupt, '.docx'), 'chat_document_unreadable');
  }
  for (const [name, replace] of [
    ['[Content_Types].xml', text => text.replace('wordprocessingml.document.main+xml', 'spreadsheetml.sheet.main+xml')],
    ['_rels/.rels', text => text.replace('Target="word/document.xml"', 'Target="https://example.invalid/private.docx" TargetMode="External"')],
    ['word/document.xml', text => text.replace('<w:document', '<!DOCTYPE w:document [<!ENTITY local "secret">]><w:document')]
  ]) {
    const corrupt = await makeZip(parts.map(([key, bytes]) => {
      if (key !== name) return [key, bytes];
      const changed = replace(bytes.toString());
      assert.notEqual(changed, bytes.toString(), `fixture mutation must change ${name}`);
      return [key, changed];
    }));
    await assertCode(extractChatDocumentText(corrupt, '.docx'), 'chat_document_unreadable');
  }
  const corruptCrc = Buffer.from(makeWord(source, '.docx'));
  const centralHeader = corruptCrc.indexOf(Buffer.from('504b0102', 'hex'));
  assert.ok(centralHeader > 0);
  corruptCrc.writeUInt32LE((corruptCrc.readUInt32LE(centralHeader + 16) ^ 1) >>> 0, centralHeader + 16);
  await assertCode(extractChatDocumentText(corruptCrc, '.docx'), 'chat_document_unreadable');
});

test('real DOCX with BOM-marked UTF-16 XML parts remains readable', nativeWordOptions, async () => {
  const parts = await wordParts(makeWord(source, '.docx'));
  const required = new Set(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
  for (const endian of ['le', 'be']) {
    const bytes = await makeZip(parts.map(([name, bytes]) => {
      if (!required.has(name)) return [name, bytes];
      const xml = bytes.toString().replace('encoding="UTF-8"', 'encoding="UTF-16"');
      const utf16 = Buffer.from('\ufeff' + xml, 'utf16le');
      return [name, endian === 'le' ? utf16 : utf16.swap16()];
    }));
    assert.equal(await extractChatDocumentText(bytes, '.docx'), source);
  }
});

test('DOCX preflight bounds decompression of required XML parts', async () => {
  const bytes = await makeZip([['[Content_Types].xml', 'x'.repeat(1024 * 1024 + 1)],
    ['_rels/.rels', 'rels'], ['word/document.xml', 'document']]);
  await assertCode(extractChatDocumentText(bytes, '.docx'), 'chat_document_unreadable');
});

test('Word subprocess uses a fixed executable, forced format, bounded buffers and a hard timeout', async t => {
  const input = docHeader();
  await withExecFileMock(t, (file, args, options, callback) => {
    assert.equal(file, '/usr/bin/textutil');
    assert.deepEqual(args, ['-convert', 'txt', '-format', 'doc', '-encoding', 'UTF-8', '-stdin', '-stdout', '-noload', '-nostore']);
    assert.equal(options.encoding, 'buffer');
    assert.equal(options.timeout, 10_000);
    assert.equal(options.maxBuffer, 600_003);
    assert.equal(options.killSignal, 'SIGKILL');
    assert.equal(options.shell, undefined);
    const stdin = new EventEmitter();
    stdin.end = bytes => { assert.equal(bytes, input); callback(null, Buffer.from(source), Buffer.alloc(0)); };
    return { stdin };
  }, async () => assert.equal(await extractChatDocumentText(input, '.doc'), source));
});

test('Word faults expose only bounded document errors, including stderr on a successful exit', async t => {
  for (const scenario of [
    { error: null, stdout: source, stderr: 'Error reading stdin. PRIVATE DOCUMENT CONTENT' },
    { error: Object.assign(new Error('PRIVATE CONTENT'), { code: 1 }), stdout: '', stderr: 'failure' },
    { error: Object.assign(new Error('PRIVATE CONTENT'), { code: 'ENOENT' }), stdout: '', stderr: '' },
    { error: Object.assign(new Error('PRIVATE CONTENT'), { killed: true, signal: 'SIGKILL' }), stdout: 'partial', stderr: '' },
    { error: Object.assign(new Error('stderr maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }), stdout: '', stderr: 'x'.repeat(600_003) }
  ]) {
    await withExecFileMock(t, (_file, _args, _options, callback) => {
      const stdin = new EventEmitter();
      stdin.end = () => callback(scenario.error, Buffer.from(scenario.stdout), Buffer.from(scenario.stderr));
      return { stdin };
    }, () => assertCode(extractChatDocumentText(docHeader(), '.doc'), 'chat_document_unreadable'));
  }
  await withExecFileMock(t, () => { throw new Error('PRIVATE CONTENT'); },
    () => assertCode(extractChatDocumentText(docHeader(), '.doc'), 'chat_document_unreadable'));
});

test('stdout overflow rejects partial text and stdin errors kill the converter without leaking EPIPE', async t => {
  await withExecFileMock(t, (_file, _args, _options, callback) => {
    const stdin = new EventEmitter();
    stdin.end = () => callback(Object.assign(new Error('stdout maxBuffer length exceeded'), {
      code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
    }), Buffer.alloc(600_003, 'x'), Buffer.alloc(0));
    return { stdin };
  }, () => assertCode(extractChatDocumentText(docHeader(), '.doc'), 'chat_document_too_long'));

  let killed = false;
  await withExecFileMock(t, () => {
    const stdin = new EventEmitter();
    stdin.end = () => stdin.emit('error', Object.assign(new Error('PRIVATE CONTENT'), { code: 'EPIPE' }));
    return { stdin, kill(signal) { assert.equal(signal, 'SIGKILL'); killed = true; } };
  }, () => assertCode(extractChatDocumentText(docHeader(), '.doc'), 'chat_document_unreadable'));
  assert.equal(killed, true);
});

test('a real stalled subprocess is killed at its deadline and yields a bounded error', { timeout: 5000 }, async t => {
  const realExecFile = childProcess.execFile;
  let killed;
  await withExecFileMock(t, (_file, _args, options, callback) => realExecFile(process.execPath,
    ['-e', 'process.stdin.resume(); setInterval(() => {}, 1000)'], { ...options, timeout: 50 },
    (error, stdout, stderr) => { killed = error?.signal; callback(error, stdout, stderr); }),
  () => assertCode(extractChatDocumentText(docHeader(), '.doc'), 'chat_document_unreadable'));
  assert.equal(killed, 'SIGKILL');
});
