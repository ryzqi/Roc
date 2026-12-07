import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const [attachments, schemas, events] = await Promise.all([
  importTypeScriptModule('src/main/plugins/agent/chat-attachments.ts', {
    platform: 'node', external: ['yauzl'], tempDir: resolve('.runtime/tmp')
  }),
  importTypeScriptModule('src/shared/schemas/chat.ts'),
  importTypeScriptModule('src/shared/schemas/task-event.ts')
]);
const directory = await mkdtemp(join(tmpdir(), 'roc-chat-attachments-'));
after(() => rm(directory, { recursive: true, force: true }));

function document(name = 'notes.md', text = '# 研究资料\n\n保留正文和格式。\n') {
  const bytes = Buffer.from(text);
  return { kind: 'document', source: 'file', name, mediaType: name.toLowerCase().endsWith('.txt')
    ? 'text/plain' : 'text/markdown', sizeBytes: bytes.length, data: bytes.toString('base64') };
}
const image = { kind: 'image', source: 'drop', name: 'figure.png', mediaType: 'image/png',
  sizeBytes: 3, data: 'cG5n' };

test('IPC accepts mixed document and image uploads, with exactly one source per document', () => {
  const input = { input: '总结附件', mode: 'chat', enabledCapabilities: { mcpServers: [], skills: [] },
    attachments: [document(), image] };
  assert.deepEqual(schemas.chatStartRunIpcRequestSchema.parse(input), input);
  for (const invalid of [
    { ...document(), path: '/notes.md' },
    { ...document(), data: undefined },
    { ...document(), mediaType: 'application/pdf' },
    { ...document(), sizeBytes: 0 },
    { ...document(), text: 'renderer must not supply extracted text' }
  ]) {
    assert.equal(schemas.chatAttachmentSchema.safeParse(invalid).success, false);
  }
  assert.equal(schemas.chatStartRunIpcRequestSchema.safeParse({ ...input,
    attachments: Array.from({ length: 5 }, () => document()) }).success, false);
});

test('preparation preserves attachment order and excludes both bytes and document text from history metadata', async () => {
  const source = [document('NOTES.MD'), image, document('材料.txt', '中文 TXT 正文\r\n')];
  const prepared = await attachments.prepareChatAttachments(source);
  assert.deepEqual(prepared.attachments.map(item => item.kind), ['document', 'image', 'document']);
  assert.equal(prepared.attachments[0].text, '# 研究资料\n\n保留正文和格式。\n');
  assert.equal(prepared.attachments[1].base64, image.data);
  assert.equal(prepared.attachments[2].text, '中文 TXT 正文\r\n');
  assert.deepEqual(prepared.metadata, source.map(({ source: _source, data: _data, ...metadata }) => metadata));
  for (const metadata of prepared.metadata) {
    assert.deepEqual(events.chatPersistedAttachmentSchema.parse(metadata), metadata);
    assert.deepEqual(Object.keys(metadata).sort(), ['kind', 'mediaType', 'name', 'sizeBytes']);
  }
  assert.equal(events.chatPersistedAttachmentSchema.safeParse(prepared.attachments[0]).success, false);
  assert.deepEqual(await attachments.prepareChatAttachments(undefined), { metadata: [], attachments: [] });
  await assert.rejects(attachments.prepareChatAttachments([...source, image, document()]), /chat_attachment_too_many/);
});

test('path documents are read only when filename, extension, byte size and file contents agree', async () => {
  const { data, ...upload } = document('local.txt', '路径文档正文\n');
  const path = join(directory, 'local.txt');
  await writeFile(path, Buffer.from(data, 'base64'));
  assert.equal((await attachments.prepareChatAttachments([{ ...upload, path }])).attachments[0].text, '路径文档正文\n');
  await assert.rejects(attachments.prepareChatAttachments([{ ...upload, path, sizeBytes: upload.sizeBytes + 1 }]),
    /chat_document_size_mismatch/);
  await assert.rejects(attachments.prepareChatAttachments([{ ...upload, path: join(directory, 'missing.txt') }]),
    /chat_document_unreadable/);
  await assert.rejects(attachments.prepareChatAttachments([{ ...upload, path: join(directory, 'local.md') }]),
    /chat_document_unsupported_type/);
});

test('document preparation rejects invalid bytes and declared sizes rather than sending partial content', async () => {
  for (const [upload, code] of [
    [{ ...document(), data: '%%%=' }, 'chat_document_unreadable'],
    [{ ...document(), data: '' }, 'chat_document_empty'],
    [{ ...document(), sizeBytes: 1 }, 'chat_document_size_mismatch'],
    [{ ...document(), sizeBytes: 5 * 1024 * 1024 + 1 }, 'chat_document_too_large'],
    [{ ...document(), name: 'notes.pdf' }, 'chat_document_unsupported_type'],
    [{ ...document(), mediaType: 'text/plain' }, 'chat_document_unsupported_type'],
    [{ ...document(), data: Buffer.from([0xc3, 0x28]).toString('base64'), sizeBytes: 2 }, 'chat_document_invalid_encoding'],
    [document('empty.txt', ' \r\n'), 'chat_document_empty'],
    [document('long.md', 'a'.repeat(200_001)), 'chat_document_too_long']
  ]) {
    await assert.rejects(attachments.prepareChatAttachments([upload]), { message: code });
  }
});
