import {before, after, test} from 'node:test';
import assert from 'node:assert/strict';
import {createResearchFixture, loadResearchTestApi} from './fixtures/research-test-kit.mjs';
import {importTypeScriptModule} from '../../scripts/lib/bundle-ts.mjs';

let api, acquisitionApi;
before(async () => {
  [api, acquisitionApi] = await Promise.all([
    loadResearchTestApi(), importTypeScriptModule('src/main/plugins/research/literature-acquisition-wiki.ts', {platform: 'node'})
  ]);
});
after(() => api?.dispose());

const roles = ['problem', 'contribution', 'method', 'experimental_setup', 'results', 'limitations'];
const sourceHash = 'a'.repeat(64);
const changedHash = 'b'.repeat(64);
const now = () => '2026-12-08T00:00:00.000Z';
const generate = async (_title, blocks) => ({
  sections: roles.map(role => ({role, body: blocks[0].text, chunkIds: [blocks[0].source.chunkId]}))
});
const stop = repository => Promise.all([
  repository.knowledgeJobs.shutdown(), repository.paperCards.shutdown(), repository.wiki.shutdown()
]);
const identity = (kind, projectId, key) => kind === 'library' ? `document-${key}` : `index-file-${projectId}-${key}`;

// The publication seam from the diagnosis harness: real repositories, isolated databases,
// already-parsed PDF chunks, and no providers. Card generation counts are not an identity contract.
function fixture() {
  const f = createResearchFixture(api, 'reading');
  let repository = f.repository, sequence = 0;
  const currentSources = new Map();
  const start = () => {
    repository.wiki.start();
    repository.paperCards.start(generate, {pollMs: 60_000});
  };
  const idle = async () => {
    await repository.knowledgeJobs.idle();
    await repository.paperCards.idle();
    await repository.wiki.idle();
  };
  const publish = (kind, {key = 'paper', projectId = f.project.id, hash = sourceHash,
    title = 'Identity fixture paper', content = 'identityfixture reports the original result.', enqueue = true} = {}) => {
    const documentId = identity(kind, projectId, key);
    const parseId = `${documentId}-parse-${++sequence}`;
    let paperId = `project-index:${documentId}`;
    if (kind === 'library') {
      paperId = repository.library.import([{
        metadata: {id: key, source: 'local', externalId: key, doi: null, title, authors: [], abstract: null,
          publishedYear: null, citationCount: null, url: null, openAccessUrl: null, importedAt: now(), updatedAt: now()},
        bibliography: {citationKey: key, entryType: 'article', fields: {title}, preambles: [], csl: null,
          title, authors: [], doi: null, publishedYear: null, abstract: null, url: null}
      }], projectId, {notify: false}).items[0].id;
    }
    const input = {
      id: kind === 'library' ? `document:${parseId}` : `project-index:${documentId}`,
      projectId: kind === 'library' ? null : projectId, sourceType: 'file',
      sourceId: kind === 'library' ? paperId : `papers/${key}.pdf`, title, content, embeddingPolicy: 'none',
      chunks: [{content, locator: 'PDF page 1', semantic: {paperId, parseId, sourceHash: hash,
        blockId: 'result', sectionPath: ['Results'], semanticRole: 'results',
        blockKind: 'paragraph', relatedBlockIds: []}}]
    };
    const metadata = kind === 'library'
      ? {paperId, documentId, parseId, sourceHash: hash}
      : {type: 'project-index', fileId: documentId, parseId, sourceHash: hash};
    repository.knowledge.upsertFromSource(input, metadata);
    const source = {id: input.id, documentId, input};
    currentSources.set(documentId, source);
    if (enqueue) {
      repository.queueKnowledgeFromSource(input);
      repository.flushKnowledgeFromSource();
    }
    return source;
  };
  start();
  return {
    project: f.project, get repository() {return repository;}, idle, publish,
    enqueue() {
      for (const source of currentSources.values()) repository.paperCards.enqueue(source.id);
      repository.paperCards.wake();
    },
    async restart() {
      await idle();
      await stop(repository);
      repository = new api.ResearchRepository(f.db, f.tasks, now);
      start();
      await idle();
    },
    async close() {
      if (repository !== f.repository) await stop(repository);
      await f.close();
    }
  };
}

const search = (f, query = '', offset = 0, projectId = f.project.id) =>
  f.repository.wiki.search(projectId, query, offset, {kinds: ['source']});

