import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AIMessage, HumanMessage, ToolMessage } from '@langchain/core/messages';
import { Tiktoken } from 'js-tiktoken/lite';
import * as esbuild from 'esbuild';

const contextCapacitySource = 'src/main/services/deep-agent/context/context-capacity.ts';
const rankNames = ['gpt2', 'r50k_base', 'p50k_base', 'p50k_edit', 'cl100k_base', 'o200k_base'];
const exactSamples = {
  english: ['The quick brown fox jumps over the lazy dog. Token counting should preserve punctuation and whitespace.', 18],
  chinese: ['在正式的 OpenAI 端点上，token 计数应按模型加载对应的编码。', 22],
  code: ['function add(a: number, b: number): number { return a + b; }\nconsole.log(add(21, 21));', 27],
  toolJson: [JSON.stringify({
    name: 'search_docs',
    description: 'Search indexed research documents.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1 } },
      required: ['query'],
      additionalProperties: false
    }
  }), 49]
};

let directory;
let api;
let compiledSource;

before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-context-capacity-'));
  symlinkSync(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
  const outfile = join(directory, 'context-capacity.mjs');
  await esbuild.build({
    entryPoints: [contextCapacitySource],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    logLevel: 'silent'
  });
  compiledSource = readFileSync(outfile, 'utf8');
  api = await import(outfile);
});

after(() => rmSync(directory, { recursive: true, force: true }));

function counter(overrides = {}) {
  return api.createContextTokenCounter({
    modelId: 'gpt-4o',
    providerType: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    ...overrides
  });
}

