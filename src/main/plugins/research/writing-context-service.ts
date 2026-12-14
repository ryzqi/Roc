import {createHash, randomUUID} from 'node:crypto';
import type {Database} from 'better-sqlite3';
import {
  prepareWritingContextRequestSchema, writingContextRequestSchema, writingContextReceiptSchema,
  writingContextResultSchema, writingGroundingResultSchema, writingImpactResultSchema,
  type PrepareWritingContextRequest, type WritingContextRequest, type WritingContextReceipt,
  type WritingContextResult, type WritingGroundingResult, type WritingGroundingIssue, type WritingImpactResult
} from '../../../shared/schemas/research-writing-context';
import {scientificSearchRequestSchema, type ScientificSearchRequest, type ScientificSearchResult} from '../../../shared/schemas/research-scientific-search';
import {scientificQueryResultSchema, type ScientificQueryResult} from '../../../shared/schemas/research-scientific-query';
import type {ScientificKnowledgeReadRequest, ScientificKnowledgeRead} from '../../../shared/schemas/research-scientific-extraction';
import type {ScientificReadRequestMemo} from './scientific-search-snapshot';
import type {ScientificSourceRef} from '../../../shared/schemas/research-scientific-source-ref';
import type {ResearchRepository} from './repository';
import type {ResearchArtifact, ResearchClaim} from '../../../shared/types';
import {checkWritingClaim, writingIssue} from './writing-grounding';
import {indexedPaperBlocks} from './paper-ir';
import {readWritingContextReceipt, writingContextBasis, type WritingContextRecord} from './writing-context-receipt';
import {writingWikiNavigation, wikiFocusDocuments, wikiWritingFocusBudgetMs, wikiWritingPaperLimit} from './writing-wiki-navigation';
import {assertWritingKnowledgeLeadsCurrent, writingKnowledgeLeads} from './writing-knowledge-leads';

export type WritingContextDependencies = {
  query(request: ScientificSearchRequest, signal?: AbortSignal): Promise<ScientificQueryResult>;
  assertCurrent(search: ScientificSearchResult, signal: AbortSignal, memo?: ScientificReadRequestMemo): Promise<() => void>;
  readKnowledge?(request: ScientificKnowledgeReadRequest, signal?: AbortSignal): Promise<ScientificKnowledgeRead>;
  /** Separate effective identities; callers must not include unrelated configuration revisions. */
  configIdentity?(): {retrieval: unknown; knowledge: unknown};
};
// This use case may read the named owners and append its receipt; it does
// not get a second copy of project, manuscript, task or evidence state.
type WritingContextStore = Pick<ResearchRepository,
  'getProject' | 'getArtifact' | 'requireEditableArtifact' | 'getWorkflow' | 'addProvenance' |
  'evidence' | 'manuscripts' | 'documents' | 'scientificIndex' | 'scientificExtraction' | 'wiki' | 'knowledge'>;

const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unique = <T>(values: T[]): T[] => [...new Map(values.map(value => [hash(value), value])).values()];
const errorCode = (error: unknown): string => error instanceof Error ? error.message.split(':')[0] : 'unknown';
const anchorChanged = '写作材料锚点状态或内容已改变。';
const goalChanged = '项目研究目标已改变。';
const writingSectionKey = (title: string): string => title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const durableAnchorDigest = (artifact: ResearchArtifact): string => {
  // Creating paragraphs updates a draft's timestamp as part of the expected writing flow.
  // Preparation's in-flight guard still compares the complete artifact; approved inputs stay strict.
  const {updatedAt: _updatedAt, ...identity} = artifact;
  return hash(artifact.status === 'draft' ? identity : artifact);
};
const writingRoutes = ['section_search', 'counter_search', 'wiki_focused_search'] as const;
type WritingOriginalPassage = NonNullable<WritingContextResult['originalPassages']>[number];
const factSources = (fact: WritingContextReceipt['facts'][number]) => [...fact.evidence,
  ...fact.conditionEvidence.flatMap(condition => condition.evidence), ...fact.value?.unitEvidence ?? []];

/** A durable, source-checked preparation receipt. Claims and the manuscript remain their existing owners. */
export class WritingContextService {
  constructor(private readonly repository: WritingContextStore, private readonly dependencies: WritingContextDependencies,
    private readonly db: Database, private readonly now: () => string = () => new Date().toISOString()) {}

