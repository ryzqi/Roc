import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { z } from 'zod';
import Database from 'better-sqlite3';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';

let directory;
let api;
before(async () => {
  directory = mkdtempSync(join(tmpdir(), 'roc-tool-catalog-'));
  symlinkSync(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'), 'dir');
  const outfile = join(directory, 'catalog.mjs');
  await build({
    stdin: { contents: `
      export * from './src/main/services/deep-agent/tools/catalog';
      export * from './src/main/services/deep-agent/model-tool-exposure';
      export { RunUsageLedger } from './src/main/services/deep-agent/run-usage-ledger';
      export { RunUsageObserver } from './src/main/services/deep-agent/run-usage-observer';
      export { createRunUsageMiddleware } from './src/main/services/deep-agent/run-usage-middleware';
      export { applyAgentDatabaseSchema } from './src/main/infrastructure/database-schemas';
      export { createMcpToolContract } from './src/main/plugins/mcp/mcp-tool-contract';
      export { normalizeToolSchema } from './src/main/services/deep-agent/context/context-capacity';
      export { createResearchTools, RESEARCH_TOOL_DESCRIPTORS } from './src/main/plugins/agent/research-tools';
    `, resolveDir: process.cwd() },
    outfile, bundle: true, packages: 'external', platform: 'node', format: 'esm', logLevel: 'silent'
  });
  api = await import(outfile);
});
after(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });

function policy(name = 'lookup', overrides = {}) {
  return {
    canonicalIdentity: `builtin:${name}`, modelVisibleName: name, toolVersion: 'fixture-v1',
    provenance: { kind: 'builtin', source: 'roc' }, executionScopes: ['main', 'subagent'],
    riskLevel: 'low', effectClass: 'none', approvalPolicy: { kind: 'none' },
    idempotencyStrategy: 'none', reconcileStrategy: 'none', resourceScope: 'app', ...overrides
  };
}

function manifest(tools = [policy()]) {
  return {
    schemaVersion: 1, manifestHash: 'a'.repeat(64),
    requestedCapabilities: { mcpServers: [], skills: [] }, resolvedCapabilities: { mcpServers: [], skills: [] },
    skippedCapabilities: [], tools, skills: [], mcpServers: [], untrustedContextPolicy: 'external_content_reference_only'
  };
}

function runtime(name = 'lookup', overrides = {}) {
  return { name, description: `Read ${name}.`, schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }, ...overrides };
}

function discovery(fields) {
  return { modelMetadataSource: 'roc', toolCatalog: fields };
}

