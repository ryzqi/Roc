import assert from 'node:assert/strict';
import {after} from 'node:test';
import {mkdtemp, mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {readFileSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setImmediate as nextTurn, setTimeout as delay} from 'node:timers/promises';
import {AIMessage, HumanMessage, SystemMessage, ToolMessage} from '@langchain/core/messages';
import {build} from 'esbuild';
import {fc, asyncProperty} from '../../property-support.mjs';

await mkdir(resolve('.runtime/tmp'), {recursive: true});
const directory = await mkdtemp(resolve('.runtime/tmp/core-service-properties-'));
after(() => rm(directory, {recursive: true, force: true}));
await build({stdin: {contents: `
  export {ShellExecutionService} from './src/main/services/shell-execution-service';
  export {shellExecutionResultSchema} from './src/shared/schemas/ipc-workspace';
  export {createMcpClientAdapter} from './src/main/plugins/mcp/mcp-client-adapter';
  export * from './tests/unit/fixtures/logging-test-api';
  export {runContextCompaction} from './src/main/services/deep-agent/context/context-compaction-pipeline';
  export {formatContextArtifactLocator} from './src/main/services/deep-agent/context/context-artifact-store';
  export {setFault, getClosed, getOpened} from 'property-artifact-fs';
`, resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'api.mjs'), platform: 'node', format: 'esm',
bundle: true, packages: 'external', logLevel: 'silent', plugins: [{name: 'property-artifact-faults', setup(builder) {
  builder.onResolve({filter: /^(node:fs|property-artifact-fs)$/}, args => {
    if (args.path === 'property-artifact-fs' || /shell-(execution-service|output-artifact)\.ts$/.test(args.importer)) {
      return {path: 'property-artifact-fs', namespace: 'property-artifact'};
    }
  });
  builder.onLoad({filter: /.*/, namespace: 'property-artifact'}, () => ({loader: 'js', contents: `
    import * as fs from 'node:fs';
    export * from 'node:fs';
    let fault, closed = 0, opened = 0;
    export function setFault(value) {fault = value; closed = 0; opened = 0;}
    export function getClosed() {return closed;}
    export function getOpened() {return opened;}
    const failure = code => Object.assign(new Error(code + ': artifact unavailable'), {code});
    export function createWriteStream(path, options) {
      if (fault === 'create') throw failure('EMFILE');
      return fs.createWriteStream(path, {...options, fs: {...fs,
        open(...args) {const callback = args.pop(); fs.open(...args, (error, fd) => {if (!error) opened++; callback(error, fd);});},
        write(...args) {if (fault === 'write') return queueMicrotask(() => args.at(-1)(failure('ENOSPC'))); fs.write(...args);},
        writev(...args) {if (fault === 'write') return queueMicrotask(() => args.at(-1)(failure('ENOSPC'))); fs.writev(...args);},
        close(fd, callback) {fs.close(fd, error => {closed++; callback(error ?? (fault === 'close' ? failure('EIO') : null));});}
      }});
    }
    export function rmSync(...args) {if (fault === 'cleanup') throw failure('EACCES'); return fs.rmSync(...args);}
    export function writeFileSync(...args) {if (fault === 'write') throw failure('ENOSPC'); return fs.writeFileSync(...args);}
  `}));
}}]});
const api = await import(pathToFileURL(join(directory, 'api.mjs')).href);
const identifier = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
const marker = fc.stringMatching(/^[a-z]{8,24}$/);

asyncProperty(['97b5f8a'], 'artifact stream faults preserve generated child output, exit code and bounded capture without leaked files', [
  fc.constantFrom('create', 'write', 'close'), marker, fc.integer({min: 70_000, max: 180_000}),
  fc.integer({min: 0, max: 30}), fc.boolean()
], async (fault, value, size, exitCode, stderrFirst) => {
  const root = await mkdtemp(join(directory, 'shell-'));
  const teeDir = join(root, 'artifacts');
  api.setFault(fault);
  const service = new api.ShellExecutionService({}, {getExecutionMetadata: () => ({teeDir})}, {});
  const stdout = value.repeat(Math.ceil(size / value.length)).slice(0, size);
  const stderr = `diagnostic:${value}`;
  // Generate the same large output in the child rather than exceeding per-argument OS limits.
  const writes = [`process.stdout.write(${JSON.stringify(value)}.repeat(${Math.ceil(size / value.length)}).slice(0,${size}))`,
    `process.stderr.write(${JSON.stringify(stderr)})`];
  if (stderrFirst) writes.reverse();
  try {
    const result = await service.execFileAsync(process.execPath, ['-e', `${writes.join(';')};process.exitCode=${exitCode}`], root);
    assert.equal(result.exitCode, exitCode);
    assert.ok(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 64 * 1024);
    assert.ok(stdout.startsWith(result.stdout));
    assert.ok(stderr.startsWith(result.stderr));
    assert.ok(result.stdout.length > 0);
    assert.equal(result.truncated, true);
    assert.equal(result.teePath, undefined);
    assert.match(result.artifactError, new RegExp({create: 'EMFILE', write: 'ENOSPC', close: 'EIO'}[fault]));
    const ipcResult = {...result, command: 'generated child', normalizedCommand: 'generated child', cwd: root, usedRtk: false, durationMs: 0};
    assert.deepEqual(api.shellExecutionResultSchema.parse(ipcResult), ipcResult);
    assert.deepEqual(await readdir(teeDir), []);
    assert.equal(api.getOpened(), api.getClosed());
  } finally {api.setFault(); await rm(root, {recursive: true, force: true});}
}, {numRuns: 24});

asyncProperty(['97b5f8a'], 'an unavailable artifact directory never suppresses a generated shell result or overwrites the blocking file', [
  marker, fc.integer({min: 0, max: 20})
], async (value, exitCode) => {
  const root = await mkdtemp(join(directory, 'shell-dir-')), teeDir = join(root, 'blocked');
  const sentinel = `retained:${value}`;
  api.setFault();
  await writeFile(teeDir, sentinel);
  const service = new api.ShellExecutionService({}, {getExecutionMetadata: () => ({teeDir})}, {});
  try {
    const result = await service.executeAsync({command: `printf '%s' '${value}'; exit ${exitCode}`, cwd: root, source: 'terminal'});
    assert.equal(result.stdout, value);
    assert.equal(result.exitCode, exitCode);
    assert.match(result.artifactError, /EEXIST|ENOTDIR/);
    assert.equal(await readFile(teeDir, 'utf8'), sentinel);
    assert.equal(result.teePath, undefined);
  } finally {await rm(root, {recursive: true, force: true});}
}, {numRuns: 20});

function receipts(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}
async function waitForInitialize(path) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const event = receipts(path).find(item => item.event === 'initialize');
    if (event) return event.pid;
    await delay(5);
  }
  throw new Error('property_mcp_initialization_timeout');
}
function server(id, path, initializeDelayMs = 0) {
  return {id, name: `Fixture ${id}`, enabled: true, transport: 'stdio', riskLevel: 'medium',
    command: `"${process.execPath}" "${resolve('tests/fixtures/mcp/receipt-server.mjs')}" "${path}" "${initializeDelayMs}"`,
    allowedTools: ['query'], status: 'ready', tools: 1};
}
async function stopFixture(adapter, pid) {
  await adapter.close().catch(() => undefined);
  if (pid !== undefined) {
    try {process.kill(pid, 'SIGTERM');} catch (error) {if (error.code !== 'ESRCH') throw error;}
  }
}
async function waitForProcessExit(pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {process.kill(pid, 0);} catch (error) {if (error.code === 'ESRCH') return; throw error;}
    await delay(5);
  }
  assert.fail(`fixture process ${pid} still alive after MCP cleanup`);
}

