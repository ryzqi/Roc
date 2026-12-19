import assert from 'node:assert/strict';
import {mkdir, symlink, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {createResearchFixture, unknownExperiment} from '../../../tests/unit/fixtures/research-test-kit.mjs';

// 使用真实科研仓库、工具工厂、manifest 和结果合同；不替换文件或数据库读取。
const outputDir = resolve(process.argv[2] ?? '.planning/2026-12-17-roc-tools-v2/artifacts/artifact-read1');
await mkdir(outputDir, {recursive: true});
await symlink(resolve('node_modules'), join(outputDir, 'node_modules'), 'dir').catch(error => {if (error.code !== 'EEXIST') throw error;});
const outfile = join(outputDir, 'api.mjs');
await build({stdin: {contents: `
  export {ResearchRepository} from './src/main/plugins/research/repository';
  export {ResearchTaskRepository} from './src/main/plugins/research/research-task-repository';
  export {applyAgentDatabaseSchema, applyResearchDatabaseSchema} from './src/main/infrastructure/database-schemas';
  export {withResearchWorker} from './src/main/plugins/research/execution/worker-context';
  export {getResearchStageRoleProfile} from './src/main/plugins/research/role-profiles';
  export {createResearchTools} from './src/main/plugins/agent/research-tools';
  export {compileRunCapabilityManifest} from './src/main/plugins/agent/run-capability-manifest';
  export {z} from 'zod';
  export {readToolResultContract} from './src/main/services/deep-agent/tools/definitions/result-contract';
  export {createToolRolePolicy, TOOL_ROLE_IDS} from './src/main/services/deep-agent/tools/roles';
`, resolveDir: process.cwd()}, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  loader: {'.md': 'text', '.c': 'text'}, logLevel: 'silent'});
const api = await import(pathToFileURL(outfile).href);
const f = createResearchFixture(api, 'writing', join(outputDir, 'workspace'));
const calls = [], outcomes = [];
try {
  const foreign = f.repository.createProject({title: 'Foreign', description: 'Isolation fixture', workspacePath: join(outputDir, 'foreign')});
  const original = f.repository.createArtifact({projectId: f.project.id, stage: 'writing', kind: 'manuscript', title: 'Original notes', path: null});
  const other = f.repository.createArtifact({projectId: foreign.id, stage: foreign.currentStage, kind: api.getResearchStageRoleProfile(foreign.currentStage).outputKind, title: 'Foreign notes', path: null});
  const manuscript = f.repository.createArtifact({projectId: f.project.id, stage: 'writing', kind: 'manuscript', title: 'Saved manuscript', path: null});
  f.repository.knowledge.upsertFromSource({id: 'artifact-read-source', projectId: f.project.id, sourceType: 'file', sourceId: 'fixture.md',
    title: 'Recorded source', content: 'A recorded statement, not a scientific approval.',
    chunks: [{content: 'A recorded statement, not a scientific approval.', locator: 'block:0'}], embeddingPolicy: 'none'});
  const evidence = f.repository.evidence.capture({projectId: f.project.id, chunkId: 'artifact-read-source:chunk:0'});
  const claim = f.repository.evidence.createClaim({projectId: f.project.id, artifactId: manuscript.id, subjectType: 'paragraph',
    content: 'A recorded statement, not a scientific approval.', status: 'supported', evidenceIds: [evidence.id], experiment: unknownExperiment});
  const continuation = f.repository.evidence.createClaim({projectId: f.project.id, artifactId: manuscript.id, subjectType: 'paragraph',
    content: 'A follow-up claim for the exact same manuscript revision.', status: 'supported', evidenceIds: [evidence.id], experiment: unknownExperiment});
  f.repository.manuscripts.saveManuscript({artifactId: manuscript.id, sections: [{title: 'Draft', claimIds: [claim.id, continuation.id]}]});
  await f.idle();
  const before = f.db.prepare('SELECT total_changes() AS count').get().count;
  const controller = new AbortController();
  const tools = api.createResearchTools({projectId: f.project.id, threadId: 'artifact-thread', runId: 'artifact-run', signal: controller.signal,
    dispatchStage: async () => assert.fail('read must not dispatch a stage'), dispatchReviewQuery: async () => assert.fail('read must not dispatch a review'),
    capabilities: {invoke: async (name, request) => {
      calls.push({name, request});
      switch (name) {
        case 'research.artifacts.listPage': return f.repository.listArtifactPage(request.projectId, request.stage, request.offset, request.limit);
        case 'research.artifacts.get': return f.repository.getArtifact(request.id);
        case 'research.artifacts.inspect': return f.repository.inspectArtifact(request);
        case 'research.artifacts.content': return f.repository.runs.getArtifactContent(request.projectId, request.artifactId);
        default: assert.fail(`unexpected capability: ${name}`);
      }
    }}});
  const reader = tools.find(tool => tool.name === 'artifact_read'); assert.ok(reader);
  assert.ok(!tools.some(tool => ['research_list_artifacts', 'research_read_artifact', 'research_batch_read'].includes(tool.name)));
  const schema = api.z.toJSONSchema(reader.schema, {io: 'input'});
  assert.equal(schema.type, 'object'); assert.equal(schema.additionalProperties, false);
  const read = async args => {
    const message = await reader.invoke({type: 'tool_call', name: reader.name, id: `artifact-${outcomes.length}`, args});
    assert.notEqual(message.status, 'error');
    const content = JSON.parse(message.content);
    outcomes.push({args, content, handles: api.readToolResultContract(reader).decodeHandles(message.content)});
    return content;
  };
  const first = await read({view: 'list', limit: 1});
  assert.equal(first.total, 2); assert.equal(first.nextOffset, 1);
  const second = await read({view: 'list', offset: first.nextOffset});
  assert.equal(second.nextOffset, null);
  assert.deepEqual(new Set([...first.artifacts, ...second.artifacts].map(row => row.id)), new Set([original.id, manuscript.id]));
  const empty = await read({view: 'get', artifactId: original.id}); assert.equal(empty.hasContent, false);
  const saved = await read({view: 'get', artifactId: manuscript.id, claimsLimit: 1});
  assert.equal(saved.claims[0].content, claim.content); assert.equal(saved.claims[0].status, claim.status); assert.ok(saved.version);
  assert.equal(saved.nextClaimsOffset, 1);
  assert.deepEqual(outcomes[0].handles, ['artifact.artifactId']); assert.ok(outcomes.at(-1).handles.includes('artifact.version'));
  const nextPage = {view: 'get', artifactId: manuscript.id, claimsOffset: saved.nextClaimsOffset, claimsLimit: 1};
  const next = await read({...nextPage, expectedVersion: saved.version});
  assert.equal(next.claims[0].content, continuation.content);
  assert.equal(next.nextClaimsOffset, null);
  assert.equal(next.version, saved.version);
  const count = calls.length;
  for (const args of [{}, {view: 'get'}, {view: 'list', artifactId: original.id}, {view: 'get', artifactId: original.id, stage: 'writing'},
    {view: 'list', projectId: foreign.id}, {view: 'list', limit: 61}, {view: 'get', artifactId: original.id, claimsLimit: 41}, nextPage]) {
    await assert.rejects(reader.invoke(args));
  }
  assert.equal(calls.length, count, 'invalid branches, unpinned continuation and forged scope must not query');
  await assert.rejects(reader.invoke({...nextPage, expectedVersion: '0'.repeat(64)}), /research_artifact_page_stale/u);
  await assert.rejects(reader.invoke({view: 'get', artifactId: other.id}), /research_artifact_project_mismatch/);
  await assert.rejects(reader.invoke({view: 'list', offset: 3}), /research_artifact_offset_out_of_range/);
  controller.abort(new Error('artifact-fixture-cancelled'));
  const cancelledCount = calls.length;
  await assert.rejects(reader.invoke({view: 'list'}), /artifact-fixture-cancelled/); assert.equal(calls.length, cancelledCount);
  const manifest = api.compileRunCapabilityManifest({mode: 'chat', workflowHint: null, researchProjectId: f.project.id,
    deleteFileApprovalMode: 'default', mcpApprovalMode: 'default', mcpServers: [], skills: [], requestedCapabilities: {mcpServers: [], skills: []}}).manifest;
  const names = manifest.tools.map(tool => tool.modelVisibleName);
  assert.ok(names.includes('artifact_read')); assert.ok(!names.some(name => ['research_list_artifacts', 'research_read_artifact', 'research_batch_read'].includes(name)));
  const roles = api.TOOL_ROLE_IDS.map(role => ({role, allowed: api.createToolRolePolicy(manifest, role).allowedToolNames}));
  for (const entry of roles) assert.equal(entry.allowed.includes('artifact_read'), !['research', 'general-purpose'].includes(entry.role));
  assert.equal(f.db.prepare('SELECT total_changes() AS count').get().count, before);
  const databasePath = join(outputDir, 'research.sqlite');
  f.db.exec(`VACUUM INTO '${databasePath.replaceAll("'", "''")}'`);
  const reopened = new Database(databasePath, {readonly: true});
  try {assert.equal(reopened.prepare('SELECT count(*) AS count FROM research_artifacts').get().count, 3); assert.deepEqual(reopened.pragma('foreign_key_check'), []);} finally {reopened.close();}
  const checks = ['real project paging', 'saved manuscript and immutable version', 'empty content', 'strict branch/no-query errors',
    'version-pinned manuscript continuation', 'stale version rejection', 'foreign artifact rejection', 'exact pagination error',
    'pre-cancel no query', 'same role scopes', 'no writes', 'SQLite reopen'];
  await writeFile(join(outputDir, 'result.json'), JSON.stringify({status: 'passed', cwd: process.cwd(),
    modelTransport: 'none; real repository/ToolCall/manifest contracts only', calls, outcomes, roles, mainManifestCount: names.length,
    mainResearchCount: manifest.tools.filter(tool => tool.canonicalIdentity.startsWith('research:')).length,
    mainFactoryCount: tools.length, inputSchemaBytes: Buffer.byteLength(JSON.stringify(schema)), persistedDatabase: databasePath, checks}, null, 2));
  console.log(JSON.stringify({status: 'passed', checks: checks.length, mainManifestCount: names.length, mainFactoryCount: tools.length, artifact: join(outputDir, 'result.json')}));
} finally {await f.close();}
