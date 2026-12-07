import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {after} from 'node:test';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {z as z3} from 'zod/v3';
import {z as z4} from 'zod';
import {fc, property, asyncProperty} from '../../property-support.mjs';

await mkdir(resolve('.runtime/tmp'), {recursive: true});
const directory = await mkdtemp(resolve('.runtime/tmp/core-runtime-properties-'));
after(() => rm(directory, {recursive: true, force: true}));
const modules = {
  lifecycle: 'src/main/plugins/agent/active-run-lifecycle.ts', queue: 'src/main/plugins/agent/chat-run-event-queue.ts',
  recovery: 'src/main/plugins/agent/recovery-policy.ts', shell: 'src/main/services/deep-agent/shell-policy-core.ts',
  redaction: 'src/main/services/error-redaction.ts', stream: 'src/main/services/deep-agent/stream-consumers.ts',
  outcome: 'src/main/services/deep-agent/outcome-text.ts', capacity: 'src/main/services/deep-agent/context/context-capacity.ts',
  manifest: 'src/main/plugins/agent/run-capability-manifest.ts', contracts: 'src/main/plugins/mcp/mcp-tool-contract.ts',
  errors: 'src/main/services/errors.ts'
};
await build({stdin: {contents: Object.entries(modules).map(([name, path]) => `export * as ${name} from './${path}';`).join('\n'),
  resolveDir: process.cwd(), loader: 'ts'}, outfile: join(directory, 'api.mjs'), platform: 'node', format: 'esm',
  packages: 'external', bundle: true, logLevel: 'silent'});
const {lifecycle, queue, recovery, shell, redaction, stream, outcome, capacity, manifest, contracts, errors} =
  await import(pathToFileURL(join(directory, 'api.mjs')).href);

const identifier = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
const text = fc.string({maxLength: 80});

property(['e1a910e'], 'recovery duration is measured from the first failure at any absolute run age', [
  fc.integer({min: 3_600_000, max: 1_000_000_000_000}), fc.integer({min: 0, max: 900_000}),
  fc.integer({min: 1, max: 4})
], (firstFailureAtMs, elapsed, attempt) => {
  const strategy = {maxAttempts: 4, baseDelayMs: 0, conditions: new Set(['network']), useCheckpointResume: true};
  const decide = at => recovery.toRecoveryDecision({failure: {code: 'provider_network_error', message: 'fetch failed', retryable: true},
    attempt, strategy, firstFailureAtMs: at, nowMs: at + elapsed});
  const decision = decide(firstFailureAtMs);
  const comparable = result => result.action === 'fail'
    ? {...result, finalFailure: {...result.finalFailure, timestamp: 0}}
    : result; // Wall-clock time describes creation of the diagnostic, not retry eligibility.
  assert.deepEqual(comparable(decision), comparable(decide(0)));
  assert.equal(decision.action, elapsed < 600_000 ? 'recover' : 'fail');
  if (elapsed >= 600_000) assert.equal(decision.reason, 'time_exhausted');
});

asyncProperty(['2b56021', '2d6b6b9', 'a79943a'], 'shutdown aborts every run and clears interrupts before joining work in any settlement order', [
  fc.uniqueArray(fc.record({id: identifier, reject: fc.boolean(), interrupts: fc.integer({min: 1, max: 5}), order: fc.integer()}),
    {selector: item => item.id, minLength: 1, maxLength: 12})
], async specs => {
  const rejected = [], releases = [], pending = new Map(), controllers = new Map();
  const active = new lifecycle.AgentActiveRunLifecycle((error, id) => {rejected.push(id);}, {
    begin() { const slot = releases.length; releases.push(0); return () => {releases[slot]++;}; }
  });
  for (const spec of specs) {
    const controller = new AbortController(), deferred = Promise.withResolvers();
    controllers.set(spec.id, controller); pending.set(spec.id, deferred);
    active.activate({runId: spec.id, threadId: spec.id, request: {}, abortController: controller});
    active.replacePendingInterrupts(spec.id, Array.from({length: spec.interrupts}, (_, index) => ({id: `${index}`})));
    active.trackPendingRun(spec.id, deferred.promise);
  }
  let settled = false;
  const shutdown = active.shutdown();
  shutdown.then(() => {settled = true;});
  assert.equal(active.shutdown(), shutdown);
  for (const spec of specs) {
    assert.equal(active.isActive(spec.id), false);
    assert.equal(active.findActiveRun(spec.id), null);
    assert.equal(active.readPendingInterrupts(spec.id), undefined);
    assert.equal(controllers.get(spec.id).signal.aborted, true);
  }
  await nextTurn();
  assert.equal(settled, false, 'shutdown must still own unfinished executions');
  for (const spec of [...specs].sort((a, b) => a.order - b.order)) {
    const deferred = pending.get(spec.id);
    if (spec.reject) deferred.reject(new Error(`failure:${spec.id}`)); else deferred.resolve();
  }
  await shutdown;
  assert.deepEqual(rejected.sort(), specs.filter(item => item.reject).map(item => item.id).sort());
  assert.ok(releases.every(count => count === 1), 'each activity lease is released exactly once');
  for (const spec of specs) {
    assert.equal(active.hasPendingRun(spec.id), false);
    active.finish(spec.id);
  }
  assert.throws(() => active.activate({runId: 'late'}), /agent_runtime_shutting_down/);
});