asyncProperty(['3774b14', '7fd03e7'], 'MCP shutdown joins pending initialization and earlier releases for generated cleanup orders', [
  identifier, identifier, fc.constantFrom('release-close', 'release-release-close', 'close-release', 'close-close'),
  fc.integer({min: 1500, max: 4000})
], async (serverId, runId, order, initializeDelayMs) => {
  const root = await mkdtemp(join(directory, 'mcp-race-')), path = join(root, 'receipts.jsonl');
  const adapter = api.createMcpClientAdapter();
  let pid;
  try {
    const loading = adapter.loadTools(runId, [server(serverId, path, initializeDelayMs)], new AbortController().signal);
    // Install the rejection observer before cancellation can win the race.
    const loadResult = loading.then(value => ({value}), error => ({error}));
    pid = await waitForInitialize(path);
    const releases = [];
    let releaseSettled = false;
    if (order.startsWith('release')) {
      releases.push(adapter.release(runId).then(() => {releaseSettled = true;}));
      if (order === 'release-release-close') releases.push(adapter.release(runId));
    }
    const closing = adapter.close();
    assert.equal(adapter.close(), closing);
    if (order === 'close-release') releases.push(adapter.release(runId));
    await closing;
    if (order.startsWith('release')) assert.equal(releaseSettled, true, 'close must join a release already in flight');
    await Promise.all(releases);
    const result = await loadResult;
    assert.match(result.error?.message ?? 'unexpected successful load', /mcp_initialization_aborted|mcp_session_released/);
    await waitForProcessExit(pid);
    await assert.rejects(adapter.loadTools(`${runId}:late`, [], new AbortController().signal), /mcp_adapter_closed/);
  } finally {await stopFixture(adapter, pid); await rm(root, {recursive: true, force: true});}
}, {numRuns: 12});

