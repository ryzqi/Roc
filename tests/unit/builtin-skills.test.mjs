import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

/**
 * Built-in skill vendoring and installation.
 *
 * The properties that matter are layout facts, not code coverage: Deep Agents only reads one level
 * of `~/.roc/skills`, so an upstream repository's `shared/` support directories and its cross-skill
 * `../sibling/…` links have to survive being flattened. These tests build a tiny upstream shape
 * that contains both reference forms, run the same materialise → archive → install pipeline the
 * app uses, and then assert that every rewritten link resolves to a file that exists.
 *
 * The second half drives `BuiltinSkillsService.ensureInstalled` against a synthetic bundled
 * catalog: auto-install sources land, licensed (`autoInstall:false`) sources stay out until
 * `restore` is called, and a reinstall keeps the user's enable toggle.
 */

let modules;
let tempRoot;
let spec;

before(async () => {
  const [catalog, archive, snapshot, service, skillState] = await Promise.all([
    importTypeScriptModule('src/main/services/builtin-skills/catalog.ts', { platform: 'node' }),
    importTypeScriptModule('src/main/services/builtin-skills/archive.ts', { platform: 'node' }),
    importTypeScriptModule('src/main/services/builtin-skills/snapshot.ts', { platform: 'node' }),
    importTypeScriptModule('src/main/services/builtin-skills/service.ts', { platform: 'node' }),
    importTypeScriptModule('src/main/services/skill-state.ts', { platform: 'node' })
  ]);
  modules = { catalog, archive, snapshot, service, skillState };
  tempRoot = mkdtempSync(join(tmpdir(), 'roc-builtin-skills-'));
  spec = {
    id: 'demo-skills',
    displayName: 'Demo Skills',
    repo: 'demo/skills',
    ref: 'main',
    license: 'Apache-2.0',
    homepage: 'https://example.invalid',
    skillRoot: 'skills',
    supportDirs: ['shared'],
    referenceDirs: [],
    autoInstall: true,
    excludedDirectoryNames: ['tests', 'evals'],
    commit: 'commit-one',
    snapshot: null
  };
});

after(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function createDemoRepository(root) {
  write(
    join(root, 'skills', 'demo-writing', 'SKILL.md'),
    '---\nname: demo-writing\ndescription: Demo writing skill.\n---\n\nRead `shared/protocol.md` and [the shared core](../demo-shared/core.md).\n'
  );
  write(join(root, 'skills', 'demo-writing', 'references', 'local.md'), '# local\n');
  // Upstream drift: the directory is the identity Deep Agents/Roc use, so materialisation fixes `name`.
  write(join(root, 'skills', 'demo-shared', 'SKILL.md'), '---\nname: wrong-shared\ndescription: Shared layer.\n---\n\n# shared\n');
  write(join(root, 'skills', 'demo-shared', 'core.md'), '# core\n');
  write(join(root, 'shared', 'protocol.md'), '# protocol\n');
  write(join(root, 'skills', 'demo-writing', 'tests', 'ignored.md'), '# ignored\n');
}

test('materialise + archive + install keeps cross-skill and support references resolvable', async () => {
  const repositoryRoot = join(tempRoot, 'repo');
  createDemoRepository(repositoryRoot);

  const skillIds = modules.snapshot.discoverSkillIds(repositoryRoot, spec);
  assert.deepEqual(skillIds, ['demo-shared', 'demo-writing']);

  const snapshotDir = join(tempRoot, 'snapshot');
  const materialized = modules.snapshot.materializeSnapshot({
    repoRoot: repositoryRoot,
    spec,
    skillIds,
    outDir: snapshotDir,
    commit: spec.commit
  });
  assert.deepEqual(materialized.missing, []);
  assert.match(
    readFileSync(join(snapshotDir, 'skills', 'demo-shared', 'SKILL.md'), 'utf8'),
    /^---\nname: demo-shared\n/u,
    'frontmatter name must be normalized to the directory id'
  );
  assert.equal(existsSync(join(snapshotDir, 'skills', 'demo-writing', 'tests')), false, 'excluded directories must not be vendored');

  const archive = modules.archive.createTarGz(snapshotDir);
  const extracted = join(tempRoot, 'extracted');
  await modules.archive.extractTarGz(archive, extracted);
  assert.equal(readFileSync(join(extracted, 'skills', 'demo-writing', 'SKILL.md'), 'utf8'), readFileSync(join(snapshotDir, 'skills', 'demo-writing', 'SKILL.md'), 'utf8'));

  const skillsDir = join(tempRoot, 'skills-installed');
  mkdirSync(join(skillsDir, 'demo-writing'), { recursive: true });
  modules.skillState.writeSkillState(join(skillsDir, 'demo-writing'), {
    ...modules.skillState.createDefaultSkillState('user'),
    enabled: false
  });

  const installed = modules.snapshot.installBuiltinSnapshot({
    skillsDir,
    snapshotDir: extracted,
    spec,
    commit: spec.commit
  });
  assert.deepEqual(installed.installedSkillIds, ['demo-shared', 'demo-writing']);

  // The user's toggle survives an update; ownership is rewritten to the source.
  const state = modules.skillState.readSkillState(join(skillsDir, 'demo-writing'));
  assert.equal(state.enabled, false);
  assert.equal(state.origin, 'builtin');
  assert.equal(state.sourceId, spec.id);
  assert.equal(state.upstreamCommit, spec.commit);

  // `shared/protocol.md` was root-relative: it now lives in `_bundles/<id>/shared/`.
  const rewriting = readFileSync(join(skillsDir, 'demo-writing', 'SKILL.md'), 'utf8');
  assert.match(rewriting, /`\.\.\/_bundles\/demo-skills\/shared\/protocol\.md`/u);
  assert.match(rewriting, /\]\(\.\.\/demo-shared\/core\.md\)/u);
  assert.equal(existsSync(join(skillsDir, '_bundles', spec.id, 'shared', 'protocol.md')), true);
});

