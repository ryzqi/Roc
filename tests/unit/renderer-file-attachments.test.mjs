import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {build} from 'esbuild';

let directory, files, images, limits;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-renderer-file-attachments-'));
  const outfile = join(directory, 'attachments.mjs');
  await build({stdin: {contents: `
    export * as files from './src/renderer/assistant/file-attachments';
    export * as images from './src/renderer/assistant/image-attachments';
    export {chatAttachmentMaxBytes, chatAttachmentMaxCount} from './src/shared/types';
  `, resolveDir: process.cwd(), loader: 'ts'}, outfile, bundle: true, format: 'esm', platform: 'node', logLevel: 'silent'});
  ({files, images, ...limits} = await import(outfile));
});
after(async () => {if (directory) await rm(directory, {recursive: true, force: true});});

test('document extensions select the wire type even with blank or misleading browser MIME', async () => {
  const cases = [
    ['notes.MD', '', 'text/markdown', '# Notes\n中文内容'],
    ['notes.TXT', 'image/png', 'text/plain', 'Plain text'],
    ['notes.DOC', '', 'application/msword', Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0, 255)],
    ['notes.DOCX', 'application/octet-stream', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Uint8Array.of(0x50, 0x4b, 3, 4, 0, 255)]
  ];
  for (const [name, type, mediaType, content] of cases) {
    const file = new File([content], name, {type});
    const attachment = await files.createFileAttachment(file, 'file');
    assert.deepEqual(attachment, {
      kind: 'document', source: 'file', name, mediaType, sizeBytes: file.size,
      data: Buffer.from(await file.arrayBuffer()).toString('base64'), previewUrl: null
    });
    assert.equal('path' in attachment, false);
  }
});

test('file, drop and clipboard preserve their document source without decoding its bytes', async () => {
  const file = new File([Uint8Array.of(0, 255, 128, 1)], 'content.doc');
  for (const source of ['file', 'drop', 'clipboard']) {
    const attachment = await files.createFileAttachment(file, source);
    assert.equal(attachment.source, source);
    assert.equal(attachment.data, 'AP+AAQ==');
    assert.equal(attachment.previewUrl, null);
  }
});

test('image conversion keeps MIME and extension detection, fallback names and data previews', async () => {
  for (const [name, type, mediaType, expectedName] of [
    ['photo.JPG', '', 'image/jpeg', 'photo.JPG'],
    ['', 'image/png', 'image/png', 'pasted-image.png'],
    ['photo.webp', '', 'image/webp', 'photo.webp']
  ]) {
    const file = new File([Uint8Array.of(0, 127, 255)], name, {type});
    const attachment = await files.createFileAttachment(file, 'clipboard');
    assert.deepEqual(attachment, await images.createFileImageAttachment(file, 'clipboard'));
    assert.equal(attachment.kind, 'image');
    assert.equal(attachment.mediaType, mediaType);
    assert.equal(attachment.name, expectedName);
    assert.equal(attachment.previewUrl, `data:${mediaType};base64,AH//`);
  }
  const pickedImage = await images.createFileImageAttachment(new File(['image'], 'photo.png'), 'file');
  assert.equal(pickedImage.source, 'file');
});

test('documents require a supported extension and unsupported files produce a general error', async () => {
  for (const [name, type] of [
    ['paper.pdf', 'application/pdf'],
    ['notes', 'text/plain'],
    ['notes.rtf', 'application/msword'],
    ['photo.gif', 'image/gif'],
    ['notes.txt.exe', 'text/plain']
  ]) {
    await assert.rejects(files.createFileAttachment(new File(['content'], name, {type}), 'drop'),
      /^Error: chat_attachment_unsupported_type$/u);
  }
});