asyncProperty(['d182c7d'], 'scheduled sync and async failures retain their pending slot until recovery settles', [
  fc.array(fc.record({kind: fc.constantFrom('sync', 'async'), recoveryThrows: fc.boolean()}), {minLength: 1, maxLength: 8})
], async specs => {
  const entered = specs.map(() => Promise.withResolvers()), recovered = specs.map(() => Promise.withResolvers());
  const observed = [], released = [];
  const active = new lifecycle.AgentActiveRunLifecycle(async (error, runId) => {
    const index = Number(runId);
    observed.push(error.message); entered[index].resolve();
    await recovered[index].promise;
    if (specs[index].recoveryThrows) throw new Error('recovery_failed');
  }, {begin() {const slot = released.length; released.push(0); return () => {released[slot]++;};}});
  specs.forEach((spec, index) => active.schedule(String(index), spec.kind === 'sync'
    ? () => {throw new Error(`scheduled:${index}`);}
    : async () => {await Promise.resolve(); throw new Error(`scheduled:${index}`);}));
  try {
    await Promise.all(entered.map(value => value.promise));
    specs.forEach((_, index) => assert.equal(active.hasPendingRun(String(index)), true));
    const shutdown = active.shutdown();
    let done = false; shutdown.then(() => {done = true;});
    await nextTurn(); assert.equal(done, false);
    recovered.forEach(value => value.resolve());
    await shutdown;
    assert.deepEqual(observed.sort(), specs.map((_, index) => `scheduled:${index}`).sort());
    assert.ok(released.every(count => count === 1));
  } finally {recovered.forEach(value => value.resolve()); await active.shutdown();}
});

asyncProperty(['48cdd01'], 'event queue drains the accepted prefix before reporting explicit failure or overflow', [
  fc.array(text, {minLength: 1, maxLength: 30}), fc.integer({min: 1, max: 15}), fc.boolean(),
  fc.array(fc.boolean(), {minLength: 1, maxLength: 30})
], async (texts, limit, explicitFailure, consume) => {
  const events = texts.map((value, index) => ({type: 'assistant_block', runId: 'run',
    block: {kind: 'text', phase: 'delta', blockId: `block:${index}`, text: value}}));
  const actual = queue.createChatRunEventQueue({maxEvents: limit});
  const iterator = actual[Symbol.asyncIterator](), accepted = [], delivered = [];
  let overflow = false;
  for (const [index, event] of events.entries()) {
    if (!actual.push(event)) {overflow = true; break;}
    accepted.push(event);
    if (consume[index % consume.length]) delivered.push((await iterator.next()).value);
  }
  const failure = new Error('generated_failure');
  if (explicitFailure || overflow) actual.fail(failure); else actual.close();
  let terminal;
  for (;;) {
    try {const step = await iterator.next(); if (step.done) break; delivered.push(step.value);}
    catch (error) {terminal = error; break;}
  }
  assert.deepEqual(delivered, accepted);
  if (overflow) assert.match(terminal.message, /chat_run_event_queue_overflow/);
  else if (explicitFailure) assert.equal(terminal, failure);
  else assert.equal(terminal, undefined);
  assert.equal(actual.push(events[0]), false);
  assert.equal(actual.stats().queuedEventCount, 0);
  assert.equal(actual.stats().queuedBytes, 0);
});

