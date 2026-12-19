import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {createHash} from 'node:crypto';
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';
import {ideaCanvasContentFixture, ideaPlanBodyFixture} from './fixtures/research-idea-plan.mjs';
import {proposalHost} from './fixtures/research-proposal-origin.mjs';

let api;
before(async () => {api = await loadResearchTestApi();});
after(() => api.dispose());
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function scene() {
  const f = createResearchFixture(api, 'ideation');
  const artifact = f.repository.createArtifact({projectId: f.project.id, stage: 'ideation', kind: 'idea_canvas',
    title: 'Proposal baseline', path: null});
  const canvas = f.repository.ideas.save({artifactId: artifact.id, expectedVersion: null, ...ideaCanvasContentFixture()});
  const {actor, operation: start} = proposalHost(api, f);
  const requestBase = {projectId: f.project.id, artifactId: artifact.id,
    expectedArtifactVersion: f.repository.inspectArtifact({projectId: f.project.id, artifactId: artifact.id, expectedVersion: null}).snapshot.version,
    rationale: 'A concrete method proposal for human review', basis: [], proposal: {kind: 'idea_plan', payload: {
      artifactId: artifact.id, canvas: {version: canvas.version, contentHash: canvas.contentHash},
      parent: null, revisionReason: null, body: ideaPlanBodyFixture()
    }}};
  function operation(args = requestBase) {
    const context = start(args);
    return {context, request: {...args, requestId: context.idempotencyKey}};
  }
  const first = operation();
  const create = (request = first.request, context = first.context) =>
    context.submit(() => f.repository.proposals.create(request));
  const human = action => api.withResearchHumanContext({projectId: f.project.id, windowId: 72, capability: 'research.proposals.reject'}, action);
  return {...f, artifact, canvas, actor, requestBase, operation, create, human, ...first};
}

test('host proposal persists actual actor attribution, replays once, and never writes a human method review', async () => {
  const f = scene();
  try {
    const saved = f.create();
    assert.equal(saved.freshness, 'current'); assert.equal(saved.status, 'pending'); assert.equal(saved.rejection, null);
    assert.equal(saved.snapshot.origin.kind, 'human'); assert.deepEqual(saved.snapshot.origin.actor, f.actor);
    assert.equal(saved.snapshotHash, digest(saved.snapshot));
    assert.equal(f.db.prepare('SELECT count(*) FROM research_idea_plan_versions').pluck().get(), 0);
    const changes = f.db.prepare('SELECT total_changes()').pluck().get();
    assert.deepEqual(f.create(), saved);
    assert.equal(f.db.prepare('SELECT total_changes()').pluck().get(), changes);
    assert.equal(f.agentDb.prepare('SELECT count(*) FROM agent_tool_effects').pluck().get(), 0);
    assert.throws(() => f.create({...f.request, rationale: 'Changed retry'}), /research_proposal_request_conflict/u);
    assert.throws(() => f.repository.proposals.create(f.request), /research_proposal_operation_required/u);
    assert.throws(() => f.create({...f.request, origin: saved.snapshot.origin}), /Unrecognized key/u);
  } finally {await f.close();}
});

test('host submission fences capability, project, sender, forged origin and former model effect credentials', async () => {
  const f = scene();
  try {
    for (const context of [
      {projectId: f.project.id, windowId: 72, capability: 'research.proposals.reject'},
      {projectId: 'foreign', windowId: 72, capability: 'research.proposals.submit'},
      {projectId: f.project.id, windowId: 0, capability: 'research.proposals.submit'}
    ]) assert.throws(() => api.withResearchHumanContext(context, () => f.repository.proposals.create(f.request)),
      error => error.code === 'research_sender_required' || error.message === 'research_proposal_operation_required');
    const model = {capabilityName: 'research.proposals.create', capabilityVersion: '1.0.0',
      toolName: 'research_propose_change', toolVersion: '1.0.0', toolCallId: 'old-call',
      canonicalToolIdentity: 'old-proposal', operationId: 'old-operation', attemptId: 'old-attempt',
      idempotencyKey: f.request.requestId, leaseGeneration: 1};
    for (const change of [{}, {operationId: 'invented'}, {attemptId: 'expired'}, {leaseGeneration: 2},
      {toolName: 'other-tool'}, {toolVersion: 'v1'}, {canonicalToolIdentity: 'other'}, {toolCallId: 'other'},
      {capabilityName: 'research.proposals.submit'}, {idempotencyKey: 'other'}]) {
      assert.throws(() => api.runWithCapabilityOperationContext({...model, ...change},
        () => f.repository.proposals.create(f.request)), /research_proposal_operation_required/u);
    }
    assert.throws(() => f.create({...f.request, origin: {kind: 'human', actor: f.actor}}), /Unrecognized key/u);
    assert.equal(f.db.prepare('SELECT count(*) FROM research_proposals').pluck().get(), 0);
    const saved = f.create();
    assert.throws(() => api.withResearchHumanContext({projectId: f.project.id, windowId: 73,
      capability: 'research.proposals.submit'}, () => f.repository.proposals.create(f.request)), /research_proposal_request_conflict/u);
    assert.deepEqual(f.create(), saved);
  } finally {await f.close();}
});