async function singleSource(f, message) {
  const result = await search(f);
  assert.equal(result.pages.length, 1, message);
  assert.equal(result.nextOffset, null);
  const page = f.repository.wiki.read(f.project.id, result.pages[0].id);
  assert.equal(page.page.job?.status, 'ready');
  assert.ok(page.current?.sections.length > 0, 'the logical source must remain readable');
  return page;
}

function completeHistory(f, pageId) {
  const history = [];
  for (let offset = 0; ; offset += 50) {
    const entries = f.repository.wiki.history(f.project.id, pageId, offset);
    history.push(...entries);
    if (entries.length < 50) return history;
  }
}

for (const order of [['library', 'index'], ['index', 'library']]) {
  test(`same PDF via ${order.join(' then ')} stays one source after enqueue and repository restart`, async () => {
    const f = fixture();
    try {
      for (const kind of order) {f.publish(kind); await f.idle();}
      const page = await singleSource(f, 'one PDF hash in a project must yield one source Wiki page');
      const original = f.repository.wiki.revision(f.project.id, page.page.id, page.page.revision);
      for (let i = 0; i < 2; i++) {f.enqueue(); await f.idle();}
      await singleSource(f, 'repeated enqueue must not expose aliases');
      await f.restart();
      f.enqueue(); await f.idle();
      await singleSource(f, 'repository startup must retain source identity');
      assert.equal((await search(f, 'identityfixture')).pages.length, 1, 'text search must use the same identity');
      assert.deepEqual(f.repository.wiki.revision(f.project.id, page.page.id, original.revision), original);
    } finally {await f.close();}
  });
}

test('acquisition receipts through either alias address one ready source and preserve the requested document identity', async () => {
  for (const order of [['library', 'index'], ['index', 'library']]) {
    const f = fixture();
    try {
      const sources = [];
      for (const kind of order) {sources.push(f.publish(kind)); await f.idle();}
      const other = f.repository.createProject({title: 'Unrelated acquisition', description: '',
        workspacePath: '/tmp/roc-wiki-identity-acquisition-other'});
      for (let pass = 0; pass < 2; pass++) {
        for (const source of sources) {
          assert.equal(f.repository.wiki.prepareAcquisitionSource(f.project.id, source.documentId)?.knowledgeId, source.id);
        }
        await f.idle();
        const canonical = await singleSource(f, 'preparing either acquisition alias must preserve one visible source');
        for (const source of sources) {
          const {receipt, snapshot} = f.repository.wiki.acquisitionSource(f.project.id, source.documentId);
          assert.equal(receipt.documentId, source.documentId, 'the receipt must retain the requested provenance');
          assert.equal(receipt.pageId, canonical.page.id);
          assert.equal(receipt.revision, canonical.page.revision);
          assert.equal(receipt.publication, 'wiki_page');
          assert.equal(receipt.ready, true, `${order.join(' then ')}: ${source.documentId}`);
          assert.equal(receipt.status, 'ready');
          assert.equal(receipt.error, null);
          assert.ok(receipt.generation);
          assert.ok(snapshot);
          assert.deepEqual(snapshot.receipt, receipt);
          assert.equal(snapshot.page.page.id, canonical.page.id);
          assert.equal(snapshot.sections.length, roles.length);
          assert.ok(snapshot.originals.length > 0);
          assert.ok(snapshot.originals.every(original => original.source.sourceHash === sourceHash &&
            original.text === source.input.content), 'alias receipts must cite the matching original PDF');
          const foreign = f.repository.wiki.acquisitionSource(other.id, source.documentId);
          assert.equal(foreign.receipt.status, 'missing');
          assert.equal(foreign.receipt.pageId, null);
          assert.equal(foreign.snapshot, null);
        }
        if (pass === 0) await f.restart();
      }
    } finally {await f.close();}
  }
});

