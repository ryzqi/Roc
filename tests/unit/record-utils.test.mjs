import assert from 'node:assert/strict';
import {before, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api, summaryContract;
before(async () => {
  [api, summaryContract] = await Promise.all([
    importTypeScriptModule('src/main/services/deep-agent/record-utils.ts', {platform: 'node'}),
    importTypeScriptModule('src/shared/schemas/context-summary.ts', {platform: 'node'})
  ]);
});

test('shared record guard accepts objects and rejects null and arrays', () => {
  assert.equal(api.isRecord({value: true}), true);
  assert.equal(api.isRecord(null), false);
  assert.equal(api.isRecord([]), false);
  assert.equal(api.readRecordValue([], 'length'), undefined);
});

test('stream summary detection uses the canonical schema and tag', () => {
  const summary = {
    goal: 'Continue the task.',
    facts: [],
    decisions: [],
    filesTouched: [],
    toolEvidence: [],
    verification: [],
    openQuestions: [],
    nextActions: []
  };
  assert.equal(api.classifyStreamedAssistantText(JSON.stringify(summary)), 'non_assistant');
  assert.equal(api.isSummarizationMessage({tags: [summaryContract.contextSummaryTag]}), true);
  assert.deepEqual(summaryContract.contextSummaryKeys, Object.keys(summaryContract.contextSummarySchema.shape));
});

test('internal digest identity is recognized without suppressing quoted syntax', () => {
  assert.equal(api.isSummarizationMessage({id:summaryContract.contextDigestMessageId}), true);
  assert.equal(api.isSummarizationMessage({additional_kwargs:{forge_message_type:'forge:context_digest'}}), true);
  const quoted = {role:'assistant',id:'quoted-example',content:'<roc_context_digest>example</roc_context_digest>'};
  assert.equal(api.isSummarizationMessage(quoted), false);
  assert.equal(api.classifyStreamedAssistantText(quoted.content), 'assistant');
});
