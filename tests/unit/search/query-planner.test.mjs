import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importTypeScriptModule} from '../../../scripts/lib/bundle-ts.mjs';

const {planSearch} = await importTypeScriptModule('src/main/services/search/routing/query-planner.ts', {platform: 'node'});
const {createDefaultSearchConfig} = await importTypeScriptModule('src/main/services/search/config/search-config-defaults.ts', {platform: 'node'});
const request = {query: 'architecture', intent: 'general', depth: 'basic', maxResults: 5};

test('ordinary search follows priorities without academic, reader or unregistered providers', () => {
  const config = createDefaultSearchConfig();
  config.providers.searxng.enabled = true;
  assert.deepEqual(planSearch(request, config, ['tavily', 'firecrawl', 'exa']).providers, ['tavily', 'firecrawl', 'exa']);
  config.providers.firecrawl.priority = 1;
  config.providers.tavily.enabled = false;
  assert.deepEqual(planSearch(request, config, ['tavily', 'firecrawl', 'exa', 'arxiv', 'direct']).providers, ['firecrawl', 'exa']);
  assert.deepEqual(planSearch(request, config, []).providers, []);
  assert.deepEqual(planSearch(request, config).providers, ['firecrawl', 'exa', 'searxng']);
});

test('semantic preference respects disablement and all other filters are carried through', () => {
  const config = createDefaultSearchConfig();
  const input = {...request, intent: 'semantic', includeDomains: ['docs.example.com'], excludeDomains: ['old.example.com'], timeRange: 'week', language: 'en'};
  const plan = planSearch(input, config);
  assert.deepEqual(plan.providers, ['exa', 'tavily', 'firecrawl']);
  assert.deepEqual(plan.request, input);
  config.providers.exa.enabled = false;
  assert.deepEqual(planSearch(input, config).providers, ['tavily', 'firecrawl']);
  plan.request.includeDomains[0] = 'mutated.com';
  assert.equal(input.includeDomains[0], 'docs.example.com');
});

test('advanced web requests explicitly downgrade while academic remains independently planned', () => {
  const config = createDefaultSearchConfig();
  const web = planSearch({...request, depth: 'advanced'}, config);
  assert.equal(web.request.depth, 'basic');
  assert.equal(web.warnings.length, 1);
  const academic = planSearch({...request, depth: 'advanced', intent: 'academic'}, config);
  assert.equal(academic.domain, 'academic');
  assert.equal(academic.request.depth, 'advanced');
  assert.deepEqual(academic.providers, []);
  assert.deepEqual(academic.warnings, []);
});