test('acquisition batches containing both aliases stay ready with one source link and original quotation per role', async () => {
  for (const order of [['library', 'index'], ['index', 'library']]) {
    const f = fixture();
    try {
      const sources = [];
      for (const kind of order) {sources.push(f.publish(kind)); await f.idle();}
      const input = {projectId: f.project.id, batchId: 'alias-batch', title: 'Identity alias acquisition', total: 2,
        readyDocumentIds: sources.map(source => source.documentId)};
      let previous;
      for (let pass = 0; pass < 2; pass++) {
        const sidecar = new acquisitionApi.ResearchLiteratureAcquisitionWiki(f.repository.wiki, f.repository.paperCards);
        const reconciled = sidecar.reconcileBatch(input);
        await f.idle();
        const batch = sidecar.readBatch(f.project.id, input.batchId);
        assert.equal(reconciled.ready, true, 'both requested identities must resolve to a usable acquisition snapshot');
        assert.ok(batch);
        assert.equal(batch.ready, true);
        assert.equal(batch.status, 'ready');
        assert.equal(batch.error, null);
        assert.equal(batch.coverage.complete, true);
        assert.equal(batch.coverage.missing, 0);
        assert.equal(batch.coverage.covered, input.total);
        assert.deepEqual(new Set(batch.sources.map(source => source.documentId)), new Set(input.readyDocumentIds));
        const canonical = await singleSource(f, 'a batch containing aliases must not expose another source page');
        assert.ok(batch.sources.every(source => source.ready && source.pageId === canonical.page.id));
        const page = f.repository.wiki.read(f.project.id, batch.pageId);
        assert.equal(page.page.job?.status, 'ready');
        assert.ok(page.current.sections.every(section => section.status === 'current'),
          'batch dependencies must refer to the actual canonical card, not the requested alias card');
        assert.deepEqual(page.links.map(link => link.id), [canonical.page.id]);
        for (const section of page.current.sections) {
          assert.equal(new Set(section.links).size, section.links.length, 'section links must contain no alias duplicates');
          assert.ok(section.links.every(id => id === canonical.page.id));
        }
        const cited = page.current.sections.filter(section => section.paperSources?.length);
        assert.equal(cited.length, roles.length);
        for (const section of cited) {
          assert.equal(section.paperSources.length, 1, 'the same PDF must be quoted only once within a reading role');
          assert.equal(section.paperSources[0].sourceHash, sourceHash);
          assert.equal(section.body.split(sources[0].input.content).length - 1, 1);
        }
        if (previous) {
          assert.equal(batch.pageId, previous.pageId);
          assert.equal(batch.revision, previous.revision, 'unchanged aliases must not rewrite the batch on restart');
          assert.deepEqual(f.repository.wiki.revision(f.project.id, previous.pageId, previous.revision), previous);
        }
        previous = f.repository.wiki.revision(f.project.id, batch.pageId, batch.revision);
        if (pass === 0) await f.restart();
      }
    } finally {await f.close();}
  }
});

test('list and text search paginate logical sources without duplicate entries or omitted papers', async () => {
  const f = fixture();
  try {
    const expectedTitles = [];
    // One more than the public page size; only one of these PDFs has two ingestion paths.
    for (let i = 0; i < 51; i++) {
      const options = {key: `paper-${i}`, title: `Identity fixture paper ${i}`, hash: (i + 1).toString(16).padStart(64, '0')};
      expectedTitles.push(options.title);
      f.publish('index', options);
      if (i === 0) f.publish('library', options);
    }
    await f.idle();
    const results = [];
    for (const query of ['', 'identityfixture']) {
      const first = await search(f, query);
      assert.equal(first.nextOffset, 50, 'pagination must expose the second logical page');
      const second = await search(f, query, first.nextOffset);
      results.push({query, sizes: [first.pages.length, second.pages.length], nextOffset: second.nextOffset,
        titles: [...first.pages, ...second.pages].map(page => page.title).sort(),
        uniqueIds: new Set([...first.pages, ...second.pages].map(page => page.id)).size});
    }
    assert.deepEqual(results, ['', 'identityfixture'].map(query => ({query, sizes: [50, 1], nextOffset: null,
      titles: [...expectedTitles].sort(), uniqueIds: 51})), 'deduplicate before ranking and pagination, including text search');
  } finally {await f.close();}
});

test('different PDF hashes remain separate despite identical text, and projects do not share Wiki pages', async () => {
  const f = fixture();
  try {
    const other = f.repository.createProject({title: 'Other identity project', description: '',
      workspacePath: '/tmp/roc-wiki-identity-other'});
    f.publish('library');
    f.publish('index', {hash: changedHash});
    await f.idle();
    assert.equal((await search(f, '', 0, other.id)).pages.length, 0, 'library membership must constrain visibility');
    f.publish('index', {projectId: other.id});
    await f.idle();
    const own = await search(f), foreign = await search(f, '', 0, other.id);
    assert.equal(own.pages.length, 2, 'equal extracted text or titles cannot substitute for equal PDF bytes');
    assert.equal(foreign.pages.length, 1);
    assert.equal((await search(f, 'identityfixture')).pages.length, 2);
    assert.equal((await search(f, 'identityfixture', 0, other.id)).pages.length, 1);
    for (const page of own.pages) assert.throws(() => f.repository.wiki.read(other.id, page.id), /wiki_page_not_found/);
    assert.throws(() => f.repository.wiki.read(f.project.id, foreign.pages[0].id), /wiki_page_not_found/);
  } finally {await f.close();}
});

