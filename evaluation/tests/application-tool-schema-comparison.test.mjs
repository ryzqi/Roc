import assert from 'node:assert/strict';
import {test} from 'node:test';
import {hash} from '../lib/common.mjs';
import {fixedApplicationToolSchemaHash} from '../lib/application-verifier.mjs';

const menu = (...names) => names.map(name => ({type: 'function', function: {name, parameters: {type: 'object'}}}));
const round = (requestIndex, tools) => ({requestIndex, tools, schemaHash: hash(tools)});

test('wire trajectory growth is not a new tool schema', () => {
  const tools = menu('read_file');
  const short = [round(0, tools)], long = [round(0, tools), round(2, tools), round(4, tools)];
  assert.notEqual(hash(short), hash(long));
  assert.equal(fixedApplicationToolSchemaHash(short), hash(tools));
  assert.equal(fixedApplicationToolSchemaHash(long), hash(tools));
  assert.equal(fixedApplicationToolSchemaHash([round(1, [])]), hash([]), 'observed empty menu differs from missing evidence');
});

test('changing a tool, its schema, or the menu cannot earn fixed-schema comparability', () => {
  const tools = menu('read_file');
  const edited = structuredClone(tools);
  edited[0].function.parameters.required = ['file_path'];
  assert.equal(fixedApplicationToolSchemaHash([round(0, tools), round(1, menu('read_file', 'write_file'))]), null);
  assert.equal(fixedApplicationToolSchemaHash([round(0, tools), round(1, edited)]), null);
  assert.equal(fixedApplicationToolSchemaHash([round(0, tools), {...round(1, tools), tools: edited}]), null);
  assert.equal(fixedApplicationToolSchemaHash([]), null);
});