test('long archive paths survive the tar writer and reader', async () => {
  const deepDir = join(tempRoot, 'long');
  const deepPath = join(deepDir, ...Array.from({ length: 8 }, (_, index) => `segment-${index}`), 'file.md');
  write(deepPath, '# deep\n');
  const archive = modules.archive.createTarGz(deepDir);
  const out = join(tempRoot, 'long-out');
  await modules.archive.extractTarGz(archive, out);
  assert.equal(readFileSync(join(out, ...Array.from({ length: 8 }, (_, index) => `segment-${index}`), 'file.md'), 'utf8'), '# deep\n');
});

test('root-level skills retain sibling links and install only allowed shared resources from older bundles', () => {
  const root = join(tempRoot, 'skills-only');
  const snapshotDir = join(root, 'snapshot');
  const skillsDir = join(root, 'roc', 'skills');
  const rootSpec = { ...spec, skillRoot: '', supportDirs: ['shared'] };
  write(join(snapshotDir, 'skills', 'demo-writing', 'SKILL.md'),
    '---\nname: demo-writing\ndescription: Writing.\n---\nRead `demo-shared/core.md` and `shared/protocol.md`.\n');
  write(join(snapshotDir, 'skills', 'demo-writing', 'agents', 'writer.md'), '# Skill-owned agent prompt\n');
  write(join(snapshotDir, 'skills', 'demo-shared', 'SKILL.md'), '---\nname: demo-shared\ndescription: Shared.\n---\n');
  write(join(snapshotDir, 'skills', 'demo-shared', 'core.md'), '# Core\n');
  write(join(snapshotDir, 'support', 'shared', 'protocol.md'), 'Read `demo-shared/core.md`.\n');
  for (const dir of ['agents', 'commands', 'hooks', 'tools', 'scripts', 'docs']) {
    write(join(snapshotDir, 'support', dir, 'unrelated.txt'), 'Repository integration\n');
    write(join(skillsDir, '_bundles', spec.id, dir, 'old.txt'), 'Previous installation\n');
  }
  modules.snapshot.installBuiltinSnapshot({ skillsDir, snapshotDir, spec: rootSpec, commit: spec.commit });
  for (const dir of ['agents', 'commands', 'hooks', 'tools', 'scripts', 'docs']) {
    assert.equal(existsSync(join(skillsDir, '_bundles', spec.id, dir)), false, `${dir} must not be installed`);
  }
  assert.equal(existsSync(join(skillsDir, 'demo-writing', 'agents', 'writer.md')), true);
  assert.match(readFileSync(join(skillsDir, 'demo-writing', 'SKILL.md'), 'utf8'), /`\.\.\/demo-shared\/core\.md`/u);
  assert.match(readFileSync(join(skillsDir, '_bundles', spec.id, 'shared', 'protocol.md'), 'utf8'), /`\.\.\/\.\.\/\.\.\/demo-shared\/core\.md`/u);
});

