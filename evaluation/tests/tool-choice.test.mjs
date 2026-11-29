import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash } from '../lib/common.mjs';
import { scoreToolChoice } from '../lib/tool-choice.mjs';

const parameters = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] };
const schemas = ['search', 'read', 'unneeded'].map(name => ({ type: 'function', function: { name, parameters } }));
const call = (name, args = '{"query":"test"}') => ({ type: 'function', function: { name, arguments: args } });
function trace(...rounds) {
  const transcript = [], responses = [];
  for (const [index, calls] of rounds.entries()) {
    const request = { tools: schemas, messages: [{ role: 'user', content: 'Find the source.' }] };
    const response = { choices: [{ message: { role: 'assistant', tool_calls: calls } }] };
    const requestHash = hash(request);
    transcript.push({ type: 'request', index, requestHash, body: request });
    responses.push({ request: index + 1, requestHash, responseHash: hash(response), body: response });
  }
  return [transcript, responses];
}

test('tool-choice scoring checks no-call answers, dependencies, arguments and trace integrity', async () => {
  assert.equal((await scoreToolChoice(...trace([]), { steps: [] })).toolChoicePassed, true);
  const expectation = { steps: [['search'], ['read']] };
  assert.equal((await scoreToolChoice(...trace([call('search')], [call('read')]), expectation)).toolChoicePassed, true);
  const incorrect = trace([call('search', '{"query":1}'), call('hidden')], [call('search'), call('read'), call('unneeded')]);
  const score = await scoreToolChoice(...incorrect, expectation);
  assert.equal(score.firstToolCorrect, false);
  assert.equal(score.matchedSteps, 1);
  assert.equal(score.invalidCalls, 2);
  assert.equal(score.unnecessaryCalls, 2);
  assert.equal(score.toolChoicePassed, false);
  incorrect[1][0].requestHash = 'forged';
  await assert.rejects(scoreToolChoice(...incorrect, expectation), /tool_choice_trace_binding_invalid/u);
});
