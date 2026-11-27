import test from 'node:test';
import assert from 'node:assert/strict';
import {inferProviderType} from '../../src/renderer/settings/provider-inference.ts';

test('protocol recognition accepts known hosts and local Ollama only', () => {
  for (const [endpoint, expected] of [
    ['https://api.openai.com/v1', 'openai_compatible'], ['api.anthropic.com', 'anthropic_compatible'],
    ['https://openrouter.ai/api/v1', 'openrouter'], ['http://localhost:11434/v1', 'ollama'],
    ['http://[::1]:11434', 'ollama'], ['https://integrate.api.nvidia.com/v1', 'nvidia'],
    ['https://api.openai.com.example.org', null], ['https://example.org:11434', null],
    ['http://127.0.0.1:8080', null], ['', null], ['https://', null]
  ]) assert.equal(inferProviderType(endpoint), expected, endpoint);
});

test('key inference requires a known prefix and does not override a recognized endpoint', () => {
  assert.equal(inferProviderType('', 'sk-ant-example'), 'anthropic_compatible');
  assert.equal(inferProviderType('', 'sk-or-v1-example'), 'openrouter');
  assert.equal(inferProviderType('https://api.openai.com', 'sk-ant-example'), 'openai_compatible');
  assert.equal(inferProviderType('https://proxy.example', 'sk-unknown'), null);
});
