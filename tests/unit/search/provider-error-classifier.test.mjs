import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {classifyProviderHttpError, parseRetryAfter, classifyProviderTransportError} = await importTypeScriptModule(
  'src/main/services/search/errors/error-classifier.ts', {platform: 'node'});

test('HTTP classification keeps credential, account quota and availability failures separate', () => {
  for (const [status, expected] of [[401, 'invalid_key'], [403, 'provider_forbidden'],
    [429, 'account_rate_limited'], [402, 'account_quota_exhausted'], [432, 'account_quota_exhausted'],
    [500, 'provider_unavailable'], [503, 'provider_unavailable'], [504, 'network_timeout'], [400, 'invalid_request']]) {
    assert.equal(classifyProviderHttpError({providerId: 'tavily', status}).kind, expected);
  }
  assert.equal(classifyProviderHttpError({providerId: 'exa', status: 432}).kind, 'invalid_request');
  assert.equal(classifyProviderHttpError({providerId: 'tavily', status: 429, rateLimitScope: 'key'}).kind, 'key_rate_limited');
  assert.equal(classifyProviderHttpError({providerId: 'firecrawl', status: 429, quotaExhausted: true}).kind,
    'account_quota_exhausted');
});

test('Retry-After seconds and dates take precedence without shortening long provider cooldown', () => {
  const now = Date.parse('2026-12-05T00:00:00Z');
  assert.equal(parseRetryAfter('12', now), 12_000);
  assert.equal(parseRetryAfter('0', now), 0);
  assert.equal(parseRetryAfter('Sat, 05 Dec 2026 00:01:00 GMT', now), 60_000);
  assert.equal(parseRetryAfter('172800', now), 172_800_000);
  assert.equal(parseRetryAfter('not a date', now), null);
  assert.equal(parseRetryAfter('', now), null);
  assert.equal(parseRetryAfter('-5', now), null);
});

test('raw upstream bodies and network secrets never appear in classified errors', () => {
  const transport = classifyProviderTransportError(new Error('https://secret-api-key@example.test/?token=secret'));
  assert.equal(transport.kind, 'provider_unavailable');
  assert.ok(!JSON.stringify(transport).includes('secret'));
  assert.ok(!transport.message.includes('secret'));
  const jina = classifyProviderHttpError({providerId: 'jina', status: 401, upstreamCode: '40103'});
  assert.equal(jina.upstreamCode, '40103');
  assert.equal(classifyProviderHttpError({providerId: 'jina', status: 401, upstreamCode: 'sk-secret'}).upstreamCode, null);
});
