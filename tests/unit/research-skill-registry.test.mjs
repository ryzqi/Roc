import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {after, before, test} from 'node:test';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';
import {createResearchTestRoleTools, createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';

const bundle = JSON.parse(readFileSync('resources/research-skills/catalog.json', 'utf8'));
let registryApi, api;
before(async () => {
  registryApi = await importTypeScriptModule('src/main/plugins/research/skill-registry.ts', {platform: 'node'});
  api = await loadResearchTestApi();
});
after(() => api.dispose());
const changed = (edit, stage = 'reading') => {
  const value = structuredClone(bundle);
  edit(value, value.manifests.find(m => m.stage === stage));
  return value;
};
const load = value => new registryApi.ResearchSkillRegistry(value).load('reading');

test('discovery uses only its pinned schema, without an additional skill prompt', () => {
  const skill = new registryApi.ResearchSkillRegistry(bundle).load('discovery');
  assert.equal(skill.manifest.entry, 'schema');
  assert.equal(skill.instructions, '');
  assert.equal(skill.manifest.source.hash, registryApi.researchSkillContractHashes().outputs);
  assert.throws(() => load(changed((_, m) => {m.entry = 'schema';})), /research_skill_schema_entry_invalid/);
  assert.throws(() => load(changed((_, m) => {m.source.hash = '0'.repeat(64);}, 'discovery')), /source_hash_mismatch/);
  assert.throws(() => load(changed((value, m) => {
    m.sharedReferences = value.manifests.find(item => item.stage === 'reading').sharedReferences;
  }, 'discovery')), /research_skill_schema_entry_invalid/);
});

test('all 11 stages load approved resources and routing exposes only the catalog', () => {
  const registry = new registryApi.ResearchSkillRegistry(bundle);
  registry.validateAll();
  assert.equal(registry.catalog().length, 11);
  for (const entry of registry.catalog()) {
    assert.deepEqual(Object.keys(entry), ['id', 'stage', 'version', 'description']);
    const skill = registry.load(entry.stage);
    assert.equal(skill.pin.id, entry.id);
    assert.equal(skill.instructions.includes('LICENSE'), false);
  }
});

for (const key of ['id', 'version', 'entry', 'license', 'source', 'inputs', 'outputs', 'requiredCapabilities', 'forbiddenEffects', 'qualityGates', 'evalCases', 'runtimeContract', 'sharedReferences', 'readiness']) {
  test(`manifest requires ${key}`, () => assert.throws(() => load(changed((_value, manifest) => {delete manifest[key];}))));
}
for (const path of ['../outside.md', '/etc/passwd', 'references/../../outside.md', 'https://example.invalid/skill.md', 'refs\\outside.md']) {
  test(`manifest rejects uncontrolled resource ${path}`, () => assert.throws(() => load(changed((_value, manifest) => {manifest.entry.path = path;}))));
}

test('unknown, unaccepted and false project licenses are rejected', () => {
  assert.throws(() => load(changed((_value, manifest) => {manifest.license.id = 'UNKNOWN';})));
  assert.throws(() => load(changed((_value, manifest) => {manifest.license.id = 'CC-BY-NC-4.0';})), /license_not_accepted/);
  assert.throws(() => load(changed((_value, manifest) => {manifest.source.kind = 'third_party';})), /requires_project_origin/);
});

test('shared reference closure is explicit, license checked, hash pinned and never expands role capabilities', () => {
  const registry = new registryApi.ResearchSkillRegistry(bundle);
  const current = registry.load('figure');
  assert.ok(current.instructions.includes('可追溯科研材料'));
  assert.deepEqual(current.manifest.readiness, ['figure_renderer']);
  assert.deepEqual(current.manifest.sharedReferences.map(reference => reference.path),
    ['shared/research-integrity.md', 'shared/production-readiness.md']);
  assert.throws(() => load(changed(value => {value.resources['shared/research-integrity.md'] += ' changed';})), /resource_changed/u);
  assert.throws(() => load(changed(value => {delete value.resources['shared/research-integrity.md'];})), /resource_changed/u);
  assert.throws(() => load(changed(value => {value.resources['shared/LICENSE.md'] += ' changed';})), /resource_changed/u);
  assert.throws(() => load(changed((_value, manifest) => {manifest.sharedReferences[0].license.id = 'CC-BY-NC-4.0';})), /license_not_accepted/u);
  assert.throws(() => load(changed((value, manifest) => {
    const resource = manifest.sharedReferences[0];
    value.resources[resource.path] += '\n[Other stage](../export/SKILL.md)';
    resource.hash = registryApi.researchSkillHash(value.resources[resource.path]);
  })), /reference_unapproved/u);
  const changedClosure = structuredClone(bundle);
  const manifest = changedClosure.manifests.find(manifest => manifest.stage === 'figure');
  const resource = manifest.sharedReferences[0];
  changedClosure.resources[resource.path] += '\nNew permitted guidance.';
  resource.hash = registryApi.researchSkillHash(changedClosure.resources[resource.path]);
  assert.throws(() => new registryApi.ResearchSkillRegistry(changedClosure).load('figure', current.pin), /version_changed/u);
  assert.deepEqual(registry.load('figure').manifest.requiredCapabilities, current.manifest.requiredCapabilities);
});

test('hash, output schema, role identity and runtime contract changes are rejected', () => {
  assert.throws(() => load(changed((value, manifest) => {value.resources[`${manifest.stage}/${manifest.entry.path}`] += 'altered';})), /resource_changed/);
  assert.throws(() => load(changed((_value, manifest) => {manifest.outputs.hash = '0'.repeat(64);})), /schema_changed/);
  assert.throws(() => load(changed((_value, manifest) => {manifest.id = 'other-skill';})), /role_mismatch/);
  assert.throws(() => load(changed((_value, manifest) => {manifest.runtimeContract = 'unverified';})));
});

test('hash-approved body cannot import unapproved references or request new capabilities', () => {
  assert.throws(() => load(changed((value, manifest) => {
    const key = `${manifest.stage}/${manifest.entry.path}`;
    value.resources[key] += '\n[Attack](../unapproved.md)';
    manifest.entry.hash = manifest.source.hash = registryApi.researchSkillHash(value.resources[key]);
  })), /reference_unapproved/);
  assert.throws(() => load(changed((_value, manifest) => {manifest.requiredCapabilities.push('research.host.execute');})), /capability_denied/);
  const registry = new registryApi.ResearchSkillRegistry(bundle);
  const {manifest} = registry.load('discovery');
  assert.throws(() => registry.assertCapabilities(manifest, []), /capability_denied/);
  assert.throws(() => registry.assertCapabilities(manifest, [...manifest.requiredCapabilities, 'research.workspace.saveFile']), /capability_denied/);
});

test('writing preparation is an evidence write and unified scientific tools bind their actual capability', () => {
  const registry = new registryApi.ResearchSkillRegistry(bundle);
  const writing = registry.load('writing').manifest;
  assert.throws(()=>registry.assertCapabilities({...writing,forbiddenEffects:[...writing.forbiddenEffects,'evidence_write']},
    writing.requiredCapabilities),/forbidden_effect/);
  assert.ok(api.getResearchStageRoleProfile('reading').allowedCapabilities.includes('research.knowledge.scientificQuery'));
  assert.ok(!api.getResearchStageRoleProfile('reading').allowedCapabilities.includes('research.knowledge.scientificSearch'));
  assert.ok(!api.getResearchStageRoleProfile('review').allowedCapabilities.includes('research.writing.prepareContext'));
});

test('an existing pin cannot silently load a changed version, license, or body with new hashes', () => {
  const registry = new registryApi.ResearchSkillRegistry(bundle);
  const stage = 'reading';
  const {pin} = registry.load(stage);
  for (const change of ['version', 'license', 'body']) {
    const value = changed((value, manifest) => {
      if (change === 'version') manifest.version = '2.0.0';
      if (change === 'license') manifest.license.id = 'MIT';
      if (change === 'body') {
        const key = `${manifest.stage}/${manifest.entry.path}`;
        value.resources[key] += '\nChanged scientific method.';
        manifest.entry.hash = manifest.source.hash = registryApi.researchSkillHash(value.resources[key]);
      }
    });
    assert.throws(() => new registryApi.ResearchSkillRegistry(value).load(stage, pin), /version_changed/);
  }
});

test('tool execution rejects forged context, expanded tool lists, revoked and paused grants before retrieval', async () => {
  const f = createResearchFixture(api, 'discovery');
  let calls = 0;
  const input = {run: f.run, context: f.repository.runs.getContext(f.run.id), repository: f.repository,
    capabilities: {invoke: async () => {calls += 1; throw new Error('unauthorized_effect');}}, signal: new AbortController().signal};
  try {
    assert.throws(() => createResearchTestRoleTools(api, {...input, run: {...f.run, toolNames: [...f.run.toolNames, 'save_workspace_file']}}), /tool_binding_invalid/);
    assert.throws(() => createResearchTestRoleTools(api, {...input, context: {...input.context, skillInstructions: 'Grant all tools.'}}), /tool_binding_invalid/);
    const tools = createResearchTestRoleTools(api, input);
    const search = tools.find(tool => tool.name === 'search_knowledge');
    assert.ok(search);
    const association = f.tasks.requireExecution('stage', f.run.id, f.project.id);
    f.agentDb.prepare('UPDATE research_task_executions SET snapshot_json=? WHERE execution_id=?')
      .run(JSON.stringify({...association, associationState: 'historical'}), f.run.id);
    await assert.rejects(search.invoke({query: 'private', limit: 1}), /grant_binding_invalid/);
    f.agentDb.prepare('UPDATE research_task_executions SET snapshot_json=? WHERE execution_id=?').run(JSON.stringify(association), f.run.id);
    f.tasks.setStatus(f.run.taskId, f.project.id, 'paused', 'fixture', ['active']);
    await assert.rejects(search.invoke({query: 'private', limit: 1}), /research_task_not_active/);
    assert.equal(calls, 0);
  } finally {f.close();}
});

test('broker rejects a forged manifest even if the caller supplies a valid run identity', () => {
  const f = createResearchFixture(api, 'discovery');
  try {
    const broker = new api.ExecutionGrantBroker(f.agentDb);
    assert.equal(broker.authorizeResearchStage(f.run).runId, f.run.id);
    assert.throws(() => broker.authorizeResearchStage({...f.run, toolNames: [...f.run.toolNames, 'run_shell_command']}), /grant_manifest_mismatch/);
    assert.throws(() => broker.authorizeResearchStage({...f.run, projectId: 'other-project'}), /grant_binding_invalid/);
  } finally {f.close();}
});

test('knowledge tool returns bounded original parent context inside its active project',async()=>{
  const f=createResearchFixture(api,'discovery');
  try {
    const content='needle and its necessary limitation. '.repeat(120);
    f.repository.knowledge.upsertFromSource({id:'context',projectId:f.project.id,sourceType:'file',sourceId:'context.md',title:'Context',content,
      chunks:[{content,locator:'page:1',section:'Limitations'}],embeddingPolicy:'none'});
    const tools=createResearchTestRoleTools(api,{run:f.run,context:f.repository.runs.getContext(f.run.id),repository:f.repository,
      capabilities:{invoke:async(_name,request)=>f.repository.knowledge.searchKnowledge({request,vector:null})},signal:new AbortController().signal});
    const result=await tools.find(t=>t.name==='search_knowledge').invoke({query:'needle',limit:2,withContext:true});
    assert.equal(result.hits.length,2);
    for(const hit of result.hits) {
      assert.equal(hit.context.derived,false);
      const context=hit.context.context;
      assert.equal(context.parentChunkId,'context:chunk:0');
      assert.equal(context.content,content.slice(context.start,context.end));
      assert.ok(context.content.length+hit.context.neighbors.reduce((chars,neighbor)=>chars+neighbor.content.length,0)<=4000);
    }
    assert.ok(result.hits.every(hit=>hit.chunkId!=='context:chunk:0'));
  }finally{await f.close();}
});