test('the four-attachment selection limit counts documents and images together', () => {
  const mixed = [{kind: 'image'}, {kind: 'document'}, {kind: 'image'}, {kind: 'document'}];
  assert.equal(limits.chatAttachmentMaxCount, 4);
  assert.doesNotThrow(() => files.validateAttachmentSelection([]));
  assert.doesNotThrow(() => files.validateAttachmentSelection(mixed));
  assert.throws(() => files.validateAttachmentSelection([...mixed, {kind: 'document'}]),
    /^Error: chat_attachment_too_many$/u);
  assert.throws(() => images.validateImageAttachmentSelection(Array(5)), /^Error: chat_image_too_many$/u);
});

test('empty documents and images are rejected instead of becoming empty wire payloads', async () => {
  await assert.rejects(files.createFileAttachment(new File([], 'empty.txt'), 'file'),
    /^Error: chat_document_empty$/u);
  await assert.rejects(files.createFileAttachment(new File([], 'empty.png'), 'clipboard'),
    /^Error: chat_attachment_empty$/u);
});

test('oversized documents and images are rejected before reading file bytes', async () => {
  assert.equal(limits.chatAttachmentMaxBytes, 5 * 1024 * 1024);
  let reads = 0;
  for (const [name, code] of [['large.docx', 'chat_document_too_large'], ['large.png', 'chat_image_too_large']]) {
    const file = {name, type: '', size: limits.chatAttachmentMaxBytes + 1,
      arrayBuffer: async () => {reads++; throw new Error('must not read');}};
    await assert.rejects(files.createFileAttachment(file, 'file'), {message: code});
  }
  assert.equal(reads, 0);
});

test('a document at the five MB boundary preserves the full payload', async () => {
  const content = new Uint8Array(limits.chatAttachmentMaxBytes).fill(65);
  const attachment = await files.createFileAttachment(new File([content], 'boundary.txt'), 'file');
  assert.equal(attachment.sizeBytes, content.byteLength);
  assert.deepEqual(Buffer.from(attachment.data, 'base64'), Buffer.from(content));
  assert.equal(attachment.previewUrl, null);
});

test('failed and incomplete file reads have actionable attachment errors', async () => {
  for (const [name, code] of [['broken.doc', 'chat_document_unreadable'], ['broken.png', 'chat_attachment_unreadable']]) {
    const file = {name, type: '', size: 4, arrayBuffer: async () => {throw new Error('browser read failed');}};
    await assert.rejects(files.createFileAttachment(file, 'drop'), {message: code});
  }
  await assert.rejects(files.createFileAttachment({name: 'partial.txt', type: '', size: 3,
    arrayBuffer: async () => new ArrayBuffer(2)}, 'file'), {message: 'chat_document_size_mismatch'});
});

test('renderer and main attachment errors become readable recovery messages', () => {
  const cases = [
    ['chat_attachment_too_many', /4 个附件/u],
    ['chat_attachment_too_large', /5 MB/u],
    ['chat_attachment_empty', /为空/u],
    ['chat_attachment_unreadable', /重新选择/u],
    ['chat_attachment_unsupported_type', /MD、TXT、DOC 和 DOCX/u],
    ['chat_document_too_large', /5 MB/u],
    ['chat_document_empty', /可读取的文字/u],
    ['chat_document_unreadable', /无法读取文档/u],
    ['chat_document_too_long', /拆分文档/u],
    ['chat_document_invalid_encoding', /UTF-8/u],
    ['chat_document_unsupported_type', /MD、TXT、DOC 和 DOCX/u],
    ['chat_document_source_invalid', /重新添加文档/u],
    ['chat_document_size_mismatch', /重新添加文档/u],
    ['assistant_composer_draft_capacity', /已有内容已保留/u]
  ];
  for (const [code, expected] of cases) {
    assert.match(files.attachmentErrorMessage(new Error(code)), expected);
    assert.equal(files.attachmentErrorMessage(code), files.attachmentErrorMessage(new Error(code)));
  }
  assert.equal(files.attachmentErrorMessage(new Error('Provider is offline')), 'Provider is offline');
});