for (const changedSource of ['library', 'index']) {
  test(`changed bytes on the ${changedSource} source detach its former alias and keep both papers accessible`, async () => {
    const f = fixture();
    try {
      f.publish('library', {content: 'identityfixture originalmarker result.'});
      f.publish('index', {content: 'identityfixture originalmarker result.'});
      await f.idle();
      const original = await singleSource(f, 'the two sources must be identical before changing bytes');
      const snapshot = f.repository.wiki.revision(f.project.id, original.page.id, original.page.revision);
      f.publish(changedSource, {hash: changedHash, content: 'identityfixture changedmarker result.'});
      await f.idle();
      for (let pass = 0; pass < 2; pass++) {
        assert.equal((await search(f)).pages.length, 2, 'a changed source hash must not remain permanently aliased');
        const oldResult = await search(f, 'originalmarker'), newResult = await search(f, 'changedmarker');
        assert.equal(oldResult.pages.length, 1, 'the unchanged PDF must remain discoverable');
        assert.equal(newResult.pages.length, 1, 'the new PDF bytes must be independently discoverable');
        assert.notEqual(oldResult.pages[0].id, newResult.pages[0].id);
        for (const [result, marker] of [[oldResult, 'originalmarker'], [newResult, 'changedmarker']]) {
          const page = f.repository.wiki.read(f.project.id, result.pages[0].id);
          assert.ok(page.current.sections.some(section => section.status === 'current' && section.body.includes(marker)));
        }
        assert.deepEqual(f.repository.wiki.revision(f.project.id, original.page.id, snapshot.revision), snapshot);
        if (pass === 0) {await f.restart(); f.enqueue(); await f.idle();}
      }
    } finally {await f.close();}
  });
}

test('canonicalization retains legacy histories and human sections while old links route to the current source', async () => {
  const f = fixture();
  try {
    const saved = [];
    // Existing pages predate parsed metadata. Seed them through the old public seam,
    // without prescribing how the new implementation stores canonical identities or aliases.
    for (const kind of ['library', 'index']) {
      f.repository.wiki.ensurePaperPage(f.project.id, identity(kind, f.project.id, 'paper'), `Legacy ${kind}`);
      await f.idle();
      const summary = (await search(f)).pages.find(page => page.title === `Legacy ${kind}`);
      assert.ok(summary);
      let page = f.repository.wiki.read(f.project.id, summary.id);
      const body = `Human ${kind} annotation must survive.`;
      page = api.withResearchHumanContext({capability: 'research.wiki.save', projectId: f.project.id, windowId: 7}, () =>
        f.repository.wiki.save({projectId: f.project.id, pageId: page.page.id, expectedRevision: page.page.revision,
          expectedBasisDigest: page.basisDigest, section: {id: 'notes', title: 'Human notes', body,
            evidenceIds: [], claimIds: [], links: []}}, 'human'));
      saved.push({id: page.page.id, body, revisions: f.repository.wiki.history(f.project.id, page.page.id)
        .map(entry => f.repository.wiki.revision(f.project.id, page.page.id, entry.revision))});
    }
    const library = f.publish('library'); await f.idle();
    const evidence = f.repository.evidence.capture({projectId: f.project.id, chunkId: `${library.id}:chunk:0`});
    let topic = f.repository.wiki.create({projectId: f.project.id, kind: 'topic', title: 'Saved source navigation',
      evidenceIds: [evidence.id], claimIds: []});
    await f.idle();
    topic = f.repository.wiki.read(f.project.id, topic.page.id);
    topic = api.withResearchHumanContext({capability: 'research.wiki.save', projectId: f.project.id, windowId: 7}, () =>
      f.repository.wiki.save({projectId: f.project.id, pageId: topic.page.id, expectedRevision: topic.page.revision,
        expectedBasisDigest: topic.basisDigest, section: {id: 'legacy-links', title: 'Original source addresses',
          body: 'Keep both original source addresses.', evidenceIds: [], claimIds: [], links: saved.map(page => page.id)}}, 'human'));
    const oldLinks = f.repository.wiki.revision(f.project.id, topic.page.id, topic.page.revision);
    assert.deepEqual(oldLinks.sections.find(section => section.id === 'legacy-links').links, saved.map(page => page.id));
    f.publish('index');
    await f.idle(); await f.restart();
    const canonical = await singleSource(f, 'legacy duplicate records must project to one current source');
    for (const old of saved) {
      const history = f.repository.wiki.history(f.project.id, old.id);
      for (const revision of old.revisions) {
        assert.ok(history.some(entry => entry.pageId === old.id && entry.revision === revision.revision),
          'history must still address each old page and revision');
        assert.deepEqual(f.repository.wiki.revision(f.project.id, old.id, revision.revision), revision);
      }
      const page = f.repository.wiki.read(f.project.id, old.id);
      assert.equal(page.page.id, canonical.page.id, 'current reads through an old page ID must route to the canonical page');
      assert.ok(page.current.sections.some(section => section.owner === 'human' && section.body === old.body),
        'both human notes must remain readable even when their section IDs collide');
    }
    topic = f.repository.wiki.read(f.project.id, topic.page.id);
    assert.deepEqual(topic.links.map(page => page.id), [canonical.page.id], 'navigation must collapse old alias links');
    assert.equal(topic.lint.some(issue => issue.code === 'broken_link'), false);
    for (const target of new Set([...saved.map(page => page.id), canonical.page.id])) {
      assert.equal(f.repository.wiki.follow(f.project.id, topic.page.id, topic.page.revision, target).page.id, canonical.page.id);
    }
    assert.deepEqual(f.repository.wiki.revision(f.project.id, oldLinks.pageId, oldLinks.revision), oldLinks,
      'canonical navigation must not rewrite the raw link IDs in an immutable revision');
    assert.equal((await search(f, 'identityfixture')).pages.length, 1);
  } finally {await f.close();}
});