test('empty snapshots fail without deleting installed skills', () => {
  const root = join(tempRoot, 'empty-snapshot');
  const skillsDir = join(root, 'skills');
  write(join(skillsDir, 'demo-writing', 'SKILL.md'), '# Keep installed content\n');
  modules.skillState.writeSkillState(join(skillsDir, 'demo-writing'), {
    ...modules.skillState.createDefaultSkillState('builtin'), sourceId: spec.id
  });
  assert.throws(() => modules.snapshot.installBuiltinSnapshot({
    skillsDir, snapshotDir: join(root, 'empty'), spec, commit: spec.commit
  }), /builtin_skills_snapshot_empty/u);
  assert.equal(readFileSync(join(skillsDir, 'demo-writing', 'SKILL.md'), 'utf8'), '# Keep installed content\n');
});

function bundledFixture(root) {
  const skillsDirSource = join(root, 'source');
  write(join(skillsDirSource, 'skills', 'demo-writing', 'SKILL.md'), '---\nname: demo-writing\ndescription: Demo.\n---\n');
  write(join(skillsDirSource, 'support', 'shared', 'protocol.md'), '# protocol\n');
  write(join(skillsDirSource, 'source.json'), JSON.stringify({ id: 'auto-source', commit: 'auto-commit' }));
  const archive = modules.archive.createTarGz(skillsDirSource);

  write(join(root, 'bundled', 'auto-source.tar.gz'), '');
  writeFileSync(join(root, 'bundled', 'auto-source.tar.gz'), archive);
  write(join(root, 'bundled', 'licensed-source.tar.gz'), '');
  writeFileSync(join(root, 'bundled', 'licensed-source.tar.gz'), archive);

  const autoSpec = {
    ...spec,
    id: 'auto-source',
    commit: 'auto-commit',
    snapshot: {
      fileName: 'auto-source.tar.gz',
      sha256: createHash('sha256').update(archive).digest('hex'),
      sizeBytes: archive.byteLength
    }
  };
  const licensedSpec = {
    ...autoSpec,
    id: 'licensed-source',
    displayName: 'Licensed Source',
    license: 'CC-BY-NC-4.0',
    autoInstall: false,
    commit: 'licensed-commit',
    snapshot: {
      fileName: 'licensed-source.tar.gz',
      sha256: createHash('sha256').update(archive).digest('hex'),
      sizeBytes: archive.byteLength
    }
  };
  modules.catalog.writeBuiltinSkillsCatalog(join(root, 'bundled'), {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sources: [autoSpec, licensedSpec]
  });
  return { autoSpec, licensedSpec };
}

const immediate = () => new Promise(resolve => setImmediate(resolve));

function retryClock(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0.5);
}

