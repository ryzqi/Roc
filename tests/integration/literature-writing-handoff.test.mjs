import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fulltextMarkers, fulltextToolNames, prepareFulltextFixture} from '../../scripts/verify-agent-literature-fulltext.mjs';

test('acquired papers reach vectors, cited Wiki sections and a source-bound manuscript draft', {timeout: 60_000}, async () => {
  const fixture = await prepareFulltextFixture({writingFixture: true});
  try {
    await fixture.start();
    const search = await fixture.invoke(fulltextToolNames.search, {query: 'Synthetic secure agents', sources: ['openalex'],
      limit: 4, maxPages: 1, yearFrom: 2024, yearTo: 2026});
    const operations = await Promise.all([1, 2].map(index => {
      const candidate = search.candidates.find(item => item.record.doi === `10.5555/roc-fulltext-${index}`);
      assert.ok(candidate);
      return fixture.invoke(fulltextToolNames.add, {requestId: `optical-paper-${index}`, topicTitle: `Optical calibration group ${index}`,
        entries: [{kind: 'candidate', searchId: search.searchId, candidateId: candidate.candidateId}]});
    }));
    const deadline = Date.now() + 25_000;
    let state;
    do {
      state = await fixture.invoke('fixture.inspect');
      if (state.jobs.length === 2 && state.jobs.every(job => job.status === 'ready')) break;
      assert.ok(state.jobs.every(job => !['failed', 'blocked', 'unavailable'].includes(job.status)), JSON.stringify(state.jobs));
      await delay(40);
    } while (Date.now() < deadline);
    assert.equal(state.jobs.filter(job => job.status === 'ready').length, 2, JSON.stringify(state.jobs));
    const [marker, otherMarker] = fulltextMarkers;
    const paper = state.documents.find(document => JSON.stringify(document.parsed?.content).includes(marker));
    const distractor = state.documents.find(document => JSON.stringify(document.parsed?.content).includes(otherMarker));
    assert.ok(paper && distractor && paper.document.id !== distractor.document.id);
    const documentId = paper.document.id, parseId = paper.document.currentParseId;
    assert.ok(paper.ir && paper.generationId && paper.allLeafVectors && paper.wiki.ready);
    assert.ok(state.embeddedTexts.some(text => text.includes(marker) && text.includes('The observed latency was')));
    assert.ok(!JSON.stringify(state.items.map(item => item.metadata)).includes(marker), 'body-only marker');
    const indexed = await fixture.invoke('fixture.searchBody', {marker});
    assert.ok(indexed.hits.some(hit => hit.content.includes(marker) && hit.keywordRank !== null && hit.vectorRank !== null));

    const wiki = await fixture.invoke('fixture.wikiBatch', {batchId: operations[0].operationId});
    assert.equal(wiki.result.coverage.complete, true);
    const card = wiki.sources.find(source => source.receipt.documentId === documentId)?.snapshot;
    assert.ok(card);
    const cited = [['method', 'uses a fixed optical calibration target'], ['results', 'The observed latency was 42 ms'],
      ['limitations', 'We did not evaluate irregular sampling']].map(([role, cue]) => {
      const source = card.sections.find(item => item.id === `paper:${role}`).paperSources[0];
      const original = card.originals.find(original => original.source.chunkId === source.chunkId);
      assert.ok(original?.text.includes(cue), role);
      assert.ok(wiki.page.current.sections.some(section => section.id === `acquisition:${role}:0` &&
        section.paperSources.some(ref => ref.chunkId === source.chunkId) && section.body.includes(cue)), role);
      return source.chunkId;
    });
    assert.equal(new Set(cited).size, 3, 'distinct source sections must not all cite the same passage');

    const result = await fixture.invoke('fixture.writeFromPaper', {documentId});
    const {observed, receipt, evidence, claims, manuscript, run, anchorId, grounding, priorImpact, impact, revision} = result;
    assert.equal(observed.artifactId, anchorId);
    assert.equal(observed.wikiNavigation.status, 'matched');
    assert.ok(observed.wikiNavigation.hints.some(hint => hint.excerpt.includes('777 ms')));
    assert.ok(observed.wikiNavigation.hints.every(hint => hint.sourceDocumentIds.every(id => id === documentId)));
    assert.ok(observed.originalPassages.some(passage => passage.page === 3 && passage.excerpt.includes('42 ms') &&
      passage.routes.includes('section_search')));
    assert.ok(observed.originalPassages.some(passage => passage.page === 4 && passage.excerpt.includes('did not evaluate irregular sampling') &&
      passage.routes.includes('counter_search')));
    assert.ok(observed.originalPassages.every(passage => !passage.excerpt.includes('777 ms') && !passage.excerpt.includes(otherMarker)));
    assert.ok(observed.sourcePapers.length && observed.sourcePapers.every(ref =>
      ref.documentId === documentId && ref.parseId === parseId && ref.generationId === paper.generationId));
    assert.ok(receipt.retrievals.some(findings => findings.hits.some(hit => hit.signals.some(signal => signal.method === 'dense'))),
      'the writing receipt must preserve a real scientific vector signal');
    assert.ok(receipt.retrievals.some(findings => findings.query.includes('counterevidence')));
    assert.equal(receipt.result.basisDigest, observed.basisDigest);
    assert.ok(receipt.wiki.some(stamp => stamp.pageId === revision.pageId && stamp.revision === revision.consumed));
    assert.ok(evidence.length > 1 && evidence.every(view => view.referenceStatus === 'recorded' &&
      view.sourceLocator.sourceHash === paper.document.sourceHash && view.sourceLocator.parseId === parseId &&
      !view.evidence.excerpt.includes('777 ms')));
    assert.deepEqual(observed.supportingClaims, [], 'Wiki and source capture do not approve a claim');

    assert.equal(run.status, 'completed');
    assert.deepEqual(run.handoff.reads, [{artifactId: anchorId, tool: 'read_artifact'}]);
    assert.equal(run.handoff.writingContexts[0].contextId, observed.contextId);
    assert.equal(run.handoff.writingContexts[0].basisDigest, observed.basisDigest);
    assert.deepEqual(manuscript.sections[0].claimIds, [claims[0].id]);
    assert.match(claims[0].content, /42 ms under fixed sampling.*did not evaluate irregular sampling/u);
    assert.doesNotMatch(claims[0].content, /777 ms/u);
    assert.ok(claims[0].evidenceIds.length > 1 && claims[0].evidenceIds.every(id => observed.originalEvidenceIds.includes(id)));
    assert.deepEqual(grounding.checkedClaimIds, [claims[0].id]);
    assert.ok(grounding.issues.some(issue => issue.code === 'human_review_required'));
    assert.ok(grounding.issues.every(issue => !['numeric_mismatch', 'unit_mismatch', 'source_stale'].includes(issue.code)),
      JSON.stringify(grounding.issues));
    for (const issue of grounding.issues.filter(issue => issue.code === 'context_changed')) {
      assert.equal(issue.message, 'Wiki 来源或修订已改变。');
      assert.ok(priorImpact.impacts.some(item => item.kind === 'wiki' && item.reason === issue.message
        && receipt.wiki.some(stamp => stamp.pageId === item.id)));
    }
    // Background compilation may append a new Wiki revision after the manuscript
    // saved. The durable receipt must match what the writer saw, not that later head.
    assert.ok(revision.before >= revision.consumed);
    assert.ok(revision.after > revision.before);
    assert.ok(impact.impacts.some(value => value.kind === 'wiki' && value.id === revision.pageId));
    assert.equal(impact.requiresHumanRevision, true);
    const end = await fixture.invoke('fixture.inspect');
    assert.deepEqual(end.counters.downloads, 2);
    assert.deepEqual(end.counters.parses, 2);
    assert.deepEqual(end.unexpectedRequests, []);
    assert.deepEqual(end.foreignKeys, []);
  } finally {await fixture.close();}
});