property(['a09d63e'], 'shell policy classifies command positions and reports the matching execution profile', [
  fc.constantFrom('isolated_read', 'isolated_write', 'trusted_host'), identifier,
  fc.constantFrom('rm', 'touch', 'mkdir', 'cp', 'mv'), fc.constantFrom('; ', ' && ', '\n', ' | ')
], (profile, name, mutation, separator) => {
  const tool = {isolated_read: 'run_isolated_read_command', isolated_write: 'run_shell_command', trusted_host: 'run_trusted_host_command'}[profile];
  for (const command of [`cat ${name}`, `ls ${name}`, `git ls-files ${name}`, `rg 'mention rm ${name}'`,
    `git commit -m 'mention ${mutation} ${name}'`]) {
    assert.deepEqual(shell.evaluateShellPolicy({profile, command}), {verdict: 'allow'});
    assert.deepEqual(shell.evaluateShellPolicy({profile, command: `  ${command}  `, allowedCommands: [command]}), {verdict: 'allow'});
  }
  for (const command of [`${mutation} ${name}`, `echo ok${separator}${mutation} ${name}`, `git rm ${name}`, `echo ok > ${name}`]) {
    const verdict = shell.evaluateShellPolicy({profile, command});
    assert.equal(verdict.reason, 'shell_file_operation_forbidden');
    assert.ok(verdict.message.startsWith(tool));
  }
  assert.equal(shell.evaluateShellPolicy({profile, command: `cat /workspace/${name}`}).reason, 'virtual_workspace_path');
  assert.equal(shell.evaluateShellPolicy({profile, command: `cat /workspaces/${name}`}).verdict, 'allow');
  assert.equal(shell.evaluateShellPolicy({profile, command: `cat ${name}`, allowedCommands: []}).reason, 'background_shell_command_not_pre_authorized');
});

property(['ae86cb7'], 'credential redaction preserves scientific compound words and removes standalone credentials', [
  fc.array(fc.constantFrom('task-specific', 'task-oriented', 'risk-aware', 'mask-based', 'sketch-driven'), {minLength: 1, maxLength: 12}),
  fc.stringMatching(/^[A-Za-z0-9]{12,35}$/), fc.constantFrom('(', 'api_key=', 'credential: ', 'Bearer ')
], (compounds, secret, prefix) => {
  const science = compounds.join(' '), credential = `sk-${secret}`;
  const original = `${science}; ${prefix}${credential}${prefix === '(' ? ')' : ''}`;
  const result = redaction.redactErrorText(original);
  assert.ok(result.startsWith(`${science}; `));
  assert.ok(!result.includes(credential));
  assert.ok(result.includes('[REDACTED]'));
});

function manifestInput(server, projectId = null) {
  return {mode: 'chat', deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', mcpServers: server ? [server] : [],
    skills: [], workflowHint: null, requestedCapabilities: {mcpServers: server ? [server.id] : [], skills: []}, researchProjectId: projectId};
}
const serverBase = {enabled: true, transport: 'http', status: 'ready', riskLevel: 'medium', url: 'https://example.test/mcp', tools: 1};

asyncProperty(['fcbbd51'], 'missing generated MCP contracts give actionable immutable failures and bind after discovery', [
  identifier, fc.uniqueArray(identifier.map(value => `remote_${value}`), {minLength: 1, maxLength: 8}), fc.nat()
], async (serverId, names, missingIndex) => {
  const server = {...serverBase, id: serverId, name: `Service ${serverId}`, allowedTools: names};
  const compiled = manifest.compileRunCapabilityManifest(manifestInput(server)).manifest;
  const before = structuredClone(compiled), missing = names[missingIndex % names.length];
  const discovered = names.map(name => contracts.createMcpToolContract({serverId, remoteToolName: name,
    runtimeToolName: `${serverId}_${name}`, transport: 'http', description: 'Generated lookup.',
    inputSchema: {type: 'object', properties: {query: {type: 'string'}}, required: ['query']}}));
  const failure = await errors.wrapIpc(() => manifest.bindMcpToolContracts(compiled, discovered.filter(item => item.remoteToolName !== missing)));
  assert.equal(failure.ok, false);
  assert.equal(failure.error.code, 'mcp_tool_contract_missing');
  assert.equal(failure.error.category, 'validation');
  assert.equal(failure.error.retryable, false);
  assert.ok(failure.error.message.includes(server.name));
  assert.ok(failure.error.message.includes(missing));
  assert.match(failure.error.userAction, /URL.*允许工具/u);
  assert.deepEqual(compiled, before);
  const bound = manifest.bindMcpToolContracts(compiled, discovered);
  assert.equal(manifest.isRunCapabilityManifestIntegrityValid(bound), true);
  assert.deepEqual(bound.tools.filter(tool => tool.provenance.kind === 'mcp').map(tool => tool.mcpContract.remoteToolName).sort(), [...names].sort());
});

const researchNames = manifest.compileRunCapabilityManifest(manifestInput(null, 'project')).manifest.tools
  .filter(tool => tool.canonicalIdentity.startsWith('research:')).map(tool => tool.modelVisibleName);