test('strict domain contracts reject stale baselines, wrong kinds, targets, parents and cross-project basis', async () => {
  const f = scene();
  try {
    const payload = f.request.proposal.payload;
    for (const invalid of [
      {...f.request, expectedArtifactVersion: 'f'.repeat(64)},
      {...f.request, proposal: {...f.request.proposal, payload: {...payload, artifactId: 'other'}}},
      {...f.request, proposal: {...f.request.proposal, payload: {...payload, parent: {versionId: 'invented', versionHash: 'a'.repeat(64)}, revisionReason: 'Changed'}}},
      {...f.request, proposal: {...f.request.proposal, payload: {...payload, revisionReason: 'No parent'}}}
    ]) assert.throws(() => f.create(invalid));
    const other = f.repository.createProject({title: 'Other', description: '', workspacePath: '/tmp/other-proposal-project'});
    const source = f.repository.createArtifact({projectId: other.id, stage: 'discovery', kind: 'search_strategy', title: 'Other', path: null});
    assert.throws(() => f.create({...f.request, basis: [{artifactId: source.id, expectedVersion: 'a'.repeat(64)}]}), /project_mismatch/u);
    f.db.prepare("UPDATE research_projects SET current_stage='reading' WHERE id=?").run(f.project.id);
    f.db.prepare("UPDATE research_stage_states SET status='ready' WHERE project_id=? AND stage='reading'").run(f.project.id);
    const wrongKind = f.repository.createArtifact({projectId: f.project.id, stage: 'reading', kind: 'reading_notes', title: 'Wrong kind', path: null});
    const wrongRequest = {...f.request, artifactId: wrongKind.id, proposal: {...f.request.proposal, payload: {...payload, artifactId: wrongKind.id}}};
    assert.throws(() => f.create(wrongRequest), /artifact_kind_mismatch/u);
    assert.equal(f.db.prepare('SELECT count(*) FROM research_proposals').pluck().get(), 0);
  } finally {await f.close();}
});

test('domain saves stale proposals instead of rebasing them; rejection requires exact human identity and hash', async () => {
  const f = scene();
  try {
    const saved = f.create();
    const reject = {projectId: f.project.id, proposalId: saved.snapshot.id, expectedHash: saved.snapshotHash, requestId: 'reject-1', reason: 'Wrong design'};
    assert.throws(() => f.repository.proposals.reject(reject), /research_human_required/u);
    assert.throws(() => f.human(() => f.repository.proposals.reject({...reject, expectedHash: 'f'.repeat(64)})), /hash_mismatch/u);
    api.withResearchHumanContext({projectId: f.project.id, windowId: 72, capability: 'research.ideaPlans.save'}, () =>
      f.repository.ideaPlans.save({...saved.snapshot.request.proposal.payload, projectId: f.project.id, requestId: 'actual-human-plan'}));
    const stale = f.repository.proposals.get({projectId: f.project.id, proposalId: saved.snapshot.id});
    assert.equal(stale.freshness, 'stale'); assert.equal(stale.status, 'pending');
    assert.ok(stale.staleReasons.some(item => item.reason === 'research_proposal_parent_changed'));
    const rejected = f.human(() => f.repository.proposals.reject(reject));
    assert.equal(rejected.status, 'rejected'); assert.equal(rejected.rejection.actor.id, 'window:72');
    assert.deepEqual(f.human(() => f.repository.proposals.reject(reject)), rejected);
    assert.throws(() => f.human(() => f.repository.proposals.reject({...reject, reason: 'Changed'})), /request_conflict/u);
    assert.equal(f.db.prepare('SELECT count(*) FROM research_idea_plan_versions').pluck().get(), 1);
  } finally {await f.close();}
});

test('pages filter exact kind/status, archive stays read-only, and corrupted receipts fail closed', async () => {
  const f = scene();
  try {
    const first = f.create(), secondOperation = f.operation(), second = f.create(secondOperation.request, secondOperation.context);
    const request = {projectId: f.project.id, kind: 'idea_plan', artifactId: f.artifact.id, status: 'pending', offset: 0, limit: 1};
    const page = f.repository.proposals.list(request);
    assert.equal(page.total, 2); assert.equal(page.items[0].snapshot.id, second.snapshot.id);
    assert.equal(f.repository.proposals.list({...request, offset: 1}).items[0].snapshot.id, first.snapshot.id);
    assert.equal(f.repository.proposals.list({...request, kind: 'citation_review'}).total, 0);
    assert.throws(() => f.repository.proposals.get({projectId: 'missing', proposalId: first.snapshot.id}), /project_not_found/u);
    f.db.prepare("UPDATE research_projects SET status='archived' WHERE id=?").run(f.project.id);
    assert.equal(f.repository.proposals.get({projectId: f.project.id, proposalId: first.snapshot.id}).freshness, 'stale');
    assert.throws(() => f.create(), /project_archived/u);
    f.db.prepare("UPDATE research_proposals SET snapshot_hash=? WHERE id=?").run('f'.repeat(64), first.snapshot.id);
    assert.throws(() => f.repository.proposals.get({projectId: f.project.id, proposalId: first.snapshot.id}), /snapshot_invalid/u);
  } finally {await f.close();}
});
