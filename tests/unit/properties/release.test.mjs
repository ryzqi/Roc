import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createReleasePlan, publishMacRelease} from '../../../scripts/release-mac.mjs';
import {asyncProperty, fc, property} from '../../property-support.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const sha = fc.uint8Array({minLength: 20, maxLength: 20}).map(value => Buffer.from(value).toString('hex'));
const version = fc.tuple(fc.nat(99), fc.nat(99), fc.nat(99), fc.boolean())
  .map(([major, minor, patch, beta]) => `${major}.${minor}.${patch}${beta ? '-beta.1' : ''}`);

property(['726c3be'], 'snapshot identity binds version, full commit and prerelease policy',
  [version, sha, fc.boolean()], (version, commit, explicit) => {
    const plan = createReleasePlan({version, commit, repository: 'fixture/release', ...(explicit ? {tag: `v${version}`} : {})});
    assert.equal(plan.tag, explicit ? `v${version}` : `v${version}${version.includes('-') ? '.' : '-'}build.${commit.slice(0, 12)}`);
    assert.equal(plan.prerelease, !explicit || version.includes('-'));
    assert.equal(plan.assetName, `Roc-${plan.tag.slice(1)}-mac-arm64.zip`);
    assert.throws(() => createReleasePlan({version, commit, repository: 'fixture/release', tag: `${plan.tag}-wrong`}), /must match/);
  });

// The fake is the GitHub wire boundary. Production release orchestration, hashing,
// metadata, validation and retry behavior remain real; no network writes occur.
async function fixture(version, commit, payload, faults) {
  const directory = await mkdtemp(join(tmpdir(), 'roc-property-release-'));
  const plan = createReleasePlan({version, commit, repository: 'fixture/release'});
  const bytes = Buffer.from(payload);
  const manifest = {schemaVersion: 1, repository: plan.repository, tag: plan.tag, version,
    commit, sourceDirty: false, platform: 'darwin', architecture: 'arm64',
    asset: {name: plan.assetName, sha256: digest(bytes), size: bytes.length}};
  const calls = [];
  let release = null, builds = 0, uploadIndex = 0;
  const absent = () => {const error = new Error('not found'); error.stderr = '(HTTP 404)'; throw error;};
  const run = (command, args) => {
    assert.equal(command, 'gh'); assert.equal(args[0], 'api');
    const endpoint = args[1], method = args[args.indexOf('--method') + 1];
    const operation = args.includes('--method') ? method : 'GET';
    calls.push({endpoint, operation, args});
    if (endpoint.startsWith('https://uploads.github.com/')) {
      assert.equal(operation, 'POST');
      const path = args[args.indexOf('--input') + 1];
      const data = readFileSync(path), name = new URL(endpoint).searchParams.get('name');
      const asset = {name, state: 'uploaded', size: data.length, digest: `sha256:${digest(data)}`};
      const index = uploadIndex++;
      if (faults.upload === index) asset.digest = `sha256:${'0'.repeat(64)}`;
      release.assets.push(asset);
      return JSON.stringify(asset);
    }
    const path = endpoint.slice(`repos/${plan.repository}/`.length);
    if (path === `commits/${commit}`) return JSON.stringify({sha: commit});
    if (path.startsWith('git/ref/tags/')) return absent();
    if (path.startsWith('releases/tags/')) return release?.draft === false ? JSON.stringify(release) : absent();
    if (path === 'releases?per_page=100') return ''; // Newly created drafts are deliberately invisible.
    if (path === 'releases' && operation === 'POST') {
      const bodyArgument = args.find(value => value.startsWith('body=@'));
      release = {id: 73, tag_name: plan.tag, target_commitish: commit, draft: true,
        prerelease: plan.prerelease, assets: [], html_url: `https://github.com/fixture/release/releases/${plan.tag}`,
        body: readFileSync(bodyArgument.slice('body=@'.length), 'utf8'),
        upload_url: `https://${faults.host ? 'attacker.invalid' : 'uploads.github.com'}/repos/${plan.repository}/releases/73/assets{?name,label}`};
      return JSON.stringify(release);
    }
    if (path === 'releases/73' && operation === 'PATCH') {
      if (args.includes('draft=false')) release.draft = false;
      return JSON.stringify(release);
    }
    throw new Error(`Unexpected release fixture request: ${operation} ${endpoint}`);
  };
  return {directory, plan, manifest, calls, run,
    prepareArchive: async () => {builds++; await writeFile(join(directory, plan.assetName), bytes); return manifest;},
    get builds() {return builds;}, get release() {return release;}};
}

asyncProperty(['726c3be', '48da634', 'd226a02'], 'creation response publishes only fully verified assets and retry reuses immutable bytes',
  [version, sha, fc.uint8Array({minLength: 1, maxLength: 1024})], async (version, commit, bytes) => {
    const f = await fixture(version, commit, bytes, {});
    try {
      const result = await publishMacRelease(f);
      assert.equal(result.sha256, f.manifest.asset.sha256);
      assert.equal(result.reused, false);
      assert.equal(f.builds, 1);
      assert.equal(f.release.draft, false);
      assert.equal(f.release.assets.length, 3);
      const uploads = f.calls.filter(call => call.endpoint.startsWith('https://uploads.github.com/'));
      const publication = f.calls.findIndex(call => call.args.includes('draft=false'));
      assert.equal(uploads.length, 3);
      assert.ok(uploads.every(call => f.calls.indexOf(call) < publication));
      const before = f.calls.length;
      assert.equal((await publishMacRelease(f)).reused, true);
      assert.equal(f.builds, 1);
      assert.ok(f.calls.slice(before).every(call => call.operation === 'GET'));
    } finally {await rm(f.directory, {recursive: true, force: true});}
  });

asyncProperty(['48da634', 'd226a02'], 'wrong upload origins and corrupt asset receipts never publish a draft',
  [version, sha, fc.uint8Array({minLength: 1, maxLength: 256}), fc.integer({min: -1, max: 2})],
  async (version, commit, bytes, failure) => {
    const f = await fixture(version, commit, bytes, failure < 0 ? {host: true} : {upload: failure});
    try {
      await assert.rejects(publishMacRelease(f), /invalid draft or upload URL|different SHA-256/);
      assert.equal(f.release.draft, true);
      assert.ok(f.calls.every(call => !call.args.includes('draft=false')));
      if (failure < 0) assert.ok(f.calls.every(call => !call.endpoint.startsWith('https://')));
    } finally {await rm(f.directory, {recursive: true, force: true});}
  }, {examples: [['0.1.0', 'a'.repeat(40), new Uint8Array([1]), -1]]});