property(['65fe263'], 'every registered research tool name is reserved against external MCP impersonation', [
  fc.constantFrom(...researchNames), identifier, fc.boolean()
], (name, serverId, hasProject) => {
  const server = {...serverBase, id: serverId, name: serverId, allowedTools: [name]};
  assert.throws(() => manifest.compileRunCapabilityManifest(manifestInput(server, hasProject ? 'project' : null)),
    error => error.message.includes(`run_capability_model_visible_name_reserved:${name}`));
});

asyncProperty(['3b8acb7'], 'stream summaries retain only counts while every generated text delta is emitted', [
  fc.array(fc.record({kind: fc.constantFrom('text', 'reasoning'), text: fc.string({maxLength: 2048})}), {minLength: 1, maxLength: 90})
], async deltas => {
  const state = stream.createStreamConsumerState({usageAccumulator: stream.createUsageAccumulator()}), emitted = [];
  async function* events() {for (const delta of deltas) yield {type: 'assistant_delta', ...delta, scope: null};}
  await stream.consumeDeepAgentEventStream({events: events(), state, runId: 'generated', callbacks: {emitRuntimeEvent(event) {emitted.push(event.block.text);}}});
  assert.deepEqual(emitted, deltas.map(delta => delta.text));
  for (const [kind, field] of [['text', 'assistantText'], ['reasoning', 'reasoningText']]) {
    const selected = deltas.filter(delta => delta.kind === kind);
    assert.deepEqual(state[field], {chunks: selected.length, characters: selected.reduce((sum, item) => sum + item.text.length, 0),
      hasContent: selected.some(delta => /\S/u.test(delta.text))});
    assert.deepEqual(Object.keys(state[field]).sort(), ['characters', 'chunks', 'hasContent']);
  }
  assert.ok(JSON.stringify(state).length < 1500, 'retained state size is independent of text payload');
});

property(['3b8acb7'], 'outcome collector releases consumed fragments and reconstructs arbitrary chunk boundaries', [
  identifier, fc.string({minLength: 1, maxLength: 2000}), fc.array(fc.integer({min: 1, max: 50}), {minLength: 1, maxLength: 30})
], (hook, answer, widths) => {
  const collector = outcome.createOutcomeTextCollector([`HOOK:${hook}`]);
  const content = `HOOK:${hook}\nANSWER:${answer}`;
  for (let offset = 0, index = 0; offset < content.length; index++) {
    const width = widths[index % widths.length]; collector.push(content.slice(offset, offset + width)); offset += width;
  }
  const oneShot = outcome.createOutcomeTextCollector([`HOOK:${hook}`]);
  oneShot.push(content);
  const expected = oneShot.finish();
  assert.equal(expected, `ANSWER:${answer}`);
  assert.equal(collector.finish(), expected);
  assert.equal(collector.finish(), '');
}, {examples: [['a', ' ', [1]], ['a', 'x', [6, 1, 8]]]});

property(['3b8acb7'], 'outcome capacity rejects overflow without corrupting previously accepted generated content', [
  fc.integer({min: 1, max: 128}), fc.constantFrom('a', '中', '🧪')
], (overflow, unit) => {
  const collector = outcome.createOutcomeTextCollector([]);
  const accepted = unit.repeat(Math.floor(outcome.maxOutcomeTextCharacters / unit.length));
  collector.push(accepted);
  assert.throws(() => collector.push('x'.repeat(overflow)), error => error.code === 'agent_output_memory_limit' && !error.retryable);
  assert.equal(collector.finish(), accepted);
}, {numRuns: 8});

property(['4d5ea75'], 'tool schema normalization interoperates with generated Zod 3 and Zod 4 object contracts', [
  fc.uniqueArray(identifier, {minLength: 1, maxLength: 8}), fc.integer({min: 0, max: 10}), fc.boolean()
], (names, minimum, optional) => {
  for (const z of [z3, z4]) {
    const shape = Object.fromEntries(names.map((name, index) => [name, index % 2 ? z.number().int().min(minimum)
      : optional ? z.string().optional() : z.string()]));
    const normalized = capacity.normalizeToolSchema(z.object(shape));
    assert.equal(normalized.type, 'object');
    assert.deepEqual(Object.keys(normalized.properties).sort(), [...names].sort());
    names.forEach((name, index) => {
      assert.equal(normalized.properties[name].type, index % 2 ? 'integer' : 'string');
      assert.equal((normalized.required ?? []).includes(name), Boolean(index % 2) || !optional);
    });
    assert.doesNotThrow(() => JSON.stringify(normalized));
    assert.equal(JSON.stringify(normalized).includes('_def'), false);
  }
  for (const unchanged of [null, undefined, {type: 'object', properties: {generated: {type: 'string'}}}]) {
    assert.deepEqual(capacity.normalizeToolSchema(unchanged), unchanged);
  }
});
