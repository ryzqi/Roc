import assert from 'node:assert/strict';
import {after, before, test} from 'node:test';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {loadResearchTestApi} from './fixtures/research-test-kit.mjs';

let api;
before(async () => { api = await loadResearchTestApi(); });
after(() => api.dispose());

test('compact model lease releases only after proven parser exit, including wrapped failures', async () => {
  const uncertain = code => Object.assign(new Error(code), {code});
  const cases = [
    {error: null, releases: 1},
    {error: new Error('research_process_failed'), releases: 1},
    {error: new DOMException('cancelled', 'AbortError'), releases: 1},
    ...['research_process_kill_failed', 'research_process_supervision_failed', 'research_process_completion_failed']
      .map(code => ({error: uncertain(code), releases: 0})),
    {error: new AggregateError([new Error('cleanup_failed', {cause: uncertain('research_process_kill_failed')})]), releases: 0}
  ];
  for (const scenario of cases) {
    let acquired = 0, released = 0;
    const tools = new api.ResearchToolchain(null), receipt = {fixture: 'bounded-receipt'};
    tools.models = {tryRequireCompact: async () => {acquired++; return {files: {}, manifest: 'fixture'};},
      releaseCompact: () => {released++;}};
    tools.job = async () => {if (scenario.error) throw scenario.error; return receipt;};
    const pending = tools.parseDocumentReceipt({sourcePath: '/fixture/document.pdf', projectRoot: '/fixture',
      outputDir: '/fixture/job/output', jobDir: '/fixture/job', options: {tier: 'compact', device: 'cpu', pageRange: ''}});
    if (scenario.error) await assert.rejects(pending, error => error === scenario.error);
    else assert.equal(await pending, receipt);
    assert.equal(acquired, 1);
    assert.equal(released, scenario.releases, scenario.error?.message ?? 'success');
  }
});

test('missing production worker refuses metadata processing instead of executing in the main process', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'roc-worker-contract-'));
  try {
    const root = await realpath(temporary);
    await writeFile(join(root, 'input.json'), '[]');
    const tools = new api.ResearchToolchain(null);
    await assert.rejects(tools.normalizeBibliography({
      projectRoot: root, sourcePath: join(root, 'input.json'), outputDir: join(root, 'output'), jobDir: root,
      admission: { projectId: null, priority: 'user' }
    }), /research_worker_unavailable/u);
  } finally {
    await rm(temporary, {recursive: true, force: true});
  }
});

test('missing production worker refuses PDF import metadata decoding in the main process', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'roc-metadata-worker-contract-'));
  try {
    const root = await realpath(temporary);
    await writeFile(join(root, 'input.pdf'), '%PDF-invalid');
    const tools = new api.ResearchToolchain(null);
    await assert.rejects(tools.inspectDocumentMetadata({
      projectRoot: root, sourcePath: join(root, 'input.pdf'), outputDir: join(root, 'output'), jobDir: root,
      expectedSourceHash: 'a'.repeat(64), admission: {projectId: null, priority: 'user'}
    }), /research_worker_unavailable/u);
  } finally {
    await rm(temporary, {recursive: true, force: true});
  }
});
