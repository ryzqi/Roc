import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api;
before(async () => {
  api = await importTypeScriptModule('src/shared/doi-identifier.ts', {platform: 'node'});
});

test('normalizes plain DOI values and doi prefixes', () => {
  assert.equal(api.normalizeDoiIdentifier('10.1000/ABC'), '10.1000/abc');
  assert.equal(api.normalizeDoiIdentifier(' DOI: 10.1000/ABC '), '10.1000/abc');
});

test('normalizes only official DOI URLs', () => {
  assert.equal(api.normalizeDoiIdentifier('https://doi.org/10.1000/ABC'), '10.1000/abc');
  assert.equal(api.normalizeDoiIdentifier('https://dx.doi.org/10.1000/ABC'), '10.1000/abc');
  assert.equal(api.normalizeDoiIdentifier('https://www.doi.org/10.1000/ABC'), '10.1000/abc');
  assert.equal(api.normalizeDoiIdentifier('https://example.com/10.1000/ABC'), null);
});

test('rejects malformed, decorated, or control-character DOI input', () => {
  assert.equal(api.normalizeDoiIdentifier(''), null);
  assert.equal(api.normalizeDoiIdentifier('10.1000'), null);
  assert.equal(api.normalizeDoiIdentifier('10.1000/ABC\nother'), null);
  assert.equal(api.normalizeDoiIdentifier('10.1000/ABC\u0001'), null);
  assert.equal(api.normalizeDoiIdentifier('https://doi.org/10.1000/ABC?download=1'), null);
  assert.equal(api.normalizeDoiIdentifier('https://user@doi.org/10.1000/ABC'), null);
});