asyncProperty(['9a37e5b'], 'discovered MCP names and contracts preserve generated server identity through actual calls', [
  identifier, identifier, fc.uniqueArray(identifier, {minLength: 1, maxLength: 6})
], async (serverId, runId, requests) => {
  const root = await mkdtemp(join(directory, 'mcp-name-')), path = join(root, 'receipts.jsonl');
  const adapter = api.createMcpClientAdapter();
  let pid;
  try {
    const tools = await adapter.loadTools(runId, [server(serverId, path)], new AbortController().signal);
    pid = receipts(path).find(item => item.event === 'started').pid;
    assert.deepEqual(tools.map(tool => tool.name), [`${serverId}_query`]);
    const query = tools[0];
    assert.equal(query.metadata.mcpContract.runtimeToolName, `${serverId}_query`);
    assert.equal(query.metadata.mcpContract.serverId, serverId);
    assert.equal(query.metadata.mcpContract.remoteToolName, 'query');
    for (const requestId of requests) await query.invoke({requestId});
    assert.deepEqual(receipts(path).filter(item => item.event === 'query').map(item => item.requestId), requests);
    await adapter.release(runId);
    await waitForProcessExit(pid);
  } finally {await stopFixture(adapter, pid); await rm(root, {recursive: true, force: true});}
}, {numRuns: 12});