for (const budget of [
  {name: 'section count', count: 51, bodyLength: 80},
  {name: 'body length', count: 10, bodyLength: 5500}
]) {
  test(`legacy human sections exceeding the ${budget.name} budget preserve readable current pages and immutable history`, async () => {
    const f = fixture();
    try {
      const saved = [];
      for (const kind of ['library', 'index']) {
        f.repository.wiki.ensurePaperPage(f.project.id, identity(kind, f.project.id, 'paper'), `Legacy overflow ${kind}`);
        await f.idle();
        const summary = (await search(f)).pages.find(page => page.title === `Legacy overflow ${kind}`);
        assert.ok(summary);
        let page = f.repository.wiki.read(f.project.id, summary.id);
        const bodies = [];
        for (let i = 0; i < budget.count; i++) {
          const body = `overflowfixture ${kind} annotation ${i}: `.padEnd(budget.bodyLength, 'x');
          bodies.push(body);
          page = api.withResearchHumanContext({capability: 'research.wiki.save', projectId: f.project.id, windowId: 7}, () =>
            f.repository.wiki.save({projectId: f.project.id, pageId: page.page.id, expectedRevision: page.page.revision,
              expectedBasisDigest: page.basisDigest, section: {id: `notes-${i}`, title: `Human note ${i}`, body,
                evidenceIds: [], claimIds: [], links: []}}, 'human'));
        }
        const history = completeHistory(f, page.page.id);
        saved.push({id: page.page.id, bodies, history,
          revisions: history.map(entry =>
            f.repository.wiki.revision(f.project.id, page.page.id, entry.revision))});
      }
      assert.equal((await search(f)).pages.length, 2, 'each legacy page must be readable before their hashes are known');
      for (const kind of ['library', 'index']) f.publish(kind, {enqueue: false});
      // Reconcile before card compilation, so inherited prose must leave room for generated sections too.
      await singleSource(f, 'oversized combined history must not break the source directory');
      f.enqueue(); await f.idle();
      const canonical = await singleSource(f, 'the merged source must still compile within both page limits');
      assert.ok(canonical.current.sections.length <= 100);
      assert.ok(canonical.current.sections.reduce((size, section) => size + section.body.length, 0) <= 100000);
      assert.ok(canonical.current.sections.some(section => section.paperSources?.length && section.status === 'current'));
      const allBodies = new Set(saved.flatMap(page => page.bodies));
      const human = canonical.current.sections.filter(section => section.owner === 'human');
      assert.ok(human.length > budget.count, 'human notes from both old pages should be imported when space permits');
      assert.ok(human.length < allBodies.size, 'overflow must leave some complete notes in their original histories');
      assert.equal(new Set(human.map(section => section.body)).size, human.length);
      assert.ok(human.every(section => allBodies.has(section.body)), 'imported prose must never be truncated');
      assert.ok(canonical.lint.some(issue => issue.code === 'source_limit' && issue.sectionId === null));

      const histories = saved.map(page => completeHistory(f, page.id));
      for (let pass = 0; pass < 3; pass++) {
        assert.deepEqual((await search(f)).pages.map(page => page.id), [canonical.page.id]);
        assert.deepEqual((await search(f, 'identityfixture')).pages.map(page => page.id), [canonical.page.id]);
        for (const [index, old] of saved.entries()) {
          assert.deepEqual(f.repository.wiki.read(f.project.id, old.id), canonical);
          assert.deepEqual(await f.repository.wiki.readCurrent(f.project.id, old.id), canonical);
          assert.deepEqual(completeHistory(f, old.id), histories[index], 'repeated reads must not append import revisions');
        }
      }
      for (const old of saved) {
        const history = completeHistory(f, old.id);
        for (const entry of old.history) {
          assert.deepEqual(history.find(current => current.revision === entry.revision), entry);
        }
        for (const revision of old.revisions) {
          assert.deepEqual(f.repository.wiki.revision(f.project.id, old.id, revision.revision), revision,
            'every original revision, including overflow prose, must remain unchanged and addressable');
        }
      }
    } finally {await f.close();}
  });
}

