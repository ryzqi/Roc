import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdtemp, mkdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const {
  resolveToolAdmissionResources,
  ToolResourceCoordinator
} = await importTypeScriptModule('src/main/services/deep-agent/tool-resource-coordinator.ts', {
  platform: 'node'
});

function workspaceClaim(path, access = 'write') {
  return { kind: 'workspace', key: `workspace:${path}`, path, access };
}

function policy(overrides = {}) {
  return {
    canonicalIdentity: 'workspace:read_file',
    effectClass: 'none',
    modelVisibleName: 'read_file',
    resourceScope: 'workspace',
    ...overrides
  };
}

function input(overrides = {}) {
  return {
    policy: policy(),
    runId: 'run-private-id',
    workspaceHash: 'workspace-private-hash',
    workspacePath: null,
    workspaceIdentity: null,
    researchProjectId: null,
    ...overrides
  };
}

test('resource coordinator overlaps reads, blocks ancestor writes, and admits unrelated work', async () => {
  const coordinator = new ToolResourceCoordinator();
  const activeRead = await coordinator.acquire([workspaceClaim('/repo/project', 'read')]);
  const secondRead = await coordinator.acquire([workspaceClaim('/repo/project', 'read')]);
  let writerAdmitted = false;
  const waitingWriter = coordinator.acquire([workspaceClaim('/repo/project/cache', 'write')]).then((release) => {
    writerAdmitted = true;
    return release;
  });

  const otherProject = await coordinator.acquire([workspaceClaim('/repo/other-project', 'write')]);
  const unrelated = await coordinator.acquire([{ kind: 'network', key: 'shared', access: 'write' }]);
  assert.equal(writerAdmitted, false);
  unrelated();
  otherProject();

  secondRead();
  activeRead();
  const releaseWriter = await waitingWriter;
  assert.equal(writerAdmitted, true);
  releaseWriter();
});

test('resource coordinator is FIFO for conflicting sets and grants multi-resource claims atomically', async () => {
  const coordinator = new ToolResourceCoordinator();
  const blocker = await coordinator.acquire([workspaceClaim('/repo/a', 'write')]);
  const earlier = coordinator.acquire([
    workspaceClaim('/repo/a', 'write'),
    { kind: 'network', key: 'shared', access: 'write' }
  ]);
  let laterAdmitted = false;
  const later = coordinator.acquire([{ kind: 'network', key: 'shared', access: 'read' }]).then((release) => {
    laterAdmitted = true;
    return release;
  });

  blocker();
  const releaseEarlier = await earlier;
  assert.equal(laterAdmitted, false);
  releaseEarlier();
  const releaseLater = await later;
  assert.equal(laterAdmitted, true);
  releaseLater();
});

test('cancelled global fallback leaves no queue blockage and observations omit resource identities', async () => {
  const coordinator = new ToolResourceCoordinator();
  const blockerPath = '/private/workspace/root';
  const blocker = await coordinator.acquire([workspaceClaim(blockerPath, 'write')]);
  const controller = new AbortController();
  const observations = [];
  const cancelled = coordinator.acquire(
    [{ kind: 'global_fallback', key: 'all', access: 'write' }],
    controller.signal,
    (observation) => observations.push(observation)
  );
  const networkPending = coordinator.acquire([{ kind: 'network', key: 'shared', access: 'read' }]);

  controller.abort(new Error('cancel admission'));
  await assert.rejects(cancelled, /cancel admission/u);
  const releaseNetwork = await networkPending;
  assert.equal(observations.length, 1);
  assert.equal(observations[0].status, 'cancelled');
  assert.equal(observations[0].holdMs, null);
  assert.ok(observations[0].conflictKinds.includes('workspace'));
  assert.ok(!JSON.stringify(observations).includes(blockerPath));

  releaseNetwork();
  blocker();
});