asyncProperty(['7f99e69'], 'concurrent and detached logs retain their generated correlations while recursively redacting private payloads', [
  fc.uniqueArray(fc.record({id: identifier, secret: marker, turns: fc.integer({min: 0, max: 4})}),
    {selector: item => item.id, minLength: 2, maxLength: 8})
], async specs => {
  const root = await mkdtemp(join(directory, 'logging-')), logsDir = join(root, 'logs');
  const app = new api.LogService({logsDir});
  app.initialize(); api.setLogService(app);
  const plugin = app.createPluginLogger('@roc/plugin-agent'), perf = new api.PerformanceObserverService(), detached = [];
  try {
    await Promise.all(specs.map(spec => api.withLogContext({traceId: `trace:${spec.id}`, requestId: `request:${spec.id}`,
      runId: spec.id, threadId: `thread:${spec.id}`}, async () => {
      detached.push({id: spec.id, run: api.captureLogContext()});
      for (let turn = 0; turn < spec.turns; turn++) await nextTurn();
      assert.throws(() => perf.observeSql('agent', 'query-hash-only', () => {throw new Error(`query-contents:${spec.secret}`);}));
      api.logAgentRunEvent(plugin, {type: 'assistant_block', runId: spec.id,
        block: {kind: 'tool_call', phase: 'start', name: 'fixture_tool', callId: spec.id, input: {text: `tool-input:${spec.secret}`}}});
      const cyclic = {password: `password:${spec.secret}`}; cyclic.self = cyclic;
      plugin.event({level: 'info', eventName: 'property.record', message: `record:${spec.id}`,
        metadata: {nested: [{apiKey: `key:${spec.secret}`, accessToken: `token:${spec.secret}`}], cyclic}});
    })));
    // Invoke captures under a different live context to expose accidental context inheritance.
    await api.withLogContext({runId: 'foreign-context'}, async () => {
      for (const entry of [...detached].reverse()) entry.run(() => app.debug(`detached:${entry.id}`, {source: 'worker'}));
    });
    await app.close();
    const bytes = await readFile(join(logsDir, 'app.jsonl'), 'utf8');
    const events = bytes.trim().split('\n').map(JSON.parse);
    assert.deepEqual(await readdir(logsDir), ['app.jsonl']);
    assert.equal(events.length, specs.length * 4);
    for (const spec of specs) {
      const runEvents = events.filter(event => event.runId === spec.id);
      assert.deepEqual(runEvents.map(event => event.eventName).sort(), ['agent.tool.start', 'app.log', 'property.record', 'sqlite.query.failed']);
      for (const event of runEvents) {
        assert.equal(event.traceId, `trace:${spec.id}`); assert.equal(event.requestId, `request:${spec.id}`);
        assert.equal(event.threadId, `thread:${spec.id}`); assert.equal(event.schemaVersion, 1);
        assert.equal(new Date(event.timestamp).toISOString(), event.timestamp);
      }
      const structured = runEvents.find(event => event.eventName === 'property.record');
      assert.equal(structured.metadata.cyclic.self, '[CIRCULAR]');
      assert.deepEqual(structured.metadata.nested, [{apiKey: '[REDACTED]', accessToken: '[REDACTED]'}]);
      assert.ok(!bytes.includes(`query-contents:${spec.secret}`));
      assert.ok(!bytes.includes(`tool-input:${spec.secret}`));
      for (const prefix of ['password:', 'key:', 'token:']) assert.ok(!bytes.includes(`${prefix}${spec.secret}`));
    }
  } finally {api.setLogService(null); await app.close(); await rm(root, {recursive: true, force: true});}
}, {numRuns: 30});

