import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {qasperDiagnostics} from '../../../evaluation/analysis/qasper.mjs';
import {evaluateCapabilityMcpChecks} from '../../../evaluation/lib/capability-mcp-verifier.mjs';
import {asyncProperty, fc, property} from '../../property-support.mjs';

asyncProperty(['45f64b6'], 'QASPER evidence is read only after complete text reaches the model as a tool message',
  [fc.string({minLength: 1, maxLength: 120}), fc.nat(200),
    fc.constantFrom('string', 'lines', 'blocks', 'non-text', 'missing-id', 'missing-text'),
    fc.constantFrom('tool', 'assistant', 'user'), fc.boolean()], async (text, split, shape, role, delivered) => {
    const directory = await mkdtemp(join(tmpdir(), 'roc-property-qasper-'));
    try {
      const paragraph = {id: 'p-evidence', section: 'Results', text: `Evidence: ${text}`};
      const source = JSON.stringify({paragraphs: [paragraph]}, null, 2);
      let content = source;
      if (shape === 'lines') content = source.split('\n').map((line, i) => `${i + 1}\t${line}`).join('\n');
      if (shape === 'blocks') content = [{type: 'text', text: source.slice(0, split)}, {type: 'text', text: source.slice(split)}];
      if (shape === 'non-text') content = [{type: 'image_url', text: source}];
      if (shape === 'missing-id') content = JSON.stringify({text: paragraph.text});
      if (shape === 'missing-text') content = JSON.stringify({id: paragraph.id});
      const events = [{type: 'event', event: {type: 'tool_result', output: source}},
        {type: 'request', body: {messages: delivered ? [{role, content}] : []}}];
      await writeFile(join(directory, 'transcript.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
      const diagnostics = qasperDiagnostics({visible: {paragraphs: [paragraph]}, references: [{type: 'boolean'}]},
        {answer: 'Yes', evidence: [paragraph.id]}, {answerF1: 1, evidenceF1: 1, citationValidity: 1}, null, directory);
      const expected = Number(delivered && role === 'tool' && ['string', 'lines', 'blocks'].includes(shape));
      assert.equal(diagnostics.evidenceReadCoverage, expected);
      assert.equal(diagnostics.labels.includes('evidence_not_fully_read'), expected === 0);
    } finally {await rm(directory, {recursive: true, force: true});}
  });

property(['8f04376'], 'MCP verifier counts only successful correlated calls with exact original values',
  [fc.string({unit: 'grapheme', minLength: 1, maxLength: 40}), fc.jsonValue(),
    fc.array(fc.record({success: fc.boolean(), correlated: fc.boolean(), sameKey: fc.boolean(), sameValue: fc.boolean()}), {maxLength: 30}),
    fc.boolean(), fc.nat(30), fc.nat(30)], (key, value, variants, valid, low, high) => {
    // Keep length within the public schema's Unicode-codepoint limit.
    key = [...key].slice(0, 128).join('');
    const min = Math.min(low, high), max = Math.max(low, high);
    const calls = variants.map((variant, index) => ({id: `call-${index}`, name: 'lookup_record',
      status: variant.success ? 'success' : 'error', peerId: variant.correlated ? 'peer' : null,
      rpcId: variant.correlated ? index : null, args: {key: variant.sameKey ? key : `${key}-other`},
      value: variant.sameValue ? value : {different: value}}));
    const expected = valid ? variants.flatMap((variant, index) => variant.success && variant.correlated
      && variant.sameKey && variant.sameValue ? [`call-${index}`] : []) : [];
    const [result] = evaluateCapabilityMcpChecks([{id: 'original-value', kind: 'mcp', name: 'lookup_record', args: {key}, value, min, max}],
      {status: valid ? 'valid' : 'invalid', calls, evidence: [{path: 'wire.jsonl'}]});
    assert.equal(result.observed.count, expected.length);
    assert.deepEqual(result.observed.callIds, expected);
    assert.equal(result.passed, valid && expected.length >= min && expected.length <= max);
    assert.deepEqual(result.evidence, ['wire.jsonl']);
  });
