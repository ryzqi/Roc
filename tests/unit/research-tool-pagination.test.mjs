import {after, before, test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearchFixture, loadResearchTestApi, unknownExperiment} from './fixtures/research-test-kit.mjs';

let api;
before(async () => {api = await loadResearchTestApi();});
after(() => api?.dispose());

function connect(invoke, projectId = 'project', signal = new AbortController().signal) {
  const tools = api.createResearchTools({projectId, signal, capabilities: {invoke},
    dispatchStage: async () => assert.fail('unexpected stage dispatch'),
    dispatchReviewQuery: async () => assert.fail('unexpected review dispatch')});
  return name => tools.find(tool => tool.name === name);
}

async function modelRead(tool, args) {
  const input = {view: tool.name === 'artifact_read' && args.artifactId !== undefined ? 'get' : 'list', ...args};
  const message = await tool.invoke({type: 'tool_call', id: 'read-page', name: tool.name, args: input});
  const result = JSON.parse(message.content);
  return tool.name === 'inspect_evidence' ? result.data : result;
}

test('evidence continuation reaches every saved ID and identifies truncated previews with retrievable source IDs', async () => {
  const evidence = Array.from({length: 125}, (_, index) => ({id: `evidence-${index}`, title: `Source ${index}`,
    sourceType: 'file', documentId: `document-${index}`, chunkId: `chunk-${index}`, sourceVersion: 'parse-3',
    locator: `page:${index + 1}`, projectId: 'project', sourceId: 'file', contentHash: 'a'.repeat(64),
    createdAt: '2026-12-11T00:00:00Z', excerpt: index === 0 ? 'Exact original text '.repeat(100) : `Excerpt ${index}`}));
  const read = connect(async (name, request) => {
    assert.equal(name, 'research.evidence.listPage');
    assert.equal(request.projectId, 'project'); assert.equal(request.previewChars, 800);
    assert.ok(request.limit <= 60);
    return {total: evidence.length, items: evidence.slice(request.offset, request.offset + request.limit).map(entry =>
      ({...entry, excerpt: entry.excerpt.slice(0, 800), excerptChars: entry.excerpt.length}))};
  })('inspect_evidence');
  let page = await modelRead(read, {});
  assert.equal(page.evidence.length, 60); assert.equal(page.total, evidence.length);
  assert.equal(page.evidence[0].excerpt, evidence[0].excerpt.slice(0, 800));
  assert.equal(page.evidence[0].excerptChars, evidence[0].excerpt.length);
  assert.equal(page.evidence[0].excerptTruncated, true);
  assert.equal(page.evidence[1].excerptTruncated, false);
  assert.equal(page.evidence[0].documentId, evidence[0].documentId);
  assert.equal(page.evidence[0].chunkId, evidence[0].chunkId);
  assert.equal(page.evidence[0].sourceVersion, evidence[0].sourceVersion);
  const ids = page.evidence.map(entry => entry.id);
  while (page.nextOffset !== null) {
    const offset = page.nextOffset;
    page = await modelRead(read, {offset});
    assert.equal(page.offset, offset); assert.equal(page.total, evidence.length);
    ids.push(...page.evidence.map(entry => entry.id));
  }
  assert.deepEqual(ids, evidence.map(entry => entry.id));
  assert.deepEqual((await read.invoke({view: 'list', offset: 61, limit: 2})).data.evidence.map(entry => entry.id), ['evidence-61', 'evidence-62']);
  const {data: end} = await read.invoke({view: 'list', offset: evidence.length});
  assert.deepEqual(end.evidence, []); assert.equal(end.nextOffset, null);
  await assert.rejects(read.invoke({view: 'list', offset: evidence.length + 1}), /research_evidence_offset_out_of_range/u);
  for (const args of [{offset: -1}, {offset: 0.5}, {limit: 0}, {limit: 61}, {projectId: 'other'}]) {
    await assert.rejects(read.invoke({view: 'list', ...args}));
  }
});