function mcpFixture() {
  const contract = api.createMcpToolContract({
    serverId: 'server', remoteToolName: 'lookup', runtimeToolName: 'server_lookup', transport: 'http',
    inputSchema: runtime().schema, description: 'Remote description.'
  });
  return {
    manifest: manifest([policy('lookup', {
      canonicalIdentity: 'mcp:server:lookup', provenance: { kind: 'mcp', serverId: 'server' },
      effectClass: 'external_call', idempotencyStrategy: 'tool_call', reconcileStrategy: 'manual_confirmation',
      approvalPolicy: { kind: 'required', allowedDecisions: ['approve', 'reject'] }, mcpContract: contract
    })]),
    runtime: runtime('server_lookup', { metadata: { mcpContract: contract } })
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertDeepFrozen(value) {
  if (value && typeof value === 'object') {
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) assertDeepFrozen(child);
  }
}

test('runtime policy rejects input and output drift without changing frozen authority', () => {
  const frozen = deepFreeze(manifest());
  const before = JSON.stringify(frozen);
  for (const changed of [runtime('lookup', { schema: z.object({ query: z.number() }) }),
    runtime('lookup', { metadata: { outputSchema: { type: 'string' } } })]) {
    const policy = api.createEffectiveToolPolicy(frozen, 'main', 'task');
    const catalog = policy.bindRuntimeTools([runtime()]);
    assert.deepEqual(policy.bindRuntimeTools([runtime()]), catalog);
    assert.deepEqual(policy.describeTool('lookup'), {...catalog.get('lookup'), exposureReason: 'fixed_group'});
    assert.throws(() => policy.bindRuntimeTools([changed]), /tool_catalog_runtime_drift:lookup/);
    assert.equal(JSON.stringify(frozen), before);
    assert.equal(policy.describeTool('lookup'), undefined, 'failed binding cannot retain a stale observation');
  }
});

test('catalog changes block resumed revisions and actual usage receipts retain the selected identity', async () => {
  const db = new Database(':memory:');
  try {
    api.applyAgentDatabaseSchema(db);
    db.exec(`
      INSERT INTO agent_threads(id,kind,title,goal,status,created_at,updated_at)
        VALUES ('thread','chat','Catalog','Catalog','active','2026-11-03','2026-11-03');
      INSERT INTO agent_runs(id,thread_id,run_number,user_input,status,started_at,enabled_capabilities_json,run_origin)
        VALUES ('run','thread',1,'Catalog','running','2026-11-03','{}','chat');
    `);
    const ledger = new api.RunUsageLedger(db);
    const authority = manifest([policy('read_file'), policy('select_tools')]);
    const effective = api.createEffectiveToolPolicy(authority, 'main', 'run', {initialGroup: 'known_file'});
    const definition = runtime('read_file');
    const definitions = [definition, effective.createSelectToolsTool()];
    effective.bindRuntimeTools(definitions);
    const frozen = { tools: definitions.map(value => ({name: value.name, ...effective.describeTool(value.name)})),
      toolGroups: effective.describeDiscovery() };
    const revision = ledger.freezeRevision('run', frozen);
    assert.equal(ledger.freezeRevision('run', JSON.parse(JSON.stringify(frozen))), revision);
    const changed = structuredClone(frozen);
    changed.tools[0].schemaHash = 'b'.repeat(64);
    assert.throws(() => ledger.freezeRevision('run', changed), /run_harness_revision_changed/);
    const limits = { policyVersion: 1, contextWindowTokens: 1000, maxOutputTokens: 250 };
    const observer = new api.RunUsageObserver(ledger, 'run', limits, revision);
    const usage = api.createRunUsageMiddleware(ledger, 'run', limits, observer, undefined, undefined, undefined, undefined, effective);
    const exposure = api.createRocToolExposureMiddleware(effective);
    await exposure.wrapModelCall({ tools: definitions, messages: [new HumanMessage('read_file')],
      systemMessage: new SystemMessage('system'), runtime: {} }, request => usage.wrapModelCall(request, async () => new AIMessage('ready')));
    await usage.wrapToolCall({ tool: definition, runtime: {}, toolCall: { id: 'lookup-call', name: 'read_file', args: { query: 'test' } } },
      async () => new ToolMessage({ tool_call_id: 'lookup-call', content: 'found' }));
    const rows = db.prepare('SELECT kind,envelope_json FROM agent_calls ORDER BY rowid').all();
    assert.deepEqual(rows.map(row => row.kind), ['model', 'tool']);
    const observation = effective.describeTool('read_file');
    for (const row of rows) {
      const envelope = JSON.parse(row.envelope_json);
      const actual = row.kind === 'model' ? envelope.visibleTools.find(t => t.name === 'read_file') : envelope;
      for (const [key, value] of Object.entries(observation)) assert.deepEqual(actual[key], value, key);
      if (row.kind === 'model') {
        assert.deepEqual(envelope.toolDiscovery, effective.describeDiscovery());
        assert.equal(envelope.toolDiscovery.mode, 'groups');
        assert.equal(envelope.toolDiscovery.group, 'known_file');
      }
    }
  } finally { db.close(); }
});

test('binds actual runtime descriptors and derives every permission field solely from the manifest', () => {
  const authority = policy('lookup', {
    executionScopes: ['main'], effectClass: 'workspace_mutation', resourceScope: 'workspace', riskLevel: 'high',
    approvalPolicy: { kind: 'required', allowedDecisions: ['approve', 'edit', 'reject'] },
    idempotencyStrategy: 'tool_call', reconcileStrategy: 'manual_confirmation'
  });
  const tool = runtime('lookup', { metadata: discovery({
    domain: 'files', taskTags: ['inspect'], aliases: ['look'],
    effectClass: 'none', executionScopes: ['main', 'subagent'], approvalPolicy: { kind: 'none' },
    id: 'forged', canonicalIdentity: 'forged', schemaHash: 'forged', resourceScope: 'network'
  }) });
  const catalog = api.createToolCatalog(manifest([authority]), [tool]);
  const descriptor = api.getToolDescriptor(catalog, authority.canonicalIdentity);
  for (const key of Object.keys(authority)) assert.deepEqual(descriptor[key], authority[key], key);
  assert.equal(descriptor.id, authority.canonicalIdentity);
  assert.equal(descriptor.name, tool.name);
  assert.equal(descriptor.description, tool.description);
  assert.deepEqual(descriptor.inputSchema, tool.schema);
  assert.equal(descriptor.domain, 'files');
  assert.equal(api.getToolDescriptor(catalog, 'look'), undefined);
  assert.equal(api.getToolDescriptor(catalog, 'lookup'), undefined);
  assert.equal(descriptor.schemaHash, api.normalizeCatalogToolSchema(tool.schema).hash);
});

test('rejects legacy missing tool versions and does not invent optional reconciliation contracts', () => {
  const authority = policy();
  delete authority.toolVersion;
  assert.throws(() => api.createToolCatalog(manifest([authority]), [runtime()]), /toolVersion/);
  const current = policy();
  delete current.reconcileStrategy;
  const descriptor = api.createToolCatalog(manifest([current]), [runtime()]).descriptors[0];
  assert.equal(descriptor.toolVersion, current.toolVersion);
  assert.equal(Object.hasOwn(descriptor, 'reconcileStrategy'), false);
  assert.deepEqual(descriptor.exemplars, []);
});

test('rejects manifest identity/name collisions and duplicate runtime identities', () => {
  assert.throws(() => api.createToolCatalog(manifest([policy('one'), policy('two', { canonicalIdentity: 'builtin:one' })]), []),
    /tool_catalog_identity_collision/);
  assert.throws(() => api.createToolCatalog(manifest([policy('one'), policy('one', { canonicalIdentity: 'builtin:two' })]), []),
    /tool_catalog_name_collision/);
  assert.throws(() => api.createToolCatalog(manifest(), [runtime(), runtime()]), /tool_catalog_runtime_name_collision/);
  assert.throws(() => api.createToolCatalog(manifest([policy(' ')]), []), /tool_catalog_identity_invalid/);
  const mcp = mcpFixture();
  assert.throws(() => api.createToolCatalog(mcp.manifest, [mcp.runtime, { ...mcp.runtime, name: 'lookup' }]),
    /tool_catalog_identity_collision/);
  const colliding = policy('server_lookup');
  for (const tools of [[...mcp.manifest.tools, colliding], [colliding, ...mcp.manifest.tools]]) {
    assert.throws(() => api.createToolCatalog(manifest(tools), []), /tool_catalog_name_collision/);
  }
});

test('rejects unauthorized tools, missing authorized runtime descriptors and missing descriptor fields', () => {
  assert.throws(() => api.createToolCatalog(manifest(), [runtime('other')]), /tool_catalog_tool_not_authorized:other/);
  assert.throws(() => api.createToolCatalog(manifest(), []), /tool_catalog_authorized_descriptor_missing:lookup/);
  assert.throws(() => api.createToolCatalog(manifest(), [runtime('lookup', { description: '' })]), /tool_catalog_description_missing/);
  assert.throws(() => api.createToolCatalog(manifest(), [runtime('lookup', { schema: undefined })]), /tool_catalog_value_not_json/);
  const catalog = api.createToolCatalog(manifest([]), []);
  assert.deepEqual(api.getToolCards(catalog), []);
  assert.throws(() => api.getToolCards(catalog, ['builtin:lookup']), /tool_catalog_tool_unknown/);
});

test('accepts raw JSON and actual Zod schemas through the existing normalizer', () => {
  const schema = z.object({ query: z.string().min(1), limit: z.number().int().optional() }).strict();
  const fromZod = api.normalizeCatalogToolSchema(schema);
  // Zod attaches a non-enumerable Standard Schema adapter to its JSON result. A second
  // normalizeToolSchema call on that adapter requests draft-07, a different dialect.
  // Compare actual serialized JSON instead, retaining the declared dialect in the hash.
  const fromJson = api.normalizeCatalogToolSchema(JSON.parse(JSON.stringify(api.normalizeToolSchema(schema))));
  assert.deepEqual(fromZod, fromJson);
  assert.deepEqual(fromZod, api.normalizeCatalogToolSchema(schema));
  assert.deepEqual(fromZod, api.normalizeCatalogToolSchema(fromZod.schema));
  assert.equal(fromZod.normalizedSchemaVersion, api.NORMALIZED_TOOL_SCHEMA_VERSION);
  assert.match(fromZod.version, /^tool-schema-v1:[a-f0-9]{64}$/);
  assert.equal(api.normalizeCatalogToolSchema(false).schema, false);
});

test('scoped manifest input needs only tools and never relies on a copied manifest hash', () => {
  const catalog = api.createToolCatalog({ tools: [policy()] }, [runtime()]);
  assert.equal(catalog.catalogVersion, api.createToolCatalog(manifest(), [runtime()]).catalogVersion);
});

test('schema version is stable under JSON object order and unordered schema keyword changes', () => {
  const left = {
    type: ['object', 'null'], properties: { b: { enum: ['yes', 'no'] }, a: { type: 'string' } },
    required: ['b', 'a'], dependentRequired: { a: ['b', 'c'] },
    $defs: { example: { required: ['y', 'x'] } }, dependencies: { x: ['b', 'a'] }
  };
  const right = {
    dependencies: { x: ['a', 'b'] }, $defs: { example: { required: ['x', 'y'] } },
    dependentRequired: { a: ['c', 'b'] }, required: ['a', 'b'],
    properties: { a: { type: 'string' }, b: { enum: ['no', 'yes'] } }, type: ['null', 'object']
  };
  const before = structuredClone(left);
  assert.deepEqual(api.normalizeCatalogToolSchema(left), api.normalizeCatalogToolSchema(right));
  assert.deepEqual(left, before);
  assert.notEqual(api.normalizeCatalogToolSchema(left).hash,
    api.normalizeCatalogToolSchema({ ...left, required: ['b'] }).hash);
});

test('schema normalization preserves order inside literal arrays, tuple items and named properties', () => {
  const unequal = (left, right) => assert.notEqual(api.normalizeCatalogToolSchema(left).hash, api.normalizeCatalogToolSchema(right).hash);
  unequal({ const: { required: ['a', 'b'] } }, { const: { required: ['b', 'a'] } });
  unequal({ default: { enum: ['a', 'b'] } }, { default: { enum: ['b', 'a'] } });
  unequal({ enum: [['a', 'b']] }, { enum: [['b', 'a']] });
  unequal({ examples: [{ type: ['a', 'b'] }] }, { examples: [{ type: ['b', 'a'] }] });
  unequal({ prefixItems: [{ const: 1 }, { const: 2 }] }, { prefixItems: [{ const: 2 }, { const: 1 }] });
  unequal({ items: [{ const: 1 }, { const: 2 }] }, { items: [{ const: 2 }, { const: 1 }] });
  unequal({ properties: { required: { const: ['a', 'b'] } } }, { properties: { required: { const: ['b', 'a'] } } });
});

test('rejects non-JSON schemas instead of silently hashing a lossy representation', () => {
  const cycle = {}; cycle.self = cycle;
  for (const schema of [undefined, null, [], 'object', { value: NaN }, { value: Infinity },
    { value: 1n }, { value: undefined }, { value() {} }, { value: new Map() }, { enum: Array(1) }, cycle]) {
    assert.throws(() => api.normalizeCatalogToolSchema(schema), /tool_catalog_(value_not_json|schema_invalid)/);
  }
  let invoked = false;
  const schema = { get properties() { invoked = true; return {}; } };
  assert.throws(() => api.normalizeCatalogToolSchema(schema), /tool_catalog_value_not_json/);
  assert.equal(invoked, false);
});

test('catalog and descriptor versions ignore tool ordering and metadata set ordering', () => {
  const tools = [runtime('b'), runtime('a', { metadata: discovery({ aliases: ['second', 'first'], taskTags: ['read', 'find'] }) })];
  const left = api.createToolCatalog(manifest([policy('b'), policy('a')]), tools);
  const right = api.createToolCatalog(manifest([policy('a'), policy('b')]), [
    runtime('a', { metadata: discovery({ taskTags: ['find', 'read', 'find'], aliases: ['first', 'second'] }) }), runtime('b')
  ]);
  assert.equal(left.catalogVersion, right.catalogVersion);
  assert.deepEqual(api.describeToolCatalog(left), api.describeToolCatalog(right));
  assert.deepEqual(left.cards.map(card => card.id), ['builtin:a', 'builtin:b']);
});

test('catalog version changes for input, output, prose, authority and discovery drift', () => {
  const original = api.createToolCatalog(manifest(), [runtime()]);
  const drift = catalog => {
    assert.notEqual(catalog.catalogVersion, original.catalogVersion);
    assert.notEqual(catalog.descriptors[0].descriptorVersion, original.descriptors[0].descriptorVersion);
  };
  drift(api.createToolCatalog(manifest(), [runtime('lookup', { schema: { type: 'object' } })]));
  drift(api.createToolCatalog(manifest(), [runtime('lookup', { description: 'Changed runtime description.' })]));
  drift(api.createToolCatalog(manifest(), [runtime('lookup', { metadata: { outputSchema: { type: 'string' } } })]));
  for (const override of [
    { toolVersion: 'fixture-v2' }, { executionScopes: ['main'] }, { resourceScope: 'workspace' },
    { effectClass: 'network_read' }, { riskLevel: 'high' }, { approvalPolicy: { kind: 'native_dialog' } },
    { idempotencyStrategy: 'tool_call' }, { reconcileStrategy: 'manual_confirmation' }
  ]) drift(api.createToolCatalog(manifest([policy('lookup', override)]), [runtime()]));
  for (const metadata of [
    { domain: 'docs' }, { taskTags: ['find'] }, { aliases: ['read'] }, { prerequisites: ['builtin:other'] },
    { consumes: ['documentId'] }, { produces: ['sectionId'] },
    { exemplars: [{ source: 'tests/unit/tool-catalog.test.mjs: fixture', input: { query: 'fixture' } }] }
  ]) drift(api.createToolCatalog(manifest(), [runtime('lookup', { metadata: discovery(metadata) })]));
  const unrelated = api.createToolCatalog({ ...manifest(), manifestHash: 'b'.repeat(64) }, [runtime('lookup', { metadata: { trace: 'ignored' } })]);
  assert.equal(unrelated.catalogVersion, original.catalogVersion);
});

test('unknown output stays explicit and declared output uses only actual runtime metadata', () => {
  const unknown = api.createToolCatalog(manifest(), [runtime()]);
  assert.deepEqual(unknown.descriptors[0].outputContract,
    { status: 'unknown', source: 'unknown', schema: null, hash: null, version: null });
  assert.equal(api.describeToolCatalog(unknown).descriptors[0].outputSchemaVersion, null);
  const declared = outputSchema => api.createToolCatalog(manifest(), [runtime('lookup', { metadata: { outputSchema } })]);
  const a = declared({ type: 'object', properties: { result: { type: 'string' } }, required: ['result'] });
  const b = declared({ required: ['result'], properties: { result: { type: 'string' } }, type: 'object' });
  assert.equal(a.catalogVersion, b.catalogVersion);
  assert.equal(a.cards[0].outputContractStatus, 'declared');
  assert.notEqual(a.cards[0].outputSchemaHash, null);
  assert.notEqual(a.cards[0].outputSchemaVersion, declared({ type: 'boolean' }).cards[0].outputSchemaVersion);
  assert.equal(declared(false).descriptors[0].outputContract.schema, false);
  assert.equal(declared(null).cards[0].outputContractStatus, 'unknown');
  const nested = api.createToolCatalog(manifest(), [runtime('lookup', { metadata: discovery({ outputSchema: { type: 'string' } }) })]);
  assert.equal(nested.cards[0].outputContractStatus, 'unknown');
});

test('MCP binds both transport and model names to frozen contracts without renaming runtime tools', () => {
  const fixture = mcpFixture();
  const before = structuredClone(fixture);
  const raw = api.createToolCatalog(fixture.manifest, [fixture.runtime]);
  const renamed = api.createToolCatalog(fixture.manifest, [{ ...fixture.runtime, name: 'lookup' }]);
  assert.equal(raw.cards[0].id, 'mcp:server:lookup');
  assert.equal(raw.cards[0].name, 'server_lookup');
  assert.equal(renamed.cards[0].name, 'lookup');
  assert.equal(raw.cards[0].modelVisibleName, 'lookup');
  assert.deepEqual(raw.cards[0].mcpContract, fixture.manifest.tools[0].mcpContract);
  // MCP schemaHash covers remote input AND output. It does not reveal an output-only schema/hash.
  assert.equal(raw.cards[0].outputContractStatus, 'unknown');
  assert.equal(raw.cards[0].outputSchemaHash, null);
  assert.notEqual(raw.catalogVersion, renamed.catalogVersion);
  assert.deepEqual(fixture, before);
});

test('MCP rejects missing, invalid, mismatched and wrongly bound frozen contracts', () => {
  const fixture = mcpFixture();
  const missing = structuredClone(fixture.manifest); delete missing.tools[0].mcpContract;
  assert.throws(() => api.createToolCatalog(missing, [fixture.runtime]), /mcp_manifest_contract_missing/);
  assert.throws(() => api.createToolCatalog(fixture.manifest, [runtime('server_lookup')]), /mcp_tool_contract_metadata_missing/);
  assert.throws(() => api.createToolCatalog(fixture.manifest, [runtime('server_lookup', { metadata: { mcpContract: {} } })]),
    /mcp_tool_contract_metadata_invalid/);
  const changed = structuredClone(fixture.runtime); changed.metadata.mcpContract.descriptionHash = '0'.repeat(64);
  assert.throws(() => api.createToolCatalog(fixture.manifest, [changed]), /mcp_tool_contract_drift/);
  const wrongServer = structuredClone(fixture.manifest); wrongServer.tools[0].provenance.serverId = 'different';
  assert.throws(() => api.createToolCatalog(wrongServer, [fixture.runtime]), /tool_catalog_mcp_identity_mismatch/);
  const before = api.createToolCatalog(fixture.manifest, [fixture.runtime]);
  fixture.manifest.tools[0].mcpContract.maxOutputBytes += 1;
  // The fixture shares the remote contract; both sides drift together and still change catalog version.
  const after = api.createToolCatalog(fixture.manifest, [fixture.runtime]);
  assert.notEqual(after.catalogVersion, before.catalogVersion);
});

test('all exposed descriptor/card/graph/snapshot objects are immutable detached copies', () => {
  const authority = policy('lookup', { approvalPolicy: { kind: 'required', allowedDecisions: ['approve', 'reject'] } });
  const input = manifest([authority]);
  const tool = runtime('lookup', { metadata: { ...discovery({ aliases: ['search'],
    exemplars: [{ source: 'tests/unit/tool-catalog.test.mjs: fixture', input: { query: 'fixture' } }] }),
    outputSchema: { type: 'object', properties: { result: { type: 'string' } } } } });
  const before = structuredClone({ input, tool });
  const catalog = api.createToolCatalog(input, [tool]);
  assert.deepEqual({ input, tool }, before);
  assert.equal(Object.isFrozen(input.tools[0]), false);
  assert.equal(Object.isFrozen(tool.schema), false);
  assertDeepFrozen(catalog);
  assertDeepFrozen(api.describeToolCatalog(catalog));
  assertDeepFrozen(api.getToolCards(catalog, ['builtin:lookup']));
  const snapshot = JSON.stringify(catalog);
  authority.approvalPolicy.allowedDecisions.push('edit');
  tool.schema.properties.query.type = 'boolean';
  tool.metadata.toolCatalog.aliases.push('new');
  tool.metadata.outputSchema.properties.result.type = 'number';
  tool.metadata.toolCatalog.exemplars[0].input.query = 'changed';
  assert.equal(JSON.stringify(catalog), snapshot);
  assert.throws(() => { catalog.cards[0].approvalPolicy.kind = 'none'; }, TypeError);
  assert.throws(() => { catalog.dependencyGraph.push({ id: 'forged' }); }, TypeError);
  assert.doesNotThrow(() => api.createToolCatalog(deepFreeze(before.input), deepFreeze([before.tool])));
});

test('MCP nested contracts are detached and immutable too', () => {
  const fixture = mcpFixture();
  const catalog = api.createToolCatalog(fixture.manifest, [fixture.runtime]);
  fixture.runtime.metadata.mcpContract.maxOutputBytes += 1;
  assert.notEqual(catalog.descriptors[0].mcpContract.maxOutputBytes, fixture.runtime.metadata.mcpContract.maxOutputBytes);
  assertDeepFrozen(catalog.descriptors[0].mcpContract);
});

test('cards omit full schemas and snapshot hashes support freezeRevision comparisons', () => {
  const catalog = api.createToolCatalog(manifest([policy('a'), policy('b')]), [runtime('a'), runtime('b')]);
  const cards = api.getToolCards(catalog, ['builtin:b', 'builtin:b']);
  assert.equal(cards.length, 1);
  assert.equal(Object.hasOwn(cards[0], 'inputSchema'), false);
  assert.equal(Object.hasOwn(cards[0], 'outputContract'), false);
  const snapshot = api.describeToolCatalog(catalog);
  assert.equal(snapshot.catalogVersion, catalog.catalogVersion);
  assert.equal(snapshot.normalizedSchemaVersion, 1);
  assert.equal(snapshot.descriptors[0].inputSchemaHash, catalog.descriptors[0].schemaHash);
  assert.equal(snapshot.descriptors[0].descriptorVersion, catalog.descriptors[0].descriptorVersion);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)), snapshot);
});