  async prepare(input: PrepareWritingContextRequest, signal = new AbortController().signal): Promise<WritingContextResult> {
    const request = prepareWritingContextRequestSchema.parse(input);
    const artifact = this.anchor(request, true), artifactDigest = hash(artifact), config = this.config();
    const project = this.repository.getProject(request.projectId);
    const projectGoal = [project.title, project.description].filter(Boolean).join('\n');
    const guard = (): void => {
      signal.throwIfAborted();
      const currentAnchor = this.anchor(request, true);
      const currentProject = this.repository.getProject(request.projectId);
      if (hash(currentAnchor) !== artifactDigest || currentProject.title !== project.title ||
        currentProject.description !== project.description) throw new Error('research_writing_artifact_changed');
      if (hash(this.config()) !== hash(config)) throw new Error('research_writing_config_changed');
    };
    guard();
    const gaps: string[] = [], limitations: string[] = [];
    const query = `${request.sectionTitle}\n${request.sectionGoal}\n研究目标：${projectGoal}`.slice(0, 3800);
    const retrievals: ScientificQueryResult[] = [];
    const retrieve = async (text: string, documentIds: string[], focused = false,
      retrievalSignal = signal): Promise<ScientificQueryResult> => {
      const result = scientificQueryResultSchema.parse(await this.dependencies.query(scientificSearchRequestSchema.parse({
        projectId: request.projectId, query: text, documentIds,
        limit: focused ? 8 : 20, candidateLimit: focused ? 32 : 100, ...(focused ? {planning: 'rules'} : {})
      }), retrievalSignal));
      retrievalSignal.throwIfAborted();
      guard();
      const scope = new Set(documentIds);
      if (result.projectId !== request.projectId || result.rounds.some(round => round.plan.scope.projectId !== request.projectId)) {
        throw new Error('research_writing_project_mismatch');
      }
      if (scope.size && (result.sourceRefs.some(ref => !scope.has(ref.documentId)) ||
        result.rounds.some(round => round.plan.scope.documentIds.some(id => !scope.has(id))))) {
        throw new Error('research_writing_document_scope_mismatch');
      }
      return result;
    };
    // The routes are independent evidence strategies but belong to one operation.
    // On a hard failure, cancel the sibling, then join it before releasing the
    // capability and its database lifetime. An optional Wiki miss still degrades normally.
    const routeStop = new AbortController();
    const routeSignal = AbortSignal.any([signal, routeStop.signal]);
    let failure: {error: unknown} | undefined;
    const runRoute = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        routeSignal.throwIfAborted();
        return await work();
      } catch (error) {
        failure ??= {error};
        routeStop.abort(failure.error);
        throw error;
      }
    };
    const [navigation, originals] = await Promise.allSettled([
      runRoute(() => writingWikiNavigation(this.repository, request, routeSignal)),
      runRoute(async () => {
        for (const text of [query, `${query}\nlimitations counterevidence negative results 局限性 反面证据`]) {
          routeSignal.throwIfAborted();
          retrievals.push(await retrieve(text, request.documentIds, false, routeSignal));
        }
      })
    ]);
    signal.throwIfAborted();
    if (failure !== undefined) throw failure.error;
    if (navigation.status === 'rejected') throw navigation.reason;
    if (originals.status === 'rejected') throw originals.reason;
    const {view: wikiNavigation, stamps: wiki} = navigation.value;
    guard();
    if (wikiNavigation.status !== 'matched') limitations.push(wikiNavigation.status === 'no_match'
      ? '未找到项目和论文范围内可用的当前 Wiki 导航；本次材料由原文检索提供。'
      : 'Wiki 导航不可用或已超时；独立原文检索继续有效。');
    else {
      limitations.push('Wiki 摘要、比较及冲突线索只供导航，不能引用，也不证明科学支持；必须回到已核验的原文。');
      if (wikiNavigation.degradation) limitations.push(`wiki_navigation: ${wikiNavigation.degradation}`);
      const baselineRefs = unique(retrievals.flatMap(result => result.sourceRefs));
      const candidates = wikiFocusDocuments(wikiNavigation, new Set(baselineRefs.map(ref => ref.documentId)));
      const focused: string[] = [];
      for (const documentId of candidates) {
        if (focused.length === wikiWritingPaperLimit) break;
        if (this.repository.scientificIndex.active(request.projectId, documentId) ??
          this.repository.scientificIndex.active(null, documentId)) focused.push(documentId);
      }
      if (candidates.length && !focused.length) limitations.push('Wiki 指向的论文尚无可检索原文；保留独立检索结果。');
      if (focused.length && baselineRefs.length < 600) {
        wikiNavigation.focusedDocumentIds = focused;
        const timeout = AbortSignal.timeout(wikiWritingFocusBudgetMs);
        try {
          // Reuse the user's query, not instructions or invented facts embedded in a Wiki page.
          const result = await retrieve(query, focused, true, AbortSignal.any([signal, timeout]));
          guard();
          // Optional discovery must not make an otherwise preparable context exceed receipt budgets.
          if (!result.sourceRefs.length) limitations.push('Wiki 指向的补检未返回可定位原文；不得补写证据。');
          else if (Buffer.byteLength(JSON.stringify([...retrievals, result])) > 2 * 1024 * 1024 ||
            unique([...baselineRefs, ...result.sourceRefs]).length > 600) limitations.push('Wiki 原文补检达到写作材料预算，未纳入。');
          else {
            wikiNavigation.recoveredDocumentIds = [...new Set(result.sourceRefs.map(ref => ref.documentId))];
            retrievals.push(result);
          }
        } catch (error) {
          guard();
          if (!timeout.aborted && !['research_scientific_plan_scope_invalid', 'research_scientific_search_scope_invalid'].includes(errorCode(error))) throw error;
          limitations.push(timeout.aborted ? 'Wiki 原文补检已超时；保留独立检索结果。' : 'Wiki 指向的论文尚无可检索原文；保留独立检索结果。');
        }
      }
    }
    const refs = unique(retrievals.flatMap(result => result.sourceRefs));
    for (const [index, result] of retrievals.entries()) {
      if (result.degradation.length) limitations.push(...result.degradation.map(item => `retrieval: ${item}`));
      if (result.stopReason !== 'complete' && result.stopReason !== 'no_gain') {
        (index === 2 ? limitations : gaps).push(`retrieval_budget: ${result.stopReason}`);
      }
    }
    if (!refs.length) gaps.push('source_missing: 没有可定位的原文来源。');
    for (const documentId of request.documentIds) if (!refs.some(ref => ref.documentId === documentId)) {
      gaps.push(`source_coverage: ${documentId}`);
    }
    this.authorize(request.projectId, refs);
    const facts: WritingContextReceipt['facts'] = [];
    for (const documentId of [...new Set(refs.map(ref => ref.documentId))]) {
      const knowledge = await this.dependencies.readKnowledge?.({projectId: request.projectId, documentId, generationId: null}, signal);
      guard();
      this.authorize(request.projectId, refs);
      if (!knowledge || knowledge.state !== 'current' || knowledge.configurationError || !knowledge.knowledge || !knowledge.publishedJob ||
        !refs.some(ref => ref.documentId === documentId && ref.paperIrHash === knowledge.currentPaperIR?.sha256)) {
        gaps.push(`knowledge_missing: ${documentId}`);
        continue;
      }
      const matched = knowledge.knowledge.facts.filter(fact => fact.status === 'source_validated' && fact.generationId === knowledge.publishedJob!.id &&
        factSources(fact).every(source => source.locator !== null && refs.some(ref =>
          sameOriginalBlock(ref, source.locator!) && ref.documentId === documentId)));
      const remaining = 200 - facts.length;
      facts.push(...matched.slice(0, remaining));
      if (!matched.length) gaps.push(`facts_missing: ${documentId}`);
      if (matched.length > remaining) gaps.push('fact_budget: 部分事实超出写作上下文上限。');
    }
    // Byte-verify each round and retain only its synchronous fence. A later
    // round may have yielded while an earlier original was changed.
    const sourceFences = await this.roundFences(retrievals, signal);
    guard();
    for (const check of sourceFences) check();
    return this.db.transaction(() => {
      guard();
      this.authorize(request.projectId, refs);
      this.authorizeWiki(request.projectId, wikiNavigation.hints.flatMap(hint => hint.sourceDocumentIds));
      const knowledgeLeads = writingKnowledgeLeads(this.repository, request, retrievals);
      if (knowledgeLeads.length) limitations.push('knowledge_leads: 通用知识库命中仅是版本绑定的线索，不是论文原文或已保存 Evidence。按 chunkId/indexedVersion 核对上下文，检查真实来源后另行捕获 evidenceId；笔记不可捕获为证据。');
      this.assertFactsCurrent(request.projectId, facts);
      for (const page of wiki) {
        const current = this.repository.wiki.read(request.projectId, page.pageId);
        if (current.page.revision !== page.revision || current.basisDigest !== page.basisDigest) throw new Error('research_writing_wiki_changed');
      }
      const bindings: WritingContextReceipt['bindings'] = [];
      const passageByRef = new Map<string, WritingOriginalPassage>();
      const passageByEvidence = new Map<string, WritingOriginalPassage>();
      for (const source of refs) {
        if (!retrievals.some(result => result.rounds.some(round => round.snapshot.generations.some(generation =>
          generation.generationId === source.generationId && generation.paperIR.sha256 === source.paperIrHash)))) {
          throw new Error('research_writing_source_mismatch');
        }
        const chunkId = this.originalChunk(source);
        if (chunkId === null) {gaps.push(`evidence_unbound: ${source.documentId}/${source.objectId}`); continue;}
        const evidence = this.repository.evidence.capture({projectId: request.projectId, chunkId});
        const inspected = this.repository.evidence.inspectEvidence(evidence.id, request.projectId);
        if (inspected.referenceStatus !== 'recorded' || inspected.sourceLocator === null ||
          !sameOriginalBlock(source, inspected.sourceLocator)) {
          throw new Error('research_writing_source_mismatch');
        }
        bindings.push({source, evidenceId: evidence.id});
        const passage = passageByEvidence.get(evidence.id) ?? {evidenceId: evidence.id, documentId: source.documentId,
          page: inspected.sourceLocator.locations[0]?.page ?? null, locator: inspected.sourceLocator.rawLocator.slice(0, 500),
          excerpt: evidence.excerpt.slice(0, 420), routes: []};
        passageByEvidence.set(evidence.id, passage);
        passageByRef.set(hash(source), passage);
      }
      const rankedPassages = retrievals.map((retrieval, index) => {
        const route = writingRoutes[index]!;
        return [...new Set(retrieval.sourceRefs.flatMap(ref => {
          const passage = passageByRef.get(hash(ref));
          if (!passage) return [];
          if (!passage.routes.includes(route)) passage.routes.push(route);
          return [passage];
        }))];
      });
      // A repeating table or a dominant positive result must not crowd out the other routes.
      const passages = new Set<WritingOriginalPassage>();
      for (let i = 0; passages.size < 10 && rankedPassages.some(list => i < list.length); i++) {
        for (const list of rankedPassages) if (list[i] && passages.size < 10) passages.add(list[i]!);
      }
      const claims = this.repository.evidence.listClaims({projectId: request.projectId, artifactId: request.artifactId}).slice(0, 500);
      const originalEvidenceIds = [...new Set(bindings.map(binding => binding.evidenceId))];
      const supportingClaims = claims.filter(claim => claim.evidenceIds.some(id => originalEvidenceIds.includes(id)) &&
        this.reviewed(claim)).map(claim => claim.id);
      if (!supportingClaims.length) gaps.push('claims_unreviewed: 尚无人工确认的正式支持主张。');
      const reviewedEvidence = new Set(claims.filter(claim => supportingClaims.includes(claim.id)).flatMap(claim => claim.evidenceIds));
      if (facts.some(fact => factSources(fact).some(source => !bindings.some(binding =>
        source.locator !== null && sameOriginalBlock(binding.source, source.locator) && reviewedEvidence.has(binding.evidenceId))))) {
        gaps.push('facts_unreviewed: 部分事实尚未绑定人工审核的正式支持主张。');
      }
      const relations = this.repository.evidence.relations.list({projectId: request.projectId, claimId: null});
      const counterEvidence = unique([
        ...facts.filter(fact => fact.factType === 'limitation').map(fact => fact.predicate),
        ...relations.filter(relation => ['contradicts', 'qualifies'].includes(relation.kind) &&
          ['proposed', 'confirmed'].includes(relation.status) && originalEvidenceIds.includes(relation.evidenceId))
          .map(relation => {this.repository.evidence.relations.assertCurrent(relation); return `${relation.evidenceId}: ${relation.condition ?? relation.source.evidence.excerpt}`;})
      ]);
      if (!counterEvidence.length) gaps.push('counterevidence_missing: 定向检索未找到可验证的反面证据，不能据此宣称不存在。');
      if (facts.length) limitations.push('抽取事实仅通过原文校验；scientificApproval 为 unreviewed，正式论断仍须人工确认支持关系。');
      const result = writingContextResultSchema.parse({contextId: `writing-context:${randomUUID()}`, basisDigest: '0'.repeat(64),
        projectId: request.projectId, artifactId: request.artifactId, sourcePapers: refs,
        relevantFacts: facts.map(fact => `${fact.id}: ${fact.predicate}${fact.value ? ` (${fact.value.raw}${fact.value.rawUnit ? ` ${fact.value.rawUnit}` : ''})` : ''}`),
        originalEvidenceIds, supportingClaims, counterEvidence, knowledgeGaps: unique(gaps), limitations: unique(limitations),
        status: gaps.length ? 'incomplete' : 'ready', wikiNavigation, originalPassages: [...passages], knowledgeLeads});
      const receipt = writingContextReceiptSchema.parse({version: 'roc-writing-context/1', result, request, projectGoal,
        artifactDigest: durableAnchorDigest(artifact), config, retrievals, wiki, facts, bindings, claims,
        manuscriptDigest: this.manuscriptDigest(request.artifactId),
        relationsDigest: hash(this.repository.evidence.relations.forArtifact(request.artifactId, request.projectId)), createdAt: this.now()});
      receipt.result.basisDigest = writingContextBasis(receipt);
      const serialized = JSON.stringify(receipt);
      if (Buffer.byteLength(serialized) > 4 * 1024 * 1024) throw new Error('research_writing_receipt_budget');
      const eventId = randomUUID();
      this.db.prepare(`INSERT INTO research_workflow_events (id,project_id,stage,type,message,payload_json,created_at)
        VALUES (?,?,?,?,?,?,?)`).run(eventId, request.projectId, artifact.stage, 'writing_context_prepared', request.sectionTitle,
        JSON.stringify({contextId: result.contextId, artifactId: artifact.id, basisDigest: receipt.result.basisDigest}), receipt.createdAt);
      if (artifact.status === 'draft') {
        this.repository.addProvenance({projectId: request.projectId, artifactId: request.artifactId, subjectType: 'artifact',
          subjectId: request.artifactId, sourceType: 'workflow_event', sourceId: eventId,
          locator: result.contextId, excerpt: serialized});
      } else {
        // An approved upstream input is an immutable preparation anchor, not a writable manuscript.
        // Append only this service's checked receipt/event; the general provenance write gate stays intact.
        guard();
        this.db.prepare(`INSERT INTO research_provenance
          (id,project_id,artifact_id,subject_type,subject_id,source_type,source_id,locator,excerpt,created_at)
          VALUES (?,?,?,'artifact',?,'workflow_event',?,?,?,?)`).run(randomUUID(), request.projectId, artifact.id,
          artifact.id, eventId, result.contextId, serialized, receipt.createdAt);
      }
      // Database writes roll back if the original changes while evidence or
      // provenance is being materialized. This is the last check before commit.
      guard();
      for (const check of sourceFences) check();
      return receipt.result;
    })();
  }

  /** Revalidate an immutable worker result without another retrieval or evidence mutation. */
  async replayPrepared(input: PrepareWritingContextRequest, contextId: string,
    signal = new AbortController().signal): Promise<WritingContextResult> {
    const request = prepareWritingContextRequestSchema.parse(input);
    this.anchor(request, true);
    const row = this.db.prepare(`SELECT p.project_id,p.artifact_id,p.locator,p.excerpt,e.payload_json FROM research_provenance p
      JOIN research_workflow_events e ON e.id=p.source_id AND e.project_id=p.project_id
      WHERE p.project_id=? AND p.artifact_id=? AND p.subject_type='artifact' AND p.subject_id=p.artifact_id
      AND p.source_type='workflow_event' AND p.locator=? AND e.type='writing_context_prepared'`).get(
      request.projectId, request.artifactId, contextId) as WritingContextRecord | undefined;
    if (!row) throw new Error('research_writing_context_not_found');
    const receipt = readWritingContextReceipt(row);
    if (hash(request) !== hash(receipt.request)) throw new Error('research_writing_context_request_mismatch');
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
    const guard = (): void => {
      deadline.throwIfAborted();
      const project = this.repository.getProject(request.projectId);
      if (durableAnchorDigest(this.anchor(request, true)) !== receipt.artifactDigest ||
        [project.title, project.description].filter(Boolean).join('\n') !== receipt.projectGoal ||
        hash(this.config()) !== hash(receipt.config) ||
        hash(this.repository.evidence.listClaims({projectId: request.projectId, artifactId: request.artifactId}).slice(0, 500)) !== hash(receipt.claims) ||
        hash(this.repository.evidence.relations.forArtifact(request.artifactId, request.projectId)) !== receipt.relationsDigest ||
        this.manuscriptDigest(request.artifactId) !== receipt.manuscriptDigest) {
        throw new Error('research_writing_context_stale');
      }
      this.authorize(request.projectId, receipt.result.sourcePapers);
      this.authorizeWiki(request.projectId, receipt.result.wikiNavigation?.hints.flatMap(hint => hint.sourceDocumentIds) ?? []);
      this.assertFactsCurrent(request.projectId, receipt.facts);
      assertWritingKnowledgeLeadsCurrent(this.repository, request.projectId, receipt.result.knowledgeLeads ?? []);
      for (const page of receipt.wiki) {
        const current = this.repository.wiki.read(request.projectId, page.pageId);
        if (current.page.revision !== page.revision || current.basisDigest !== page.basisDigest) {
          throw new Error('research_writing_wiki_context_stale');
        }
      }
      for (const evidenceId of receipt.result.originalEvidenceIds) {
        if (this.repository.evidence.inspectEvidence(evidenceId, request.projectId).referenceStatus !== 'recorded') {
          throw new Error('research_writing_source_context_stale');
        }
      }
    };
    guard();
    const sourceFences = await this.roundFences(receipt.retrievals, deadline, guard);
    guard();
    for (const check of sourceFences) check();
    return receipt.result;
  }

  async checkGrounding(input: WritingContextRequest, signal = new AbortController().signal): Promise<WritingGroundingResult> {
    const request = writingContextRequestSchema.parse(input), receipt = this.read(request);
    const issues: WritingGroundingIssue[] = [];
    const finishImpacts = await this.currentImpacts(receipt, request, signal);
    const impacts = finishImpacts();
    for (const impact of impacts) if (['source', 'configuration', 'wiki'].includes(impact.kind) ||
      impact.kind === 'artifact' && [anchorChanged, goalChanged].includes(impact.reason)) {
      issues.push(writingIssue(impact.kind === 'source' ? 'source_stale' : 'context_changed', impact.reason,
        {documentId: impact.kind === 'source' ? impact.id : null}));
    }
    const manuscript = this.repository.manuscripts.getManuscript(request.artifactId);
    if (manuscript === null) issues.push(writingIssue('manuscript_missing', '先保存正文段落，才能检查实际写作内容。'));
    else {
      try {this.repository.manuscripts.inspectBundle(request);}
      catch (error) {issues.push(writingIssue('manuscript_stale', errorCode(error)));}
    }
    const target = receipt.request.sectionTitle;
    const matched = [...(manuscript?.sections ?? []).entries()].filter(([, section]) =>
      writingSectionKey(section.title) === writingSectionKey(target));
    if (manuscript !== null && matched.length !== 1) {
      issues.push(writingIssue('context_incomplete', matched.length
        ? '有多个同名章节，无法确定写作依据指向哪一节。请区分标题后重新准备。'
        : '未找到与写作依据对应的已保存章节。章节改名后请重新准备。', {sectionTitle: target}));
    }
    const checkedClaimIds: string[] = [];
    for (const [sectionIndex, section] of matched.length === 1 ? matched : []) for (const [paragraphIndex, claimId] of section.claimIds.entries()) {
      const claim = this.repository.evidence.getClaim(claimId);
      if (claim.projectId !== request.projectId || claim.artifactId !== request.artifactId) throw new Error('research_writing_project_mismatch');
      checkedClaimIds.push(claim.id);
      const location = {claimId, sectionIndex, sectionTitle: section.title, paragraphIndex};
      issues.push(...checkWritingClaim(this.repository, claim, receipt, location));
      const sourceProblems = impacts.filter(impact => impact.kind === 'source' && impact.claimIds.includes(claimId));
      issues.push(...sourceProblems.map(impact => writingIssue('source_stale', impact.reason, {...location, documentId: impact.id})));
    }
    for (const gap of receipt.result.knowledgeGaps.filter(gap => !gap.startsWith('claims_unreviewed:') && !gap.startsWith('facts_unreviewed:'))) {
      issues.push(writingIssue('context_incomplete', gap));
    }
    this.artifact(request, false);
    this.authorize(request.projectId, receipt.result.sourcePapers);
    signal.throwIfAborted();
    return writingGroundingResultSchema.parse({...request, basisDigest: receipt.result.basisDigest,
      sectionTitle: (matched.length === 1 ? matched[0]![1].title : target), status: issues.length ? 'incomplete' : 'ready', issues, checkedClaimIds});
  }

  async reviewImpact(input: WritingContextRequest, signal = new AbortController().signal): Promise<WritingImpactResult> {
    const request = writingContextRequestSchema.parse(input), receipt = this.read(request);
    const finishImpacts = await this.currentImpacts(receipt, request, signal);
    const impacts = finishImpacts();
    return writingImpactResultSchema.parse({...request, basisDigest: receipt.result.basisDigest,
      status: impacts.length ? 'changed' : 'current', impacts, requiresHumanRevision: impacts.length > 0});
  }

  private async currentImpacts(receipt: WritingContextReceipt, request: WritingContextRequest,
    signal: AbortSignal): Promise<() => WritingImpactResult['impacts']> {
    const impacts: WritingImpactResult['impacts'] = [];
    this.artifact(request, false);
    this.authorize(request.projectId, receipt.result.sourcePapers);
    const currentClaims = this.repository.evidence.listClaims({projectId: request.projectId, artifactId: request.artifactId});
    const manuscript = this.repository.manuscripts.getManuscript(request.artifactId);
    const currentState = hash([currentClaims, manuscript]);
    const add = (kind: WritingImpactResult['impacts'][number]['kind'], id: string, reason: string, evidenceIds: string[] = [], ids: string[] = []): void => {
      const claimIds = unique([...ids, ...currentClaims.filter(claim => claim.evidenceIds.some(evidenceId => evidenceIds.includes(evidenceId))).map(claim => claim.id)]);
      impacts.push({kind, id, reason, claimIds, sectionIndexes: (manuscript?.sections ?? []).flatMap((section, index) =>
        section.claimIds.some(claimId => claimIds.includes(claimId)) ? [index] : [])});
    };
    if (hash(this.config()) !== hash(receipt.config)) add('configuration', receipt.result.contextId, '写作上下文使用的有效检索或知识配置已改变。');
    if (durableAnchorDigest(this.anchor(receipt.request, false)) !== receipt.artifactDigest) add('artifact', receipt.request.artifactId, anchorChanged);
    const project = this.repository.getProject(request.projectId);
    if ([project.title, project.description].filter(Boolean).join('\n') !== receipt.projectGoal) {
      add('artifact', request.artifactId, goalChanged, [], currentClaims.map(claim => claim.id));
    }
    if (hash(this.repository.evidence.relations.forArtifact(receipt.request.artifactId, request.projectId)) !== receipt.relationsDigest) {
      add('artifact', request.artifactId, '证据关系或人工审核决定已改变。', [], currentClaims.map(claim => claim.id));
    }
    for (const documentId of new Set(receipt.facts.map(fact => fact.documentId))) {
      const facts = receipt.facts.filter(fact => fact.documentId === documentId);
      let knowledge: ScientificKnowledgeRead | undefined;
      try {knowledge = await this.dependencies.readKnowledge?.({projectId: request.projectId, documentId, generationId: null}, signal);}
      catch (error) {
        signal.throwIfAborted();
        this.authorize(request.projectId, receipt.result.sourcePapers);
        add('source', documentId, errorCode(error), receipt.bindings.filter(binding => binding.source.documentId === documentId).map(binding => binding.evidenceId));
      }
      if (!knowledge || knowledge.state !== 'current' || knowledge.configurationError ||
        facts.some(fact => !knowledge.knowledge?.facts.some(current => hash(current) === hash(fact)))) {
        add('source', documentId, '知识事实的来源、配置或发布版本已改变。',
          receipt.bindings.filter(binding => binding.source.documentId === documentId).map(binding => binding.evidenceId));
      }
    }
    const addRoundImpact = (round: ScientificSearchResult, error: unknown): void => {
      signal.throwIfAborted();
      this.authorize(request.projectId, receipt.result.sourcePapers);
      for (const generation of round.snapshot.generations) {
        const id = generation.paperIR.identity.documentId;
        add('source', id, errorCode(error),
          receipt.bindings.filter(binding => binding.source.documentId === id).map(binding => binding.evidenceId));
      }
    };
    const sourceFences = new Map<() => void, ScientificSearchResult>();
    const memo: ScientificReadRequestMemo = {};
    for (const retrieval of receipt.retrievals) for (const round of retrieval.rounds) {
      try {sourceFences.set(await this.dependencies.assertCurrent(round, signal, memo), round);}
      catch (error) {addRoundImpact(round, error);}
    }
    for (const page of receipt.wiki) {
      try {
        const current = await this.repository.wiki.readCurrent(request.projectId, page.pageId, signal);
        if (current.page.revision !== page.revision || current.basisDigest !== page.basisDigest ||
          (receipt.result.wikiNavigation
            ? receipt.result.wikiNavigation.hints.filter(hint => hint.pageId === page.pageId).some(hint =>
              !current.current?.sections.some(section => section.id === hint.sectionId && section.status === 'current'))
            : current.current?.sections.some(section => section.status === 'stale'))) add('wiki', page.pageId, 'Wiki 来源或修订已改变。');
      } catch (error) {signal.throwIfAborted(); this.authorize(request.projectId, receipt.result.sourcePapers); add('wiki', page.pageId, errorCode(error));}
    }
    for (const evidenceId of receipt.result.originalEvidenceIds) {
      try {
        const evidence = this.repository.evidence.inspectEvidence(evidenceId, request.projectId);
        if (evidence.referenceStatus !== 'recorded') add('evidence', evidenceId, '证据引用已失效。', [evidenceId]);
      } catch (error) {add('evidence', evidenceId, errorCode(error), [evidenceId]);}
    }
    for (const claim of receipt.claims.filter(claim => claim.artifactId === request.artifactId)) {
      const current = currentClaims.find(candidate => candidate.id === claim.id);
      if (!current || hash(current) !== hash(claim)) add('claim', claim.id, '正式主张已改变。', [], [claim.id]);
    }
    if (this.manuscriptDigest(request.artifactId) !== receipt.manuscriptDigest) add('paragraph', request.artifactId,
      '正文段落或主张映射已改变。', [], manuscript?.sections.flatMap(section => section.claimIds) ?? []);
    // Finalize synchronously in the caller, after its await boundary as well
    // as the Wiki reads above. Do not send a fresh-looking report on a stale round.
    return () => {
      this.artifact(request, false);
      this.anchor(receipt.request, false);
      this.authorize(request.projectId, receipt.result.sourcePapers);
      try {this.assertFactsCurrent(request.projectId, receipt.facts);}
      catch (error) {
        for (const documentId of new Set(receipt.facts.map(fact => fact.documentId))) add('source', documentId, errorCode(error),
          receipt.bindings.filter(binding => binding.source.documentId === documentId).map(binding => binding.evidenceId));
      }
      if (hash(this.config()) !== hash(receipt.config)) add('configuration', receipt.result.contextId, '写作上下文使用的有效检索或知识配置已改变。');
      if (durableAnchorDigest(this.anchor(receipt.request, false)) !== receipt.artifactDigest) add('artifact', receipt.request.artifactId, anchorChanged);
      const finalProject = this.repository.getProject(request.projectId);
      if ([finalProject.title, finalProject.description].filter(Boolean).join('\n') !== receipt.projectGoal) {
        add('artifact', request.artifactId, goalChanged, [], currentClaims.map(claim => claim.id));
      }
      if (hash([this.repository.evidence.listClaims({projectId: request.projectId, artifactId: request.artifactId}),
        this.repository.manuscripts.getManuscript(request.artifactId)]) !== currentState) throw new Error('research_writing_artifact_changed');
      signal.throwIfAborted();
      if (hash(this.repository.evidence.relations.forArtifact(receipt.request.artifactId, request.projectId)) !== receipt.relationsDigest) {
        add('artifact', receipt.request.artifactId, '证据关系或人工审核决定已改变。', [], currentClaims.map(claim => claim.id));
      }
      for (const [check, round] of sourceFences) {
        try {check();} catch (error) {addRoundImpact(round, error);}
      }
      return unique(impacts);
    };
  }

  private async roundFences(retrievals: readonly ScientificQueryResult[], signal: AbortSignal,
    guard?: () => void): Promise<Set<() => void>> {
    const checks = new Set<() => void>();
    const memo: ScientificReadRequestMemo = {};
    for (const retrieval of retrievals) for (const round of retrieval.rounds) {
      checks.add(await this.dependencies.assertCurrent(round, signal, memo));
      guard?.();
    }
    signal.throwIfAborted();
    return checks;
  }

  private read(request: WritingContextRequest): WritingContextReceipt {
    this.artifact(request, false);
    const row = this.db.prepare(`SELECT p.project_id,p.artifact_id,p.locator,p.excerpt,e.payload_json FROM research_provenance p
      JOIN research_workflow_events e ON e.id=p.source_id AND e.project_id=p.project_id
      WHERE p.project_id=? AND p.subject_type='artifact' AND p.subject_id=p.artifact_id
      AND p.source_type='workflow_event' AND p.locator=? AND e.type='writing_context_prepared'`).get(
      request.projectId, request.contextId) as WritingContextRecord | undefined;
    if (!row) throw new Error('research_writing_context_not_found');
    const receipt = readWritingContextReceipt(row);
    this.anchor(receipt.request, false);
    return receipt;
  }
  private anchor(request: Pick<WritingContextRequest, 'projectId' | 'artifactId'>, preparing: boolean) {
    const project = this.repository.getProject(request.projectId), artifact = this.repository.getArtifact(request.artifactId);
    if (artifact.projectId !== request.projectId) throw new Error('research_writing_project_mismatch');
    if (!['draft', 'approved'].includes(artifact.status) || !this.repository.getWorkflow(project.id).stages.some(stage =>
      stage.stage === artifact.stage && stage.artifactIds.includes(artifact.id))) throw new Error('research_writing_anchor_stale');
    if (preparing) {
      if (project.status === 'archived') throw new Error('research_project_archived');
      if (artifact.status !== 'approved') this.artifact(request, true);
    }
    return artifact;
  }
  private artifact(request: Pick<WritingContextRequest, 'projectId' | 'artifactId'>, editable: boolean) {
    this.repository.getProject(request.projectId);
    const artifact = editable ? this.repository.requireEditableArtifact(request.artifactId) : this.repository.getArtifact(request.artifactId);
    if (artifact.projectId !== request.projectId) throw new Error('research_writing_project_mismatch');
    if (artifact.kind !== 'manuscript') throw new Error('research_manuscript_artifact_required');
    return artifact;
  }
  private authorize(projectId: string, refs: ScientificSourceRef[]): void {
    for (const documentId of new Set(refs.map(ref => ref.documentId))) this.repository.scientificExtraction.authorizeDocument(projectId, documentId);
  }
  private authorizeWiki(projectId: string, documentIds: string[]): void {
    for (const documentId of new Set(documentIds)) this.repository.scientificExtraction.authorizeDocument(projectId, documentId);
  }
  private config(): WritingContextReceipt['config'] {
    const identity = this.dependencies.configIdentity?.() ?? {retrieval: null, knowledge: null};
    return {retrieval: hash(identity.retrieval), knowledge: hash(identity.knowledge)};
  }
  private manuscriptDigest(artifactId: string): string | null {
    const manuscript = this.repository.manuscripts.getManuscript(artifactId);
    return manuscript === null ? null : hash(manuscript);
  }
  private reviewed(claim: ResearchClaim): boolean {
    try {this.repository.evidence.assertReviewedSupport(claim); return true;} catch {return false;}
  }
  private originalChunk(source: ScientificSourceRef): string | null {
    if (!this.db.prepare('SELECT 1 FROM research_documents WHERE id=?').get(source.documentId)) return null;
    const parsed = this.repository.documents.parsed(source.documentId, source.parseId);
    if (parsed.data === null) return null;
    const blocks = indexedPaperBlocks(parsed.data.content.blocks);
    const index = blocks.findIndex(block => block.id === source.locator.blockId);
    if (index < 0) return null;
    const block = blocks[index];
    if (!block.text.trim()) return null;
    const row = this.db.prepare(`SELECT id FROM research_knowledge_chunks WHERE document_id=? AND chunk_index=?
      AND content=? AND locator=?`).get(source.knowledgeDocumentId, index, block.text, block.locator) as {id: string} | undefined;
    return row?.id ?? null;
  }
  private assertFactsCurrent(projectId: string, facts: WritingContextReceipt['facts']): void {
    for (const generationId of new Set(facts.map(fact => fact.generationId))) {
      const selected = facts.filter(fact => fact.generationId === generationId);
      if (this.repository.scientificExtraction.active(projectId, selected[0].documentId)?.id !== generationId) {
        throw new Error('research_writing_knowledge_changed');
      }
      const current = this.repository.scientificExtraction.bundle(generationId, projectId);
      if (selected.some(fact => !current.facts.some(candidate => hash(candidate) === hash(fact)))) {
        throw new Error('research_writing_knowledge_changed');
      }
    }
  }
}

function sameOriginalBlock(source: ScientificSourceRef, locator: ScientificSourceRef['locator']): boolean {
  return ['documentId', 'parseId', 'knowledgeDocumentId', 'sourceHash', 'parseHash', 'parserFingerprint', 'blockId']
    .every(key => source.locator[key as keyof typeof locator] === locator[key as keyof typeof locator]);
}
