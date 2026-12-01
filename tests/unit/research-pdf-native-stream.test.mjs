import {before, test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
let api, budget;
before(async () => {
  api = await importTypeScriptModule('src/main/plugins/research/pdf-native-stream.ts', {platform: 'node'});
  budget = await importTypeScriptModule('src/main/plugins/research/pdf-work-budget.ts', {platform: 'node'});
});
const chunk = (items, styles = {}) => ({items, styles, lang: 'en'});
function page(chunks) {
  let index = 0, cancelled = 0;
  return {streamTextContent: () => new ReadableStream({pull(controller) {
    if (index < chunks.length) controller.enqueue(chunks[index++]);
    else controller.close();
  }, cancel() {cancelled++;}}, {highWaterMark: 0}), cancelled: () => cancelled, read: () => index};
}
test('incremental extraction preserves item order, styles and language', async () => {
  const chunks = [chunk([{str: 'a'}, {type: 'beginMarkedContent'}], {a: {fontFamily: 'serif'}}), chunk([{str: 'b'}])];
  const source = page(chunks), result = await api.readBoundedPdfText(source);
  assert.deepEqual(result.items, chunks.flatMap(chunk => chunk.items));
  assert.equal(result.styles.a.fontFamily, 'serif'); assert.equal(result.lang, 'en'); assert.equal(source.cancelled(), 0);
});
test('limits cancel upstream before the next chunk and before item materialization', async () => {
  for (const chunks of [[chunk(Array(100001).fill({str: ''})), chunk([])],
    [chunk([{str: 'x'.repeat(8 * 1024 ** 2 + 1)}]), chunk([])]]) {
    const source = page(chunks);
    await assert.rejects(api.readBoundedPdfText(source), /research_pdf_native_(?:item|text)_limit/);
    assert.equal(source.read(), 1); assert.equal(source.cancelled(), 1);
  }
});
test('cancellation interrupts a pending stream and document totals span pages', async () => {
  const controller = new AbortController(); let cancelled = 0;
  const source = {streamTextContent: () => new ReadableStream({cancel() {cancelled++;}})};
  const pending = api.readBoundedPdfText(source, controller.signal);
  controller.abort(); await assert.rejects(pending, {name: 'AbortError'}); assert.equal(cancelled, 1);
  const cumulative = budget.createPdfNativeBudget();
  cumulative.account(500000, 0);
  await assert.rejects(api.readBoundedPdfText(page([chunk([{str: 'next page'}])]), undefined, cumulative), /research_pdf_native_document_limit/);
});