test('already-aborted admission rejects asynchronously and emits a cancellation aggregate', async () => {
  const coordinator = new ToolResourceCoordinator();
  const controller = new AbortController();
  const observations = [];
  controller.abort(new Error('already cancelled'));

  await assert.rejects(
    coordinator.acquire([], controller.signal, (observation) => observations.push(observation)),
    /already cancelled/u
  );
  assert.deepEqual(observations, [{
    status: 'cancelled',
    waitMs: 0,
    holdMs: null,
    resourceKinds: ['global_fallback'],
    conflictKinds: []
  }]);
});

test('resource scopes use trusted global, workspace, app and fallback identities', async () => {
  const memory = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'memory' })
  }));
  assert.deepEqual(memory.claims.map(({ kind, key }) => [kind, key]), [
    ['memory', 'global'],
    ['memory', 'workspace:workspace-private-hash']
  ]);

  const config = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'app', modelVisibleName: 'roc_self_config' })
  }));
  assert.deepEqual(config.claims.map(({ kind, key }) => [kind, key]), [['global_config', 'roc']]);

  const backgroundTask = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'app', modelVisibleName: 'schedule_background_task' })
  }));
  assert.deepEqual(backgroundTask.claims.map(({ kind, key }) => [kind, key]), [['background_tasks', 'scheduler']]);

  const runLocal = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'app', modelVisibleName: 'write_todos' })
  }));
  assert.equal(runLocal.claims[0].kind, 'app_run');
  assert.notEqual(runLocal.claims[0].key, 'run-private-id');

  const unsupported = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'app', modelVisibleName: 'unknown_app_tool' })
  }));
  assert.deepEqual(unsupported.claims.map(({ kind, key }) => [kind, key]), [['global_fallback', 'all']]);

  const externalScope = await resolveToolAdmissionResources(input({
    policy: policy({ resourceScope: 'external' })
  }));
  assert.deepEqual(externalScope.claims.map(({ kind, key }) => [kind, key]), [['global_fallback', 'all']]);

  const missingWorkspace = await resolveToolAdmissionResources(input());
  assert.deepEqual(missingWorkspace.claims.map(({ kind, key }) => [kind, key]), [['global_fallback', 'all']]);
});