test('canonical availability switching away and back preserves each human note once and retains raw revisions', async () => {
  const f = fixture();
  try {
    const saved = [];
    for (const kind of ['library', 'index']) {
      f.repository.wiki.ensurePaperPage(f.project.id, identity(kind, f.project.id, 'paper'), `Legacy availability ${kind}`);
      await f.idle();
      const summary = (await search(f)).pages.find(page => page.title === `Legacy availability ${kind}`);
      assert.ok(summary);
      let page = f.repository.wiki.read(f.project.id, summary.id);
      const body = `Human ${kind} annotation must appear exactly once after source availability changes.`;
      page = api.withResearchHumanContext({capability: 'research.wiki.save', projectId: f.project.id, windowId: 7}, () =>
        f.repository.wiki.save({projectId: f.project.id, pageId: page.page.id, expectedRevision: page.page.revision,
          expectedBasisDigest: page.basisDigest, section: {id: 'notes', title: 'Human notes', body,
            evidenceIds: [], claimIds: [], links: []}}, 'human'));
      saved.push({id: page.page.id, body});
    }
    const library = f.publish('library'); await f.idle();
    // A real document retains its byte identity while project membership makes its parse unavailable.
    // Only the publication receipt is in memory; no parser, managed file, or provider is invoked.
    f.repository.documents.import({id: library.documentId, libraryItemId: library.input.sourceId, entry: null,
      projectId: f.project.id, filename: 'source.pdf', mediaType: 'application/pdf',
      sourcePath: `documents/${library.documentId}/source.pdf`, sourceHash, size: 5}, false);
    const parseId = 'identity-availability-parse';
    f.repository.documents.begin(library.documentId, parseId);
    f.repository.documents.complete(library.documentId, parseId, {
      outputPath: `documents/${library.documentId}/runs/${parseId}/output`, files: {},
      content: {contractVersion: 6, engine: 'paddleocr.js', engineVersion: 'identity-test',
        parserVersion: 'roc-research-parser/2', parserFingerprint: changedHash, sourceHash,
        modelManifest: '', runtime: {node: process.versions.node}, tier: 'compact', parseMode: 'native-text', device: 'cpu',
        pageCount: 1, content: library.input.content,
        blocks: [{id: 'body', kind: 'paragraph', label: 'Body', text: library.input.content, locator: 'page:1',
          imageAssetId: null, locations: [{page: 1, bbox: [1, 2, 30, 40], coordinateOrigin: 'TOPLEFT'}]}], assets: [],
        artifacts: {middleJson: 'middle.json', markdown: 'document.md', structuredContent: 'structured.json'}, warnings: []}
    }, null);
    await f.idle();
    f.publish('index'); await f.idle();
    const initial = await singleSource(f, 'available identical sources must share a current page');
    assert.equal(initial.page.id, saved[0].id, 'the fixture must begin with the library page as canonical');
    const bodies = saved.map(page => page.body).sort();
    const humanBodies = page => page.current.sections.filter(section => section.owner === 'human').map(section => section.body).sort();
    assert.deepEqual(humanBodies(initial), bodies);
    const revisions = saved.flatMap(page => completeHistory(f, page.id).map(entry =>
      f.repository.wiki.revision(f.project.id, page.id, entry.revision)));

    for (const linked of [false, true]) {
      f.repository.library.link(library.input.sourceId, f.project.id, linked, {notify: false});
      f.repository.wiki.wake(); await f.idle();
      const canonical = await singleSource(f, 'availability changes must leave one compiled source');
      assert.equal(canonical.page.id, linked ? initial.page.id : saved[1].id,
        'the available alias must take over, then route back when the original source returns');
      assert.deepEqual(humanBodies(canonical), bodies, 'renaming an imported section must not duplicate its prose on a roundtrip');
      assert.deepEqual((await search(f, 'identityfixture')).pages.map(page => page.id), [canonical.page.id]);
      const histories = saved.map(page => completeHistory(f, page.id));
      for (const [index, old] of saved.entries()) {
        assert.deepEqual(f.repository.wiki.read(f.project.id, old.id), canonical);
        assert.deepEqual(await f.repository.wiki.readCurrent(f.project.id, old.id), canonical);
        assert.deepEqual(completeHistory(f, old.id), histories[index]);
      }
      for (const revision of revisions) {
        assert.deepEqual(f.repository.wiki.revision(f.project.id, revision.pageId, revision.revision), revision,
          'routing changes must preserve snapshots addressed by their original page and revision IDs');
      }
    }
  } finally {await f.close();}
});