test('discovery cannot add authority; planner validates unknown dependencies and cycles separately', () => {
  const unknown = api.createToolCatalog(manifest(), [runtime('lookup', { metadata: discovery({ prerequisites: ['builtin:absent'] }) })]);
  assert.equal(unknown.descriptors.length, 1);
  assert.throws(() => api.validateToolDependencyGraph(unknown), /tool_catalog_dependency_unknown:builtin:lookup:builtin:absent/);
  assert.throws(() => api.getToolCards(unknown, ['builtin:absent']), /tool_catalog_tool_unknown/);
  const tools = [runtime('a', { metadata: discovery({ prerequisites: ['builtin:b'] }) }),
    runtime('b', { metadata: discovery({ prerequisites: ['builtin:a'] }) })];
  const cycle = api.createToolCatalog(manifest([policy('a'), policy('b')]), tools);
  assert.throws(() => api.validateToolDependencyGraph(cycle), /tool_catalog_dependency_cycle:builtin:a -> builtin:b -> builtin:a/);
  tools[1].metadata.toolCatalog.prerequisites = [];
  const acyclic = api.createToolCatalog(manifest([policy('a'), policy('b')]), tools);
  assert.doesNotThrow(() => api.validateToolDependencyGraph(acyclic));
  assert.notEqual(acyclic.catalogVersion, cycle.catalogVersion);
  assert.throws(() => api.createToolCatalog(manifest(), [runtime('lookup', { metadata: { toolCatalog: { domain: 'spoofed' } } })]),
    /tool_catalog_discovery_metadata_untrusted/);
});