asyncProperty(['3757740'], 'summary reduction preserves every persisted artifact locator after removing generated history groups', [
  fc.array(marker, {minLength: 2, maxLength: 7}), fc.nat(), fc.integer({min: 100, max: 300})
], async (values, choice, payloadSize) => {
  const persisted = [], stored = new Map(), measurements = [], events = [];
  const artifactStore = {
    persistArtifact(input) {
      const artifact = {...input, artifactId: `ctx_artifact_00000000-0000-0000-0000-${String(persisted.length + 1).padStart(12, '0')}`,
        sha256: String(persisted.length + 1).padStart(64, '0'), originalChars: input.content.length, preview: input.content.slice(0, 40),
        toolCallId: input.toolCallId ?? null, toolName: input.toolName ?? null, expiresAt: '2027-01-01T00:00:00.000Z'};
      persisted.push(artifact); stored.set(artifact.artifactId, artifact); return artifact;
    },
    readArtifact(input) {
      const artifact = stored.get(input.artifactId);
      return artifact?.sha256 === input.expectedSha256 && artifact.threadId === input.threadId && artifact.workspaceHash === input.workspaceHash ? artifact : null;
    }
  };
  const messages = [new SystemMessage('System context'), new HumanMessage(`Goal ${values[0]}`)];
  const atIteration = (message, iteration) => {
    message.additional_kwargs = {...message.additional_kwargs, forge_iteration_index: iteration}; return message;
  };
  for (const [index, value] of values.entries()) {
    messages.push(atIteration(new AIMessage({content: '', tool_calls: [{name: 'lookup', id: `call:${index}`, args: {query: value}, type: 'tool_call'}]}), index));
    messages.push(atIteration(new ToolMessage({name: 'lookup', tool_call_id: `call:${index}`, content: value.repeat(payloadSize)}), index));
  }
  // Two recent iterations protect the tail, leaving older paired history to shrink.
  messages.push(atIteration(new AIMessage('Recent reply'), values.length), atIteration(new AIMessage('Newest reply'), values.length + 1));
  const originals = messages.map(message => message.toDict());
  const retainedGroups = choice % values.length;
  let summaryCalls = 0, firstSummaryGroups;
  const result = await api.runContextCompaction({artifactStore, artifactRecoveryEnabled: true, messages,
    readControlState: () => ({acceptanceIds: [], acceptanceConditions: [], pendingEffects: [], pendingApprovals: [], pendingCorrections: []}),
    capacityProfile: {contextWindowTokens: 1000, modelInputTokens: 100, summaryInputTokens: 100,
      reservedOutputTokens: 0, systemToolOverheadTokens: 0, safetyMarginTokens: 0},
    emitEvent: event => events.push(event), mode: 'chat', model: {invoke: async () => assert.fail('supplied summarizer must be used')},
    runId: 'run', threadId: 'thread', workspaceHash: 'workspace-hash', workspacePath: '/project',
    sessionHistory: {recordPreCompactionFlush() {}}, toolResultPersistChars: 50,
    tokenCounter: {countText: async () => ({tokens: 0, estimated: false}), wasEstimated: () => false},
    countTokens: async candidate => {
      if (typeof candidate[0]?.content === 'string' && candidate[0].content.startsWith('Summarize old Roc runtime context')) {
        const envelope = JSON.parse(candidate[1].content), count = envelope.messages.filter(message => message.type === 'ai').length;
        firstSummaryGroups ??= count;
        measurements.push(count);
        return count > retainedGroups ? 101 : 90;
      }
      return 90;
    },
    summarize: async input => {
      summaryCalls++;
      assert.ok(firstSummaryGroups > retainedGroups, 'generated budget must force the reduction loop');
      assert.ok(input.messages.filter(message => message.type === 'ai').length <= retainedGroups);
      assert.deepEqual(input.artifactReferences, persisted.map(api.formatContextArtifactLocator));
      assert.equal(persisted.at(-1).kind, 'transcript');
      for (const locator of input.artifactReferences) assert.equal(locator.split('\n').length, 10, 'use compact locators without raw previews');
      return {goal: `Goal ${values[0]}`, facts: ['Evidence retained'], decisions: [], filesTouched: [], toolEvidence: [],
        verification: [], openQuestions: [], nextActions: ['Continue']};
    }
  });
  assert.equal(summaryCalls, 1);
  assert.ok(measurements.length >= 2);
  assert.deepEqual(messages.map(message => message.toDict()), originals, 'caller messages must remain unchanged');
  assert.ok(events.some(event => event.type === 'context_summary_completed'));
  const resultText = result.map(message => String(message.content)).join('\n');
  for (const artifact of persisted) assert.ok(resultText.includes(api.formatContextArtifactLocator(artifact)));
});