test('remote update retries the resolved commit after a failed archive download', async t => {
  const root = join(tempRoot, 'remote-update');
  const { autoSpec } = bundledFixture(root);
  const commit = '1234567890abcdef1234567890abcdef12345678';
  const upstream = join(root, 'upstream');
  createDemoRepository(join(upstream, `skills-${commit}`));
  const archive = modules.archive.createTarGz(upstream);
  const archives = [];
  const commits = [];
  const installed = [];
  const attemptSignals = [];
  const statePath = join(root, 'config', 'state.json');
  const service = new modules.service.BuiltinSkillsService({
    skillsDir: join(root, 'skills'),
    statePath,
    bundledRoot: join(root, 'bundled'),
    logger: { info(message) { if (message.includes('updated from upstream')) installed.push(message); }, warn() {}, error() {} },
    fetchImpl: async (url, { headers, method, signal }) => {
      assert.equal(method, 'GET');
      attemptSignals.push(signal);
      if (url.startsWith('https://api.github.com/')) {
        commits.push(headers['If-None-Match']);
        if (headers['If-None-Match'] === '"new"') return new Response(null, { status: 304 });
        return Response.json({ sha: commit }, { headers: { etag: '"new"' } });
      }
      archives.push(url);
      return archives.length === 1 ? new Response(null, { status: 503 }) : new Response(archive);
    }
  });
  t.after(() => service.shutdown());
  await service.ensureInstalled();
  retryClock(t);
  const checking = service.check();
  await immediate();
  assert.equal(archives.length, 1);
  assert.equal(installed.length, 0);
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).sources[autoSpec.id].etag, null);
  t.mock.timers.tick(1_499);
  await immediate();
  assert.equal(archives.length, 1, 'jittered backoff must elapse before retry');
  t.mock.timers.tick(1);
  const retried = await checking;
  assert.deepEqual(retried.errors, []);
  assert.equal(retried.changed, true);
  assert.equal(retried.sources.find(source => source.id === autoSpec.id).installedCommit, commit);
  const pinnedUrl = `https://codeload.github.com/${autoSpec.repo}/tar.gz/${commit}`;
  assert.deepEqual(archives, [pinnedUrl, pinnedUrl]);
  assert.deepEqual(commits, [undefined], 'archive retry must not refetch or change the resolved commit');
  assert.equal(installed.length, 1);
  assert.equal(new Set(attemptSignals).size, 3, 'each GET has a fresh attempt signal');
  assert.ok(attemptSignals.every(signal => signal.aborted), 'completed attempts release their controller');
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).sources[autoSpec.id].etag, '"new"');
  assert.deepEqual(readdirSync(join(root, 'skills')).filter(name => name.startsWith('.builtin-')), []);
  assert.equal((await service.check()).changed, false);
  assert.deepEqual(commits, [undefined, '"new"']);
  assert.equal(archives.length, 2, '304 must finish without another archive download');
  assert.equal(installed.length, 1);
});

async function networkFixture(t, respond) {
  const root = mkdtempSync(join(tempRoot, 'network-'));
  const { autoSpec } = bundledFixture(root);
  const calls = [];
  const updates = [];
  const warnings = [];
  const skillsDir = join(root, 'skills');
  const statePath = join(root, 'state.json');
  const service = new modules.service.BuiltinSkillsService({
    skillsDir, statePath, bundledRoot: join(root, 'bundled'),
    logger: {
      info(message) { if (message.includes('updated from upstream')) updates.push(message); },
      warn(message, metadata) { warnings.push({ message, metadata }); },
      error() {}
    },
    fetchImpl: async (url, init) => {
      assert.equal(init.method, 'GET');
      const call = { ...init, url: String(url), archive: String(url).startsWith('https://codeload.github.com/') };
      calls.push(call);
      const result = await respond(call, calls);
      if (result !== undefined) return result;
      assert.equal(call.archive, false, 'unexpected archive request');
      return Response.json({ sha: autoSpec.commit }, { headers: { etag: '"unchanged"' } });
    }
  });
  t.after(() => service.shutdown());
  await service.ensureInstalled();
  return {
    root, autoSpec, skillsDir, statePath, service, calls, updates, warnings,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')).sources[autoSpec.id],
    temporary: () => readdirSync(skillsDir).filter(name => name.startsWith('.builtin-'))
  };
}

function remoteArchive(root) {
  const commit = 'abcdef1234567890abcdef1234567890abcdef12';
  const upstream = join(root, 'upstream');
  createDemoRepository(join(upstream, `skills-${commit}`));
  return { commit, archive: modules.archive.createTarGz(upstream) };
}

