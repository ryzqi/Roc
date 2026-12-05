import assert from 'node:assert/strict';
import {test} from 'node:test';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {searchRequestSchema} = await importTypeScriptModule('src/shared/search-request.ts', {platform: 'node'});

test('search intent is provider neutral and rejects credentials, billing switches and oversized queries', () => {
  assert.deepEqual(searchRequestSchema.parse({query: '  checkpoint  '}), {
    query: 'checkpoint', intent: 'general', depth: 'basic', maxResults: 5
  });
  for (const request of [
    {query: 'x', provider: 'exa'}, {query: 'x', apiKey: 'private'}, {query: 'x', billing: 'paid'},
    {query: 'x', maxResults: 11}, {query: 'x'.repeat(2001)}, {query: 'x', includeDomains: ['https://example.com/']},
    {query: 'x', includeDomains: ['127.0.0.1']}, {query: 'x', excludeDomains: ['example.com/private']}
  ]) assert.equal(searchRequestSchema.safeParse(request).success, false);
  assert.deepEqual(searchRequestSchema.parse({query: 'x', includeDomains: [' DOCS.EXAMPLE.COM ']}).includeDomains, ['docs.example.com']);
});