test('independent markdown and claim pages reconstruct complete artifact content beyond all former truncation limits', async () => {
  const artifact = {id: 'notes', projectId: 'project', kind: 'reading_notes', stage: 'reading', title: 'Notes',
    status: 'draft', path: 'notes.md', updatedAt: '2026-11-03T00:00:00.000Z'};
  const output = {title: 'Recorded notes', verdict: 'uncertain', markdown: '# Notes\n' + '中😀 source text\n'.repeat(2000),
    claims: Array.from({length: 43}, (_, index) => ({subjectType: 'claim', status: 'hypothesis',
      content: `Claim ${index}: ` + 'Long source comparison. '.repeat(40).trimEnd(), evidenceIds: []})),
    sections: [{title: 'Late claim', claimIndexes: [42]}]};
  const read = connect(async (name, request) => {
    if (name === 'research.artifacts.get') {assert.deepEqual(request, {id: artifact.id}); return artifact;}
    assert.equal(name, 'research.artifacts.content');
    assert.deepEqual(request, {projectId: 'project', artifactId: artifact.id});
    return {output};
  })('artifact_read');
  let page = await modelRead(read, {artifactId: artifact.id});
  assert.equal(page.markdown.length, 12000); assert.equal(page.claims.length, 40);
  assert.equal(page.title, output.title); assert.deepEqual(page.sections, output.sections);
  assert.equal(page.claims[0].content, output.claims[0].content);
  const expectedVersion = page.version;
  assert.match(expectedVersion, /^[a-f0-9]{64}$/u);
  let markdown = page.markdown;
  const claims = [...page.claims];
  while (page.nextMarkdownOffset !== null || page.nextClaimsOffset !== null) {
    page = await modelRead(read, {artifactId: artifact.id, expectedVersion,
      markdownOffset: page.nextMarkdownOffset ?? page.markdownChars,
      claimsOffset: page.nextClaimsOffset ?? page.totalClaims});
    markdown += page.markdown; claims.push(...page.claims);
  }
  assert.equal(markdown, output.markdown); assert.deepEqual(claims, output.claims);
  const small = await read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: 3, markdownLimit: 7, claimsOffset: 42, claimsLimit: 1});
  assert.equal(small.markdown, 'otes\n中'); assert.equal(small.nextMarkdownOffset, 9);
  assert.equal((await read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: 9, markdownLimit: 2})).markdown, '😀');
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: 10}), /offset_splits_code_point/);
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: 9, markdownLimit: 1}), /limit_splits_code_point/);
  assert.deepEqual(small.claims, [output.claims[42]]); assert.equal(small.nextClaimsOffset, null);
  const end = await read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: output.markdown.length, claimsOffset: output.claims.length});
  assert.equal(end.markdown, ''); assert.deepEqual(end.claims, []);
  assert.equal(end.nextMarkdownOffset, null); assert.equal(end.nextClaimsOffset, null);
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: output.markdown.length + 1}), /research_artifact_markdown_offset_out_of_range/u);
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, claimsOffset: output.claims.length + 1}), /research_artifact_claims_offset_out_of_range/u);
  for (const args of [{markdownOffset: -1}, {markdownLimit: 12001}, {claimsOffset: 0.5}, {claimsLimit: 0}, {claimsLimit: 41}, {projectId: 'other'}]) {
    await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, ...args}));
  }
});

test('markdown cursors make progress across the default UTF-16 boundary and preserve lone units', async () => {
  const artifact = {id: 'notes', projectId: 'project', kind: 'reading_notes', stage: 'reading', title: 'Notes',
    status: 'draft', path: null, updatedAt: '2026-11-03T00:00:00.000Z'};
  const markdown = '中'.repeat(11999) + '🧪𠮷'.repeat(9000) + 'a\udc00';
  const output = {title: 'Notes', markdown, claims: [], sections: [], verdict: 'uncertain'};
  const read = connect(async name => name === 'research.artifacts.get' ? artifact : {output})('artifact_read');
  let text = '', offset = 0, expectedVersion;
  do {
    const page = await modelRead(read, {artifactId: artifact.id, markdownOffset: offset, expectedVersion});
    expectedVersion = page.version;
    assert.ok(page.markdown.length > 0 && page.markdown.length <= 12000);
    text += page.markdown;
    if (page.nextMarkdownOffset !== null) {
      assert.ok(page.markdown.isWellFormed());
      assert.equal(page.nextMarkdownOffset, text.length);
    }
    offset = page.nextMarkdownOffset;
  } while (offset !== null);
  assert.equal(text, markdown);
  assert.equal((await read.invoke({view: 'get', artifactId: artifact.id, expectedVersion, markdownOffset: markdown.length - 1, markdownLimit: 1})).markdown, '\udc00');
});