test('builtin commit GET retries transient HTTP statuses four times with jitter and releases responses', async t => {
  for (const status of [408, 425, 429, 500, 503, 599]) {
    await t.test(String(status), async t => {
      let cancelled = 0;
      const f = await networkFixture(t, () => new Response(new ReadableStream({ cancel() { cancelled++; } }), { status }));
      retryClock(t);
      const checking = f.service.check();
      await immediate();
      for (const [delay, attempts] of [[1_500, 2], [3_000, 3], [6_000, 4]]) {
        t.mock.timers.tick(delay - 1);
        await immediate();
        assert.equal(f.calls.length, attempts - 1);
        t.mock.timers.tick(1);
        await immediate();
        assert.equal(f.calls.length, attempts);
      }
      const result = await checking;
      assert.deepEqual(result.errors, [`auto-source: github_commit_request_failed:${status}`]);
      assert.equal(result.changed, false);
      assert.equal(cancelled, 4);
      assert.equal(new Set(f.calls.map(call => call.signal)).size, 4);
      assert.ok(f.calls.every(call => call.signal.aborted));
      assert.equal(f.state().etag, null);
      assert.equal(f.state().installedCommit, f.autoSpec.commit);
      assert.deepEqual(f.temporary(), []);
    });
  }
});

test('builtin commit and archive honor Retry-After seconds and dates at the full-body boundary', async t => {
  for (const archivePhase of [false, true]) {
    for (const dateHint of [false, true]) {
      await t.test(`${archivePhase ? 'archive' : 'commit'} ${dateHint ? 'date' : 'seconds'}`, async t => {
        const now = Date.now();
        const header = dateHint ? new Date(Math.ceil(now / 1_000) * 1_000 + 10_000).toUTCString() : '10';
        let failures = 0;
        let cancelled = 0;
        let upstream;
        const f = await networkFixture(t, call => {
          if (call.archive !== archivePhase) return Response.json({ sha: upstream.commit }, { headers: { etag: '"new"' } });
          if (failures++ === 0) return new Response(new ReadableStream({ cancel() { cancelled++; } }), {
            status: 429, headers: { 'Retry-After': header }
          });
          return archivePhase ? new Response(upstream.archive) : undefined;
        });
        upstream = remoteArchive(f.root);
        retryClock(t);
        t.mock.method(Date, 'now', () => now);
        const checking = f.service.check();
        await immediate();
        const attemptsBeforeRetry = archivePhase ? 2 : 1;
        const wait = dateHint ? Date.parse(header) - now : 10_000;
        t.mock.timers.tick(wait - 1_500);
        await immediate();
        t.mock.timers.tick(1_499);
        await immediate();
        assert.equal(f.calls.length, attemptsBeforeRetry);
        assert.equal(f.updates.length, 0);
        t.mock.timers.tick(1);
        const result = await checking;
        assert.deepEqual(result.errors, []);
        assert.equal(f.calls.filter(call => call.archive === archivePhase).length, 2);
        assert.equal(cancelled, 1);
        assert.equal(f.updates.length, archivePhase ? 1 : 0);
        assert.deepEqual(f.temporary(), []);
      });
    }
  }
});

test('builtin downloads retry incomplete bodies and receive a fresh timeout for each GET', async t => {
  for (const archivePhase of [false, true]) {
    for (const timeout of [false, true]) {
      await t.test(`${archivePhase ? 'archive' : 'commit'} ${timeout ? 'timeout' : 'disconnect'}`, async t => {
        let reads = 0;
        let upstream;
        const f = await networkFixture(t, call => {
          if (call.archive !== archivePhase) return Response.json({ sha: upstream.commit }, { headers: { etag: '"new"' } });
          if (reads++ > 0) return archivePhase ? new Response(upstream.archive) : undefined;
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(Buffer.from('partial body'));
              if (timeout) call.signal.addEventListener('abort', () => controller.error(call.signal.reason), { once: true });
              else controller.error(new TypeError('terminated'));
            }
          }));
        });
        upstream = remoteArchive(f.root);
        retryClock(t);
        const checking = f.service.check();
        await immediate();
        const first = f.calls.find(call => call.archive === archivePhase);
        if (timeout) {
          t.mock.timers.tick((archivePhase ? 300_000 : 60_000) - 1);
          await immediate();
          assert.equal(first.signal.aborted, false, 'headers must not end the body timeout');
          t.mock.timers.tick(1);
          await immediate();
          assert.equal(first.signal.reason.name, 'TimeoutError');
        }
        assert.equal(reads, 1);
        assert.equal(f.state().etag, null);
        assert.equal(f.updates.length, 0);
        t.mock.timers.tick(1_499);
        await immediate();
        assert.equal(reads, 1);
        t.mock.timers.tick(1);
        const result = await checking;
        assert.deepEqual(result.errors, []);
        assert.equal(reads, 2);
        const attempts = f.calls.filter(call => call.archive === archivePhase);
        assert.notEqual(attempts[0].signal, attempts[1].signal);
        assert.ok(attempts.every(call => call.signal.aborted));
        assert.equal(f.updates.length, archivePhase ? 1 : 0);
        assert.deepEqual(f.temporary(), []);
      });
    }
  }
});

