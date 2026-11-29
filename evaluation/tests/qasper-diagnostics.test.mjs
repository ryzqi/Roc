import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gradeQasper } from '../lib/qasper.mjs';
import { testArtifacts } from './test-artifacts.mjs';

const root = testArtifacts('qasper-diagnostics');
const paragraph = { id: 'p0', section: 'Results', text: 'Task-specific dialogs use task-oriented transitions.' };
const task = { visible: { paragraphs: [paragraph] },
  references: [{ answer: 'Yes', evidence: [paragraph.text], type: 'boolean' }] };
const output = JSON.stringify({ answer: 'Yes', evidence: ['p0'] });
const source = JSON.stringify({ title: 'Scientific paper', paragraphs: [paragraph] }, null, 2);

function grade(name, messages, extraEvents = []) {
  const directory = join(root, name);
  mkdirSync(directory);
  const trace = [...extraEvents, { type: 'request', body: { messages } }];
  writeFileSync(join(directory, 'transcript.jsonl'), trace.map(value => JSON.stringify(value)).join('\n') + '\n');
  return gradeQasper(task, output, { directory });
}

for (const [name, content] of [
  ['string', source.split('\n').map((line, index) => `${index + 1}\t${line}`).join('\n')],
  ['production-text-block', [{ type: 'text', text: `@@ lines 1-9 of 9 @@\n${source}` }]],
  ['ordered-text-blocks', [{ type: 'text', text: source.slice(0, 50) }, { type: 'text', text: source.slice(50) }]]
]) {
  test(`QASPER read coverage recognizes ${name} delivered in a model tool message`, () => {
    const result = grade(name, [{ role: 'tool', tool_call_id: 'paper-read', content }]);
    assert.deepEqual(result.metrics, { answerF1: 1, evidenceF1: 1, citationValidity: 1 });
    assert.equal(result.diagnostics.evidenceReadCoverage, 1);
    assert.equal(result.diagnostics.labels.includes('evidence_not_fully_read'), false);
  });
}

for (const [name, messages, events] of [
  ['unread-input', [{ role: 'user', content: 'Read the paper.' }], []],
  ['assistant-echo', [{ role: 'assistant', content: source }], []],
  ['undelivered-tool-result', [{ role: 'user', content: 'Read the paper.' }],
    [{ type: 'event', event: { type: 'tool_result', output: source } }]],
  ['missing-paragraph-id', [{ role: 'tool', content: JSON.stringify({ text: paragraph.text }) }], []],
  ['missing-paragraph-text', [{ role: 'tool', content: JSON.stringify({ id: paragraph.id }) }], []],
  ['non-text-block', [{ role: 'tool', content: [{ type: 'image_url', text: source }] }], []]
]) {
  test(`QASPER read coverage excludes ${name} from model-delivered evidence`, () => {
    const result = grade(name, messages, events);
    assert.deepEqual(result.metrics, { answerF1: 1, evidenceF1: 1, citationValidity: 1 });
    assert.equal(result.diagnostics.evidenceReadCoverage, 0);
    assert.equal(result.diagnostics.labels.includes('evidence_not_fully_read'), true);
  });
}