test('manuscript pages preserve inspected versions, full claims and sections without changing stored content', async () => {
  const f = createResearchFixture(api, 'writing');
  try {
    const artifact = f.repository.createArtifact({projectId: f.project.id, stage: 'writing', kind: 'manuscript', title: 'Draft', path: null});
    f.repository.knowledge.upsertFromSource({id: 'pagination-source', projectId: f.project.id,
      sourceType: 'file', sourceId: 'measurements.md', title: 'Recorded measurements', content: 'Recorded comparison.',
      chunks: [{content: 'Recorded comparison.', locator: 'block:0'}], embeddingPolicy: 'none'});
    const source = f.repository.evidence.capture({projectId: f.project.id, chunkId: 'pagination-source:chunk:0'});
    const claimIds = [];
    for (let index = 0; index < 43; index++) {
      const claim = f.repository.evidence.createClaim({projectId: f.project.id, artifactId: artifact.id, subjectType: 'paragraph',
        content: `Paragraph ${index}: ` + 'Unreviewed comparison. '.repeat(40), status: 'supported', evidenceIds: [source.id], experiment: unknownExperiment});
      claimIds.push(claim.id);
    }
    const sections = [{title: 'Pending review', claimIds}];
    f.repository.manuscripts.saveManuscript({artifactId: artifact.id, sections});
    await f.idle();
    const inspection = f.repository.inspectArtifact({projectId: f.project.id, artifactId: artifact.id, expectedVersion: null});
    const before = f.db.prepare('SELECT total_changes() AS count').get().count;
    const read = connect(async (name, request) => {
      if (name === 'research.artifacts.get') return f.repository.getArtifact(request.id);
      assert.equal(name, 'research.artifacts.inspect');
      assert.ok(request.expectedVersion === null || request.expectedVersion === inspection.snapshot.version);
      assert.equal(request.artifactId, artifact.id);
      assert.equal(request.projectId, f.project.id);
      return f.repository.inspectArtifact(request);
    }, f.project.id)('artifact_read');
    const first = await modelRead(read, {artifactId: artifact.id});
    const last = await modelRead(read, {artifactId: artifact.id, claimsOffset: first.nextClaimsOffset, expectedVersion: first.version});
    assert.equal(first.hasContent, true); assert.equal(first.version, inspection.snapshot.version);
    assert.equal(last.version, first.version); assert.equal(first.totalClaims, 43); assert.equal(last.nextClaimsOffset, null);
    assert.deepEqual(first.sections, sections);
    assert.deepEqual([...first.claims, ...last.claims], inspection.snapshot.claims);
    const end = await read.invoke({view: 'get', artifactId: artifact.id, expectedVersion: first.version, claimsOffset: 43});
    assert.deepEqual(end.claims, []); assert.equal(end.nextClaimsOffset, null);
    await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion: first.version, claimsOffset: 44}), /research_artifact_claims_offset_out_of_range/u);
    await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion: first.version, markdownOffset: 1}), /research_artifact_markdown_offset_out_of_range/u);
    assert.equal(f.db.prepare('SELECT total_changes() AS count').get().count, before);
  } finally {await f.close();}
});

test('empty content remains explicit and pagination retains project and cancellation guards', async () => {
  const artifact = {id: 'empty', projectId: 'project', kind: 'reading_notes', stage: 'reading', title: 'Empty notes',
    status: 'draft', path: 'empty.md', updatedAt: '2026-11-03T00:00:00.000Z'};
  let calls = 0;
  const read = connect(async name => {calls++; return name === 'research.artifacts.get' ? artifact : null;})('artifact_read');
  const empty = await read.invoke({view: 'get', artifactId: artifact.id});
  assert.equal(empty.hasContent, false); assert.equal(empty.artifact.path, artifact.path);
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion: empty.version, claimsOffset: 1}), /research_artifact_claims_offset_out_of_range/u);
  artifact.projectId = 'other'; calls = 0;
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id}), /research_artifact_project_mismatch/u);
  assert.equal(calls, 1);
  const controller = new AbortController();
  const cancelled = connect(async () => {assert.fail('aborted tool dispatched');}, 'project', controller.signal)('inspect_evidence');
  controller.abort(new Error('cancel-before-read'));
  await assert.rejects(cancelled.invoke({view: 'list', offset: 1}), /cancel-before-read/u);
  const delayed = new AbortController();
  const late = connect(async () => {delayed.abort(new Error('cancel-during-read')); return [];}, 'project', delayed.signal)('inspect_evidence');
  await assert.rejects(late.invoke({view: 'list'}), /cancel-during-read/u);
});

