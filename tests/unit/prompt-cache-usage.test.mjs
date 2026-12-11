import assert from 'node:assert/strict';
import test from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

const options = {platform:'node',tempDir:'.runtime/test-bundles'};
const [{MetricsService},{summarizePromptCacheUsage},{createUsageAccumulator,updateUsageAccumulator}] = await Promise.all([
  importTypeScriptModule('src/main/services/metrics-service.ts',options),
  importTypeScriptModule('src/main/services/deep-agent/prompt-cache-usage.ts',options),
  importTypeScriptModule('src/main/services/deep-agent/stream-usage-accumulator.ts',options)
]);

const usage = (inputTokens,cacheReadTokens,cacheCreationTokens,outputTokens = 6) =>
  ({inputTokens,cacheReadTokens,cacheCreationTokens,outputTokens,totalTokens:inputTokens===null||outputTokens===null?null:inputTokens+outputTokens});

test('cache ratio uses the measured inclusive total only; omitted cache data does not count as a miss', () => {
  const metrics = new MetricsService();
  const value = name => metrics.query({name})[0]?.value;
  const measured = summarizePromptCacheUsage([usage(1000,600,100),usage(500,0,0),usage(900,null,null),usage(200,180,90)]);
  assert.deepEqual(measured,{input_tokens:1500,observed_calls:2,unreported_calls:2,cache_read_tokens:600,cache_creation_tokens:100});
  metrics.recordPromptCacheMetrics(measured);
  assert.equal(value('prompt_cache_hit_ratio'),0.4);
  assert.equal(value('prompt_cache_nonread_input_tokens'),900);
  assert.equal(value('prompt_cache_uncached_input_tokens'),800);
  assert.equal(value('prompt_cache_unreported_calls'),2);
  const zero = new MetricsService();
  zero.recordPromptCacheMetrics(summarizePromptCacheUsage([usage(1000,0,null)]));
  assert.equal(zero.query({name:'prompt_cache_hit_ratio'})[0].value,0);
  assert.equal(zero.query({name:'prompt_cache_uncached_input_tokens'}).length,0);
  const unknown = new MetricsService();
  unknown.recordPromptCacheMetrics(summarizePromptCacheUsage([usage(1000,null,null)]));
  assert.equal(unknown.query({name:'prompt_cache_hit_ratio'}).length,0);
});

test('per-call usage snapshots update in constant space per event without rescanning prior calls', () => {
  const state = createUsageAccumulator();
  updateUsageAccumulator(state,'a',usage(100,0,5,20));
  updateUsageAccumulator(state,'b',usage(40,null,null,8));
  // A correction replaces fields; a partial snapshot does not erase prior known data.
  state.callUsage.values = () => assert.fail('incremental updates must not iterate the usage ledger');
  updateUsageAccumulator(state,'a',usage(null,null,4,18));
  updateUsageAccumulator(state,'b',usage(60,30,null,8));
  assert.deepEqual([state.inputTokens,state.outputTokens,state.cacheReadTokens,state.cacheCreationTokens],[160,26,30,4]);
  assert.deepEqual(state.callUsage.get('a'),{inputTokens:100,cacheReadTokens:0,cacheCreationTokens:4,outputTokens:18,totalTokens:120});
});