test('real research factories normalize successfully and expose evidence-backed graphs across all six domains', () => {
  let calls = 0;
  const invoke = async () => { calls++; throw new Error('catalog_must_not_invoke_tools'); };
  const runtimeTools = api.createResearchTools({
    capabilities: { invoke }, projectId: 'fixture-project', threadId: 'fixture-thread', runId: 'fixture-run',
    signal: new AbortController().signal, dispatchStage: invoke, dispatchReviewQuery: invoke
  });
  const policies = api.RESEARCH_TOOL_DESCRIPTORS.map(descriptor => policy(descriptor.name, {
    canonicalIdentity: `research:${descriptor.name}`, effectClass: descriptor.effectClass,
    executionScopes: descriptor.executionScopes, riskLevel: descriptor.riskLevel, resourceScope: descriptor.scope
  }));
  const catalog = api.createToolCatalog(manifest(policies), runtimeTools);
  assert.equal(catalog.descriptors.length, runtimeTools.length);
  assert.equal(calls, 0);
  assert.doesNotThrow(() => api.validateToolDependencyGraph(catalog));
  const domains = new Set(catalog.cards.map(card => card.domain));
  for (const domain of ['literature', 'wiki', 'evidence', 'writing', 'stage', 'review']) assert.ok(domains.has(domain));
  const card = name => api.getToolDescriptor(catalog, `research:${name}`);
  for (const [name, prior] of [
    ['research_read_literature_search', 'research_search_literature'],
    ['wiki_read', 'wiki_search'],
    ['research_validate_scientific_evidence', 'read_evidence_context'],
    ['research_inspect_writing', 'artifact_read']
  ]) assert.ok(card(name).prerequisites.includes(`research:${prior}`));
  assert.deepEqual(card('research_add_literature').prerequisites, []);
  for (const descriptor of catalog.cards) {
    const runtime = runtimeTools.find(tool => tool.name === descriptor.name);
    assert.equal(descriptor.outputContractStatus, runtime.metadata?.outputSchema ? 'declared' : 'unknown');
  }
  for (const name of ['research_search_literature', 'research_read_literature_search', 'research_search_scientific_knowledge',
    'read_evidence_context', 'research_validate_scientific_evidence', 'research_prepare_writing_context', 'artifact_read']) {
    assert.equal(card(name).outputContract.status, 'declared');
    assert.equal(card(name).discoverySource, 'runtime.metadata.toolCatalog');
  }
  for (const name of ['research_inspect_workflow', 'research_cancel_stage_run', 'research_review_cancel_query']) {
    assert.equal(card(name), undefined, 'retired entry cannot be reinstated by catalog metadata');
  }
  const selected = api.createToolCatalog(manifest([policies.find(p => p.modelVisibleName === 'wiki_read')]),
    [runtimeTools.find(t => t.name === 'wiki_read')]);
  assert.equal(selected.cards.length, 1);
  assert.throws(() => api.validateToolDependencyGraph(selected), /tool_catalog_dependency_unknown/);
});