test('compiled tokenizer imports lite code and exposes each rank as a separate dynamic import', () => {
  assert.match(compiledSource, /import\(["']js-tiktoken\/lite["']\)/u);
  assert.doesNotMatch(compiledSource, /import\(["']js-tiktoken["']\)/u);
  for (const rank of rankNames) {
    assert.match(compiledSource, new RegExp(`import\\(["']js-tiktoken/ranks/${rank}["']\\)`, 'u'));
  }
});

test('cold gpt-4o counting resolves only the model-selected ranks module', () => {
  const loaderPath = join(directory, 'trace-rank-imports.mjs');
  const runnerPath = join(directory, 'trace-rank-selection.mjs');
  const tracePath = join(directory, 'rank-imports.txt');
  writeFileSync(loaderPath, `
    import { appendFileSync } from 'node:fs';
    export async function resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('js-tiktoken/ranks/')) appendFileSync(process.env.ROC_TOKENIZER_RANK_TRACE, specifier + '\\n');
      return nextResolve(specifier, context);
    }
  `);
  writeFileSync(runnerPath, `
    import assert from 'node:assert/strict';
    import { createContextTokenCounter } from './context-capacity.mjs';
    const counter = createContextTokenCounter({ modelId: 'gpt-4o', providerType: 'openai_compatible', baseUrl: 'https://api.openai.com/v1' });
    const result = await counter.countText('first exact count');
    assert.equal(result.estimated, false);
  `);
  const result = spawnSync(process.execPath, ['--experimental-loader', loaderPath, runnerPath], {
    cwd: directory,
    encoding: 'utf8',
    env: { ...process.env, ROC_TOKENIZER_RANK_TRACE: tracePath }
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.deepEqual(readFileSync(tracePath, 'utf8').trim().split('\n'), ['js-tiktoken/ranks/o200k_base']);
});

test('concurrent first counts across counters return exact cl100k text counts', async () => {
  const counters = Array.from({ length: 8 }, () => counter({ modelId: 'gpt-3.5-turbo' }));
  const results = await Promise.all(counters.map((instance) => instance.countText('Parallel tokenizer initialization should be exact.')));
  assert.deepEqual(results.map((result) => result.estimated), Array(8).fill(false));
  assert.equal(new Set(results.map((result) => result.tokens)).size, 1);
});

test('official counters preserve whitespace-sensitive exact counts', async () => {
  for (const modelId of ['gpt-3.5-turbo', 'gpt-4o']) {
    const instance = counter({ modelId });
    assert.deepEqual(await instance.countText(' \uFEFFa'), { estimated: false, tokens: 3 });
    assert.deepEqual(await instance.countText(' \t\uFEFF'), { estimated: false, tokens: 2 });
    assert.deepEqual(await instance.countText(' \uFEFFa'.repeat(1000)), { estimated: false, tokens: 3000 });
  }
});

test('a failed lazy ranks import can be retried with the same counter', () => {
  const loaderPath = join(directory, 'fail-one-rank-load.mjs');
  const runnerPath = join(directory, 'retry-rank-load.mjs');
  writeFileSync(loaderPath, `
    let failNextRankLoad = true;
    export async function resolve(specifier, context, nextResolve) {
      if (specifier === 'js-tiktoken/ranks/p50k_base' && failNextRankLoad) {
        failNextRankLoad = false;
        throw new Error('transient_rank_import_failure');
      }
      return nextResolve(specifier, context);
    }
  `);
  writeFileSync(runnerPath, `
    import assert from 'node:assert/strict';
    import { createContextTokenCounter } from './context-capacity.mjs';
    const counter = createContextTokenCounter({ modelId: 'text-davinci-003', providerType: 'openai_compatible', baseUrl: 'https://api.openai.com/v1' });
    await assert.rejects(counter.countText('first rank load'), /transient_rank_import_failure/u);
    const result = await counter.countText('retry rank load');
    assert.equal(result.estimated, false);
    assert.ok(result.tokens > 0);
  `);
  const result = spawnSync(process.execPath, ['--experimental-loader', loaderPath, runnerPath], {
    cwd: directory,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});

test('official gpt-4o counts English, Chinese, code and tool JSON exactly', async () => {
  const instance = counter();
  for (const [text, tokens] of Object.values(exactSamples)) {
    assert.deepEqual(await instance.countText(text), { estimated: false, tokens });
  }
  assert.equal(instance.wasEstimated(), false);
});

test('cached text counts stay exact while message framing remains estimated', async () => {
  const instance = counter();
  const first = await instance.countText(exactSamples.english[0]);
  assert.strictEqual(await instance.countText(exactSamples.english[0]), first);
  assert.equal(instance.wasEstimated(), false);

  const messageCount = await instance.countMessages([new HumanMessage('Summarize the attached result.')]);
  assert.equal(messageCount.estimated, true);
  assert.ok(messageCount.tokens > 8);
  assert.equal(instance.wasEstimated(), true);
});

test('repeated long histories reuse token counts across usage and compaction checks', async (t) => {
  const encode = t.mock.method(Tiktoken.prototype, 'encode');
  const instance = counter();
  const messages = Array.from({ length: 256 }, (_, index) => new HumanMessage({
    id: `history-${index}`,
    content: `Observation ${index}: preserve evidence, uncertainty, and reproducible results.`
  }));
  const expected = await instance.countMessages(messages);
  const initialCalls = encode.mock.callCount();
  assert.equal(initialCalls, messages.length);

  assert.deepEqual(await instance.countMessages(messages), expected);
  assert.deepEqual(await instance.countMessages([...messages]), expected);
  assert.equal(encode.mock.callCount(), initialCalls, 'unchanged history must not be tokenized again');

  const appended = new HumanMessage({ id: 'next-turn', content: 'Now compare the measurements.' });
  const next = await instance.countMessages([...messages, appended]);
  assert.ok(next.tokens > expected.tokens);
  assert.equal(encode.mock.callCount(), initialCalls + 1, 'only the appended message needs tokenization');
});

test('cached message counts reflect nested tool and message edits', async () => {
  const instance = counter();
  const messages = [
    new AIMessage({ id: 'assistant', content: 'Checking evidence.', additional_kwargs: { note: 'initial' },
      tool_calls: [{ id: 'call-1', name: 'search', args: { query: 'initial' } }] }),
    new ToolMessage({ id: 'tool', content: [{ type: 'text', text: 'Initial result.' }],
      tool_call_id: 'call-1', name: 'search', status: 'success' })
  ];
  const edits = [
    () => { messages[0].content = 'Updated evidence and a longer explanation.'; },
    () => { messages[0].tool_calls[0].args.query = 'expanded multilingual evidence 中文'; },
    () => { messages[0].additional_kwargs.note = 'changed metadata with extra details'; },
    () => { messages[0].invalid_tool_calls = [{ name: 'search', args: '{', error: 'invalid input' }]; },
    () => { messages[1].content[0].text = 'Changed tool result with additional observations.'; },
    () => { messages[1].tool_call_id = 'different-call'; messages[1].name = 'read_evidence'; },
    () => { messages[1].status = 'error'; messages[1].id = 'updated-tool-result'; }
  ];
  await instance.countMessages(messages);
  for (const edit of edits) {
    edit();
    assert.deepEqual(await instance.countMessages(messages), await counter().countMessages(messages));
  }
});

test('message projection failures do not leave unhandled tokenization promises', async (t) => {
  const instance = counter();
  await instance.countText('Load tokenizer before checking concurrent failures.');
  t.mock.method(Tiktoken.prototype, 'encode', () => { throw new Error('tokenization_failed'); });
  const additional = {};
  additional.self = additional;
  await assert.rejects(instance.countMessages([
    new HumanMessage('An uncached message before the invalid projection.'),
    new HumanMessage({ content: 'Invalid metadata.', additional_kwargs: additional })
  ]), /circular/iu);
  await new Promise(resolve => setImmediate(resolve));
});

test('text caching bounds retained bytes and counts concurrent duplicate entries once', async (t) => {
  const encode = t.mock.method(Tiktoken.prototype, 'encode', () => [1]);
  const instance = counter();
  const body = `${'文'.repeat(Math.floor((128 * 1024 - 4) / 3))}x`;
  const text = (index) => `${String(index).padStart(4, '0')}${body}`;
  assert.equal(Buffer.byteLength(text(0), 'utf8'), 128 * 1024);
  const concurrent = await Promise.all(Array.from({ length: 80 }, () => instance.countText(text(0))));
  assert.equal(encode.mock.callCount(), 1, 'a concurrent wave must not encode identical cached text repeatedly');
  assert.ok(concurrent.every(count => count === concurrent[0]));
  for (let index = 1; index < 64; index++) await instance.countText(text(index));
  const calls = encode.mock.callCount();
  await instance.countText(text(0));
  assert.equal(encode.mock.callCount(), calls, 'duplicates must not consume the retained-byte budget');
  await instance.countText(text(64));
  await instance.countText(text(0));
  assert.equal(encode.mock.callCount(), calls + 2, 'the oldest entry is evicted after 8 MiB of text');

  const oversized = `${text(65)}x`;
  await instance.countText(oversized);
  await instance.countText(oversized);
  assert.equal(encode.mock.callCount(), calls + 4, 'oversized individual texts must remain uncached');
});

test('text caching also bounds the number of small entries', async (t) => {
  const encode = t.mock.method(Tiktoken.prototype, 'encode', () => [1]);
  const instance = counter();
  for (let index = 0; index <= 1024; index++) await instance.countText(`entry-${index}`);
  const calls = encode.mock.callCount();
  await instance.countText('entry-1024');
  assert.equal(encode.mock.callCount(), calls);
  await instance.countText('entry-0');
  assert.equal(encode.mock.callCount(), calls + 1);
});

test('estimated models use conservative per-script counts and retain headroom on token-dense inputs', async () => {
  const instance = counter({modelId: 'deepseek', baseUrl: 'https://gateway.example/v1'});
  for (const text of ['The quick brown fox jumps over the lazy dog. '.repeat(100), '研究资料与验证进展'.repeat(200)]) {
    const cost = await instance.countText(text);
    assert.equal(cost.estimated, true);
    assert.ok(cost.tokens < Buffer.byteLength(text) * 0.65);
    assert.ok(cost.tokens >= (await counter().countText(text)).tokens);
  }
  const json = JSON.stringify({rows: Array(300).fill({a: 'f7f162ac3a1527ed', index: 24680})});
  assert.ok((await instance.countText(json)).tokens >= (await counter().countText(json)).tokens);
  assert.ok((await instance.countText('😶'.repeat(200))).tokens >= 400);
});

test('unknown models and non-official providers keep conservative byte estimates on tiny inputs', async () => {
  const unknownModel = counter({ modelId: 'unmapped-openai-model' });
  assert.deepEqual(await unknownModel.countText('unknown model'), {
    estimated: true,
    tokens: Buffer.byteLength('unknown model', 'utf8')
  });

  for (const providerInput of [
    { providerType: 'anthropic', baseUrl: null },
    { providerType: 'openai_compatible', baseUrl: 'https://gateway.example/v1' }
  ]) {
    const otherProvider = counter(providerInput);
    assert.deepEqual(await otherProvider.countText('abc'), { estimated: true, tokens: 3 });
    assert.equal(otherProvider.wasEstimated(), true);
  }
});

test('dormant MCP schemas do not prevent bootstrapping, but selected frames still pay their exact schema overhead', async () => {
  const tokenCounter = counter({baseUrl: 'https://provider.example/v1'});
  const contextWindowTokens = 8_192;
  const parentPrompt = 'Find and read the relevant project files.';
  const childPrompt = 'Check only the sources and explain conclusions. '.repeat(30);
  const read = {name: 'read_file', description: 'Read a workspace file.', schema: {type: 'object',
    properties: {file_path: {type: 'string'}}, required: ['file_path']}};
  const mcpTools = Array.from({length: 120}, (_, n) => ({
    name: `mcp_${n}`, description: 'Read a data catalog fixture.',
    schema: {type: 'object', properties: {reportId: {type: 'string',
      enum: Array.from({length: 18}, (_, id) => `catalog_public_research_report_${n}_${id}`)}}}
  }));
  const exact = {contextWindowTokens, counter: tokenCounter, systemPrompt: childPrompt};
  const expected = await api.deriveContextCapacityProfile({...exact, tools: [read]});
  await assert.rejects(api.deriveContextCapacityProfile({...exact, tools: [read, ...mcpTools]}), /context_capacity_profile_invalid/);
  const bootstrap = await api.deriveBootstrapContextCapacityProfile({contextWindowTokens, counter: tokenCounter,
    systemPrompts: [parentPrompt, childPrompt], tools: [read, ...mcpTools],
    deferredToolNames: new Set(mcpTools.map(tool => tool.name))});
  assert.deepEqual(bootstrap, expected);
  const selected = await api.deriveContextCapacityProfile({...exact, tools: [read, ...mcpTools.slice(0, 7)]});
  assert.ok(selected.modelInputTokens < bootstrap.modelInputTokens);
});