test('builtin exhausted archive retries preserve installed state and ETag for the next check', async t => {
  let upstream;
  let failArchive = true;
  const f = await networkFixture(t, call => call.archive ?
    new Response(failArchive ? null : upstream.archive, { status: failArchive ? 503 : 200 }) :
    Response.json({ sha: upstream.commit }, { headers: { etag: '"new"' } }));
  upstream = remoteArchive(f.root);
  retryClock(t);
  const checking = f.service.check();
  await immediate();
  for (const delay of [1_500, 3_000, 6_000]) {
    t.mock.timers.tick(delay);
    await immediate();
  }
  assert.deepEqual((await checking).errors, ['auto-source: github_archive_request_failed:503']);
  assert.equal(f.calls.filter(call => call.archive).length, 4);
  assert.equal(f.state().installedCommit, f.autoSpec.commit);
  assert.equal(f.state().etag, null);
  assert.equal(f.updates.length, 0);
  assert.deepEqual(f.temporary(), []);
  failArchive = false;
  assert.deepEqual((await f.service.check()).errors, []);
  assert.deepEqual(f.calls.filter(call => !call.archive).map(call => call.headers['If-None-Match']), [undefined, undefined]);
  assert.equal(f.state().etag, '"new"');
  assert.equal(f.state().installedCommit, upstream.commit);
  assert.equal(f.updates.length, 1);
  assert.deepEqual(f.temporary(), []);
});

test('builtin caller cancellation and shutdown stop active downloads and retry waits with cleanup', async t => {
  for (const phase of ['before', 'fetch', 'body', 'backoff', 'shutdown']) {
    await t.test(phase, async t => {
      const caller = new AbortController();
      const reason = new Error('fixture cancelled');
      let upstream;
      const f = await networkFixture(t, call => {
        if (!call.archive) return Response.json({ sha: upstream.commit });
        if (phase === 'fetch') return new Promise((resolve, reject) => {
          call.signal.addEventListener('abort', () => reject(call.signal.reason), { once: true });
        });
        if (phase === 'body' || phase === 'shutdown') return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from('partial archive'));
            call.signal.addEventListener('abort', () => controller.error(call.signal.reason), { once: true });
          }
        }));
        return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
      });
      upstream = remoteArchive(f.root);
      retryClock(t);
      if (phase === 'before') caller.abort(reason);
      const rejected = assert.rejects(f.service.check({}, caller.signal), error =>
        phase === 'shutdown' ? error === f.calls.at(-1).signal.reason && error.message === 'builtin_skills_shutdown' : error === reason);
      await immediate();
      if (phase === 'shutdown') f.service.shutdown();
      else if (phase !== 'before') caller.abort(reason);
      await rejected;
      const callsAfterCancel = f.calls.length;
      t.mock.timers.tick(600_000);
      await immediate();
      assert.equal(f.calls.length, callsAfterCancel);
      assert.equal(f.calls.length, phase === 'before' ? 0 : 2);
      assert.equal(f.service.isUpdating(), false);
      assert.equal(f.warnings.length, 0, 'caller cancellation is not recorded as a source failure');
      assert.equal(f.updates.length, 0);
      assert.equal(f.state().installedCommit, f.autoSpec.commit);
      assert.equal(f.state().etag, null);
      assert.deepEqual(f.temporary(), []);
      assert.ok(f.calls.every(call => call.signal.aborted));
      if (phase === 'shutdown') {
        await assert.rejects(f.service.check(), /builtin_skills_shutdown/u);
        assert.equal(f.calls.length, callsAfterCancel);
      }
    });
  }
});