for (const change of ['edited', 'removed by rollback']) {
  test(`unrelated alias compile revisions cannot resurrect an imported human note ${change} on the canonical page`, async () => {
    const f = fixture();
    try {
      const saved = [];
      const saveNote = (page, id, body) => api.withResearchHumanContext(
        {capability: 'research.wiki.save', projectId: f.project.id, windowId: 7}, () =>
          f.repository.wiki.save({projectId: f.project.id, pageId: page.page.id, expectedRevision: page.page.revision,
            expectedBasisDigest: page.basisDigest, section: {id, title: 'Human notes', body,
              evidenceIds: [], claimIds: [], links: []}}, 'human'));
      for (const kind of ['library', 'index']) {
        f.repository.wiki.ensurePaperPage(f.project.id, identity(kind, f.project.id, 'paper'), `Legacy resurrection ${kind}`);
        await f.idle();
        const summary = (await search(f)).pages.find(page => page.title === `Legacy resurrection ${kind}`);
        assert.ok(summary);
        const body = `Human ${kind} annotation before canonical edits.`;
        const page = saveNote(f.repository.wiki.read(f.project.id, summary.id), 'notes', body);
        saved.push({id: page.page.id, body,
          snapshot: f.repository.wiki.revision(f.project.id, page.page.id, page.page.revision)});
      }
      f.publish('library'); await f.idle();
      const beforeMerge = f.repository.wiki.read(f.project.id, saved[0].id);
      f.publish('index'); await f.idle();
      let canonical = await singleSource(f, 'both legacy pages must share one current source before the human change');
      assert.equal(canonical.page.id, saved[0].id);
      const imported = canonical.current.sections.find(section => section.owner === 'human' && section.body === saved[1].body);
      assert.ok(imported);
      const editedBody = 'Human corrected annotation replaces the imported interpretation.';
      canonical = change === 'edited' ? saveNote(canonical, imported.id, editedBody) : api.withResearchHumanContext(
        {capability: 'research.wiki.rollback', projectId: f.project.id, windowId: 7}, () =>
          f.repository.wiki.rollback({projectId: f.project.id, pageId: canonical.page.id,
            expectedRevision: canonical.page.revision, targetRevision: beforeMerge.page.revision}));
      const expectedBodies = [saved[0].body, ...(change === 'edited' ? [editedBody] : [])].sort();
      const humanBodies = page => page.current.sections.filter(section => section.owner === 'human').map(section => section.body).sort();
      assert.deepEqual(humanBodies(canonical), expectedBodies, 'the public human change must remove the old imported prose');
      const humanRevision = f.repository.wiki.revision(f.project.id, canonical.page.id, canonical.page.revision);

      // Detach and compile the alias without editing its note, then restore the shared byte identity.
      // Only the alias whole-page revision advances; its original human section remains unchanged.
      f.publish('index', {hash: changedHash, content: 'identityfixture temporary replacement result.'});
      await f.idle();
      assert.equal((await search(f)).pages.length, 2);
      const detached = f.repository.wiki.read(f.project.id, saved[1].id);
      assert.equal(detached.page.id, saved[1].id);
      assert.equal(detached.page.job?.status, 'ready');
      assert.equal(detached.current.reason, 'compile');
      assert.ok(detached.page.revision > saved[1].snapshot.revision);
      assert.deepEqual(humanBodies(detached), [saved[1].body]);
      const detachedRevision = f.repository.wiki.revision(f.project.id, detached.page.id, detached.page.revision);
      f.publish('index'); await f.idle();

      canonical = await singleSource(f, 'restoring identical bytes must return to one current source');
      assert.equal(canonical.page.id, saved[0].id);
      assert.deepEqual(humanBodies(canonical), expectedBodies,
        'an unrelated alias compile revision must not resurrect unchanged prose that the canonical human edited or removed');
      for (let pass = 0; pass < 2; pass++) {
        for (const old of saved) {
          assert.deepEqual(await f.repository.wiki.readCurrent(f.project.id, old.id), canonical);
        }
        assert.deepEqual((await search(f, 'identityfixture')).pages.map(page => page.id), [canonical.page.id]);
      }
      for (const snapshot of [...saved.map(page => page.snapshot), humanRevision, detachedRevision]) {
        assert.deepEqual(f.repository.wiki.revision(f.project.id, snapshot.pageId, snapshot.revision), snapshot,
          'original, human-edited and detached revisions must remain readable without rewriting their prose');
      }
    } finally {await f.close();}
  });
}