test('workspace claims canonicalize symlinks, include research identity, and reject replacement roots', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-tool-admission-'));
  const workspacePath = join(directory, 'workspace');
  const aliasPath = join(directory, 'workspace-alias');
  const movedPath = join(directory, 'workspace-moved');
  await mkdir(workspacePath);
  await symlink(workspacePath, aliasPath);
  try {
    const canonicalPath = await realpath(workspacePath);
    const workspaceStat = await stat(canonicalPath);
    const workspaceIdentity = {
      path: canonicalPath,
      dev: String(workspaceStat.dev),
      ino: String(workspaceStat.ino)
    };
    const expectedResearchKey = createHash('sha256').update('project-private-id').digest('hex');
    const resolved = await resolveToolAdmissionResources(input({
      policy: policy({
        canonicalIdentity: 'research:literature_search',
        effectClass: 'network_read',
        modelVisibleName: 'literature_search',
        resourceScope: 'network'
      }),
      workspacePath: aliasPath,
      workspaceIdentity,
      researchProjectId: 'project-private-id'
    }));

    assert.deepEqual(resolved.claims.map((claim) => claim.kind).sort(), ['network', 'research', 'workspace']);
    assert.equal(resolved.claims.find((claim) => claim.kind === 'workspace').path, canonicalPath);
    assert.equal(resolved.claims.find((claim) => claim.kind === 'research').key, expectedResearchKey);
    assert.ok(!JSON.stringify(resolved.claims).includes('project-private-id'));

    await rename(workspacePath, movedPath);
    await mkdir(workspacePath);
    await assert.rejects(resolved.verifyWorkspaceIdentity(), /tool_admission_workspace_identity_changed/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('capacity and resources are granted together without reserving either while queued', async () => {
  const coordinator = new ToolResourceCoordinator();
  const first = await coordinator.acquire([workspaceClaim('/a')], undefined, undefined, {key: 'run-a', limit: 1});
  let admitted = false;
  const waiting = coordinator.acquire([workspaceClaim('/b')], undefined, undefined, {key: 'run-a', limit: 1})
    .then(release => {admitted = true; return release;});
  const independent = await coordinator.acquire([workspaceClaim('/c')], undefined, undefined, {key: 'run-b', limit: 1});
  assert.equal(admitted, false);
  independent();
  first();
  const release = await waiting;
  assert.equal(admitted, true);
  release();
  await assert.rejects(coordinator.acquire([workspaceClaim('/a')], undefined, undefined, {key: 'run-a', limit: 0}),
    /tool_admission_capacity_invalid/);
});

test('dedicated file claims allow independent writes, serialize aliases and recheck target identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-file-claims-'));
  try {
    const workspacePath = await realpath(directory), info = await stat(workspacePath);
    const base = input({workspacePath, workspaceIdentity: {path: workspacePath, dev: String(info.dev), ino: String(info.ino)}});
    await writeFile(join(workspacePath, 'first.txt'), 'first');
    await writeFile(join(workspacePath, 'second.txt'), 'second');
    await link(join(workspacePath, 'first.txt'), join(workspacePath, 'alias.txt'));
    const resolveFile = name => resolveToolAdmissionResources({...base,
      policy: policy({canonicalIdentity: 'builtin:edit_file', modelVisibleName: 'edit_file', effectClass: 'workspace_mutation'}),
      args: {file_path: `/workspace/${name}`}});
    const first = await resolveFile('first.txt'), second = await resolveFile('second.txt'), alias = await resolveFile('alias.txt');
    assert.notEqual(first.claims[0].key, second.claims[0].key);
    assert.equal(first.claims[0].key, alias.claims[0].key);
    const coordinator = new ToolResourceCoordinator();
    const releaseFirst = await coordinator.acquire(first.claims);
    const releaseSecond = await coordinator.acquire(second.claims);
    let aliasStarted = false;
    const aliasPending = coordinator.acquire(alias.claims).then(release => {aliasStarted = true; return release;});
    await nextTurn();
    assert.equal(aliasStarted, false);
    releaseSecond();
    releaseFirst();
    (await aliasPending)();
    await rename(join(workspacePath, 'first.txt'), join(workspacePath, 'moved.txt'));
    await writeFile(join(workspacePath, 'first.txt'), 'replaced');
    await assert.rejects(first.verifyWorkspaceIdentity(), /tool_admission_target_identity_changed/);
    await second.verifyWorkspaceIdentity();
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('missing file targets track parent identity and remote names cannot narrow workspace locks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'roc-new-file-claims-'));
  try {
    const workspacePath = await realpath(directory), info = await stat(workspacePath);
    const base = input({workspacePath, workspaceIdentity: {path: workspacePath, dev: String(info.dev), ino: String(info.ino)}});
    const local = await resolveToolAdmissionResources({...base,
      policy: policy({canonicalIdentity: 'builtin:write_file', modelVisibleName: 'write_file', effectClass: 'workspace_mutation'}),
      args: {file_path: '/workspace/new/first.txt'}});
    assert.equal(local.claims[0].path, join(workspacePath, 'new', 'first.txt'));
    await local.verifyWorkspaceIdentity();
    const remote = await resolveToolAdmissionResources({...base,
      policy: policy({canonicalIdentity: 'mcp:write_file', modelVisibleName: 'write_file', effectClass: 'workspace_mutation'}),
      args: {file_path: '/workspace/new/first.txt'}});
    assert.equal(remote.claims[0].path, workspacePath);
    await mkdir(join(workspacePath, 'new'));
    await assert.rejects(local.verifyWorkspaceIdentity(), /tool_admission_target_identity_changed/);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('coalesced admission grants an unconstrained global fallback and preserves FIFO after release', async () => {
  const coordinator = new ToolResourceCoordinator();
  const release = await coordinator.acquire([{kind: 'global_fallback', key: 'all', access: 'write'}]);
  let entered = false;
  const next = coordinator.acquire([{kind: 'global_fallback', key: 'all', access: 'write'}]).then(value => {entered = true; return value;});
  await Promise.resolve(); assert.equal(entered, false);
  release(); (await next)(); assert.equal(entered, true);
});
