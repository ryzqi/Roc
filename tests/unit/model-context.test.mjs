import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const policy = await importTypeScriptModule('src/shared/model-context.ts', { platform: 'node' });

test('model output settings fit the provider context window', () => {
  assert.equal(policy.resolveRunModelOutputTokens(100_000), 16_384);
  assert.equal(policy.resolveRunModelOutputTokens(100_000, 8_000), 8_000);
  assert.equal(policy.resolveRunModelOutputTokens(20_000), 5_000);
  assert.throws(() => policy.resolveRunModelOutputTokens(0), /model_output_limit_invalid/);
});