test('removing the canonical paper source promotes its surviving alias to a ready searchable source', async () => {
  for (const order of [['library', 'index'], ['index', 'library']]) {
    const f = fixture();
    try {
      const sources = [];
      for (const kind of order) {sources.push(f.publish(kind)); await f.idle();}
      const canonical = await singleSource(f, 'the two paths must share a current source before deletion');
      const documentIds = new Set(canonical.current.sections.flatMap(section => section.paperSources ?? [])
        .map(source => source.documentId));
      assert.equal(documentIds.size, 1);
      const removed = sources.find(source => documentIds.has(source.documentId));
      assert.ok(removed);
      const surviving = sources.find(source => source.documentId !== removed.documentId);
      assert.ok(surviving);
      // Exercise the Wiki deletion seam directly; this fixture has parsed metadata without managed PDF files.
      f.repository.wiki.removePaperSources(new Set([removed.documentId, removed.id]), new Set(), new Set());
      await f.idle();
      const promoted = await singleSource(f, `${order.join(' then ')}: the surviving alias must be compiled after deletion`);
      assert.notEqual(promoted.page.id, canonical.page.id);
      assert.ok(promoted.current.sections.every(section => section.status === 'current'));
      assert.deepEqual(new Set(promoted.current.sections.flatMap(section => section.paperSources ?? [])
        .map(source => source.documentId)), new Set([surviving.documentId]));
      assert.deepEqual((await search(f, 'identityfixture')).pages.map(page => page.id), [promoted.page.id]);
      assert.deepEqual(await f.repository.wiki.readCurrent(f.project.id, promoted.page.id), promoted);
      const {receipt, snapshot} = f.repository.wiki.acquisitionSource(f.project.id, surviving.documentId);
      assert.equal(receipt.documentId, surviving.documentId);
      assert.equal(receipt.pageId, promoted.page.id);
      assert.equal(receipt.ready, true);
      assert.equal(receipt.status, 'ready');
      assert.ok(snapshot);
      assert.equal(snapshot.page.page.id, promoted.page.id);
    } finally {await f.close();}
  }
});

test('evidence capture through either source cannot recreate a visible duplicate via its database trigger', async () => {
  const f = fixture();
  try {
    const library = f.publish('library'); await f.idle();
    // Capture before card enqueue: this must also cover the evidence INSERT trigger,
    // not just ensurePaperPage calls made by the card service.
    const indexed = f.publish('index', {enqueue: false});
    const evidence = [];
    for (const source of [indexed, library]) {
      evidence.push(f.repository.evidence.capture({projectId: f.project.id, chunkId: `${source.id}:chunk:0`}));
      f.repository.wiki.wake(); await f.idle();
      const page = await singleSource(f, 'capturing evidence from an alias must not add a second visible paper');
      assert.deepEqual(new Set(page.sources.map(source => source.evidenceId)), new Set(evidence.map(source => source.id)),
        'each capture must join the canonical evidence set before card enqueue');
    }
    assert.equal(new Set(evidence.map(source => source.id)).size, 2, 'both source identities must retain their own evidence records');
    f.enqueue(); await f.idle(); await f.restart();
    const page = await singleSource(f, 'evidence-triggered jobs and startup must converge on one source');
    assert.deepEqual(new Set(page.sources.map(source => source.evidenceId)), new Set(evidence.map(source => source.id)),
      'canonical reads must retain evidence captured through both identities');
    for (const source of evidence) {
      assert.ok(page.current.sections.some(section => section.status === 'current' && section.evidenceIds.includes(source.id)),
        'both evidence records must remain part of the current compiled page');
      assert.equal(page.sources.find(item => item.evidenceId === source.id).status, 'recorded');
    }
    assert.equal((await search(f, 'identityfixture')).pages.length, 1);
  } finally {await f.close();}
});
