import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const { readBackendSlice, DEFAULT_BACKEND_READ_LINES, MAX_BACKEND_READ_LINES } = await importTypeScriptModule('src/main/services/deep-agent/backend-file-read.ts', { platform: 'node', external: ['deepagents'], tempDir: '.runtime/tmp' });
const text = content => ({ data: { content, mimeType: 'text/plain' } });

test('pagination reports empty and final-newline boundaries without a phantom line or a stalled cursor', () => {
  assert.deepEqual(readBackendSlice(text('')), { content: '', mimeType: 'text/plain', totalLines: 0 });
  for (const content of ['one\ntwo', 'one\ntwo\n']) {
    assert.deepEqual(readBackendSlice(text(content), 0, 1), { content: 'one', mimeType: 'text/plain', totalLines: 2, startLine: 1, endLine: 1, nextOffset: 1 });
    assert.deepEqual(readBackendSlice(text(content), 1, 1), { content: 'two', mimeType: 'text/plain', totalLines: 2, startLine: 2, endLine: 2 });
    for (const [offset, limit] of [[2, 10], [10, 10], [0, 0]]) {
      const result = readBackendSlice(text(content), offset, limit);
      assert.equal(result.content, ''); assert.equal(result.nextOffset, undefined); assert.equal(result.startLine, undefined);
    }
  }
});

test('default and explicit pages are bounded by lines and UTF-8 bytes', () => {
  const input = text(Array.from({ length: 2000 }, (_, i) => String(i)).join('\n'));
  assert.equal(readBackendSlice(input).endLine, DEFAULT_BACKEND_READ_LINES);
  assert.equal(readBackendSlice(input, 0, Number.MAX_SAFE_INTEGER).endLine, MAX_BACKEND_READ_LINES);
  const first = readBackendSlice(text('中'.repeat(30000) + '\n' + '文'.repeat(30000)));
  assert.equal(first.nextOffset, 1); assert.ok(Buffer.byteLength(first.content) <= 128 * 1024);
  assert.equal(readBackendSlice(text('x'.repeat(128 * 1024 + 1))).error, 'backend_file_line_limit');
  assert.equal(readBackendSlice(text('x'.repeat(4 * 1024 * 1024 + 1))).error, 'backend_file_size_limit');
  assert.equal(readBackendSlice(input, -1.5, 1.9).content, '0');
});

test('binary values bypass line pagination and backend failures retain their stable error', () => {
  const content = new Uint8Array([0, 10, 255]);
  assert.deepEqual(readBackendSlice({ data: { content, mimeType: 'image/png' } }, 100, 0), { content, mimeType: 'image/png' });
  assert.deepEqual(readBackendSlice({ data: { content: 'base64', mimeType: 'image/png' } }), { content: 'base64', mimeType: 'image/png' });
  assert.deepEqual(readBackendSlice({ error: 'permission_denied' }), { error: 'permission_denied' });
  assert.deepEqual(readBackendSlice({}), { error: 'backend_file_format_unsupported' });
});