test('builtin HTTP auth errors, complete invalid schemas and archive validation never retry', async t => {
  const failures = [
    ...[400, 401, 403, 404, 422].map(status => ({ name: String(status), response: () => new Response(null, { status }),
      error: `github_commit_request_failed:${status}` })),
    ...['{', 'null', '[]', '{}', '{"sha":0}', '{"sha":""}', '{"sha":{},"message":"network timeout"}'].map(body => ({
      name: `schema ${body}`, response: () => new Response(body), error: 'github_commit_response_invalid'
    }))
  ];
  for (const failure of failures) {
    await t.test(failure.name, async t => {
      const f = await networkFixture(t, failure.response);
      retryClock(t);
      const result = await f.service.check();
      assert.deepEqual(result.errors, [`auto-source: ${failure.error}`]);
      assert.equal(f.calls.length, 1);
      assert.equal(f.state().etag, null);
      assert.equal(f.state().installedCommit, f.autoSpec.commit);
    });
  }
  for (const layout of [false, true]) {
    await t.test(layout ? 'archive layout' : 'invalid archive', async t => {
      let upstream;
      const f = await networkFixture(t, call => call.archive ? new Response(upstream.archive) :
        Response.json({ sha: upstream.commit }, { headers: { etag: '"new"' } }));
      upstream = remoteArchive(f.root);
      if (layout) {
        const emptyRoot = join(f.root, 'empty-upstream');
        write(join(emptyRoot, 'root', 'README.md'), '# no skills\n');
        upstream.archive = modules.archive.createTarGz(emptyRoot);
      } else upstream.archive = Buffer.from('invalid archive: network timeout');
      retryClock(t);
      const result = await f.service.check();
      assert.equal(result.errors.length, 1);
      if (layout) assert.match(result.errors[0], /builtin_skills_upstream_layout_changed/u);
      assert.equal(f.calls.length, 2);
      assert.equal(f.updates.length, 0);
      assert.equal(f.state().etag, null);
      assert.equal(f.state().installedCommit, f.autoSpec.commit);
      assert.deepEqual(f.temporary(), []);
    });
  }
});

test('service installs auto sources, leaves licensed sources out until restore, and verifies checksums', async () => {
  const root = join(tempRoot, 'service');
  const { licensedSpec } = bundledFixture(root);
  const skillsDir = join(root, 'skills');
  mkdirSync(skillsDir, { recursive: true });
  const logger = { info() {}, warn() {}, error() {} };
  const options = {
    skillsDir,
    statePath: join(root, 'config', 'builtin-skills.json'),
    bundledRoot: join(root, 'bundled'),
    logger
  };

  const service = new modules.service.BuiltinSkillsService(options);
  await service.ensureInstalled();
  assert.equal(existsSync(join(skillsDir, 'demo-writing', 'SKILL.md')), true, 'auto source is installed');
  assert.equal(service.status().sources.find((source) => source.id === 'auto-source')?.installedCommit, 'auto-commit');

  // Licensed content is bundled but untouched until the user acts.
  const licensedBefore = service.status().sources.find((source) => source.id === 'licensed-source');
  assert.equal(licensedBefore?.installedCommit, null);
  assert.equal(existsSync(join(skillsDir, '_bundles', 'licensed-source')), false);

  await service.restore('licensed-source');
  const licensedAfter = service.status().sources.find((source) => source.id === 'licensed-source');
  assert.equal(licensedAfter?.installedCommit, licensedSpec.commit);
  assert.equal(existsSync(join(skillsDir, '_bundles', 'licensed-source', 'shared', 'protocol.md')), true);

  // A tampered snapshot is refused rather than installed.
  const tampered = new modules.service.BuiltinSkillsService({
    ...options,
    statePath: join(root, 'config', 'tampered.json')
  });
  const archivePath = join(root, 'bundled', 'auto-source.tar.gz');
  writeFileSync(archivePath, Buffer.from('not the archive'));
  await assert.rejects(async () => await tampered.ensureInstalled(), /builtin_skills_snapshot_checksum/u);
  service.shutdown();
});