test('real SQLite pages bind one project, preserve ordering and UTF-16 positions, and exclude non-page rows', async () => {
  const f = createResearchFixture(api, 'reading');
  try {
    const id = f.project.id;
    const foreign = f.repository.createProject({title: 'Other project', description: 'Other', workspacePath: '/tmp/roc-pagination-other'}).id;
    const evidenceInsert = f.db.prepare(`INSERT INTO research_evidence
      (id, project_id, document_id, chunk_id, source_type, source_id, source_version, title, locator, excerpt, content_hash, created_at)
      VALUES (?, ?, 'source', ?, 'file', 'paper', 'v1', 'Paper', 'page:1', ?, ?, ?)`);
    const artifactInsert = f.db.prepare(`INSERT INTO research_artifacts
      (id, project_id, stage, kind, title, path, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, 'draft', ?, ?)`);
    const timestamp = '2026-12-11T00:00:00Z';
    const unicode = '汉'.repeat(799) + '😀' + ' fragment';
    f.db.transaction(() => {
      for (let n = 0; n < 125; n++) {
        evidenceInsert.run(`ev-${n}`, id, `chunk-${n}`, n === 124 ? unicode : 'Text '.repeat(500), 'a'.repeat(64), timestamp);
        artifactInsert.run(`artifact-${n}`, id, n % 2 === 0 ? 'reading' : 'writing',
          n % 2 === 0 ? 'reading_notes' : 'manuscript', `Artifact ${n}`, timestamp, timestamp);
      }
      evidenceInsert.run('foreign-evidence', foreign, 'foreign-chunk', 'External', 'b'.repeat(64), timestamp);
      artifactInsert.run('foreign-artifact', foreign, 'reading', 'reading_notes', 'External', timestamp, timestamp);
    })();
    const allEvidence = f.repository.evidence.list(id);
    const allArtifacts = f.repository.listArtifacts(id, 'reading');
    const totalChanges = () => f.db.prepare('SELECT total_changes() AS count').get().count;
    const before = totalChanges();
    const toolFor = connect(async (name, request) => {
      assert.equal(request.projectId, id);
      if (name === 'research.evidence.listPage') return f.repository.evidence.listPage(id, request.offset, request.limit, request.previewChars);
      assert.equal(name, 'research.artifacts.listPage');
      return f.repository.listArtifactPage(id, request.stage, request.offset, request.limit);
    }, id);
    const evidence = toolFor('inspect_evidence');
    const first = await modelRead(evidence, {limit: 1});
    assert.deepEqual([first.total, first.nextOffset], [125, 1]);
    assert.equal(first.evidence[0].id, allEvidence[0].id);
    assert.equal(first.evidence[0].excerpt, '汉'.repeat(799));
    assert.equal(first.evidence[0].excerptChars, unicode.length);
    assert.ok(first.evidence[0].excerptTruncated);
    const middle = await modelRead(evidence, {offset: 30, limit: 60});
    assert.deepEqual(middle.evidence.map(row => row.id), allEvidence.slice(30, 90).map(row => row.id));
    assert.deepEqual((await modelRead(evidence, {offset: 125})).evidence, []);
    const artifacts = toolFor('artifact_read');
    const firstArtifact = await modelRead(artifacts, {stage: 'reading', limit: 30});
    const secondArtifact = await modelRead(artifacts, {stage: 'reading', offset: firstArtifact.nextOffset, limit: 60});
    assert.equal(firstArtifact.total, f.repository.countArtifacts(id, 'reading'));
    assert.equal(f.repository.countArtifacts(id), 125);
    assert.equal(secondArtifact.nextOffset, null);
    assert.deepEqual([...firstArtifact.artifacts, ...secondArtifact.artifacts].map(row => row.id), allArtifacts.map(row => row.id));
    assert.deepEqual((await modelRead(artifacts, {stage: 'reading', offset: firstArtifact.total})).artifacts, []);
    await assert.rejects(artifacts.invoke({view: 'list', stage: 'reading', offset: firstArtifact.total + 1}), /research_artifact_offset_out_of_range/u);
    for (const args of [{projectId: foreign}, {offset: -1}, {offset: Number.MAX_SAFE_INTEGER + 1}, {limit: 61}]) {
      await assert.rejects(artifacts.invoke({view: 'list', ...args}));
    }
    assert.equal(totalChanges(), before);
  } finally {await f.close();}
});


test('a continuation rejects an edited artifact even when the saved timestamp is unchanged', async () => {
  const now = '2026-11-03T00:00:00.000Z';
  const artifact = {id: 'versioned', projectId: 'project', kind: 'reading_notes', stage: 'reading', title: 'Notes',
    status: 'approved', path: null, updatedAt: now};
  const output = {title: 'Notes', markdown: 'cold proof', claims: [], sections: [], verdict: 'ready'};
  let calls = 0;
  const read = connect(async name => {calls++; return name === 'research.artifacts.get' ? artifact : {output};})('artifact_read');
  const first = await modelRead(read, {artifactId: artifact.id, markdownLimit: 4});
  assert.equal(first.markdown, 'cold');
  const before = calls;
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, markdownOffset: first.nextMarkdownOffset}));
  assert.equal(calls, before, 'no version means do not read a continuation');
  output.markdown = 'warm proof';
  await assert.rejects(read.invoke({view: 'get', artifactId: artifact.id, expectedVersion: first.version,
    markdownOffset: first.nextMarkdownOffset}), /research_artifact_page_stale/u);
  const restart = await modelRead(read, {artifactId: artifact.id});
  assert.equal(restart.markdown, 'warm proof');
  assert.notEqual(restart.version, first.version);
});
