import {ResearchWikiRepository} from './wiki-repository';
import {ResearchProcessingObserver} from './processing-trace';
import {ResearchPaperCards} from './paper-card-service';
import {recordCapabilityOperationReceipt} from '../../kernel/capability-operation-context';
import { createHash, randomUUID } from 'node:crypto';

import type { Database as DatabaseConnection } from 'better-sqlite3';

import {
  researchLatexDiagnosticSchema,
  researchProjectSchema,
  researchTemplateSchema,
  researchStageStateSchema,
  researchWorkflowEventSchema,
  researchWorkflowSnapshotSchema
} from '../../../shared/schemas/research';
import type {
  ResearchArtifact,
  ResearchArtifactCreateRequest,
  ResearchArtifactUpdateRequest,
  ResearchWorkflowEvent,
  ResearchWorkflowEventsRequest,
  ResearchProvenance,
  ResearchProvenanceCreateRequest,
  ResearchProvenanceListRequest,
  ResearchTemplate,
  ResearchTemplateCompileRequest,
  ResearchProject,
  ResearchProjectCreateRequest,
  ResearchProjectUpdateRequest,
  ResearchStageState,
  ResearchStage,
  ResearchWorkflowSnapshot,
  ResearchWorkflowTransitionRequest
} from '../../../shared/types';
import { getResearchStageRoleProfile } from './role-profiles';
import { assertResearchStageArtifacts } from './stage-artifacts';
import { ResearchEvidenceRepository } from './evidence-repository';
import { ResearchManuscriptRepository } from './manuscript-repository';
import { ResearchRunRepository } from './run-repository';
import { ResearchReviewRepository } from './review-repository';
import { ResearchLibraryRepository } from './library-repository';
import { ResearchDocumentRepository } from './document-repository';
import {ResearchDocumentAnnotationRepository} from './document-annotation-repository';
import {ResearchSystematicReviewRepository} from './systematic-review-repository';
import { ResearchIndexRepository } from './index-repository';
import { ScientificIndexRepository } from './scientific-index-repository';
import { ScientificExtractionRepository } from './scientific-extraction-repository';
import { ResearchExperimentRepository } from './experiment-repository';
import { ResearchPythonEnvironmentRepository } from './python-environment-repository';
import { ResearchNotebookRepository } from './notebook-repository';
import { ResearchExperimentResultRepository } from './experiment-result-repository';
import { ResearchFigureRepository } from './figure-repository';
import { ResearchFigureRunRepository } from './figure-run-repository';
import { ResearchExportRepository } from './export-repository';
import { ResearchIdeaRepository } from './idea-repository';
import {ResearchIdeaPlanRepository} from './idea-plan-repository';
import {ResearchProposalRepository} from './proposal-repository';
import {ResearchManuscriptSyncService} from './manuscript-sync-service';
import {ResearchImpactService} from './impact-service';
import {ResearchRepairService} from './repair-service';
import {hasResearchHumanContext} from '../../services/research-human-context';
import {ResearchArgumentOutlineService} from './argument-outline-service';
import {ResearchSubmissionProfileService} from './submission-profile-service';
import {ResearchFeedbackService} from './feedback-service';
import {ExternalExperimentService} from './external-experiment-service';
import {ResearchIdeaOutcomeRepository} from './idea-outcome-repository';
import {ResearchCitationReviewRepository} from './citation-review-repository';
import {ResearchConsistencyRepository} from './consistency-repository';
import {ResearchResponseMatrixRepository} from './response-matrix-repository';
import {ResearchJournalComplianceRepository} from './journal-compliance-repository';
import {ResearchFigureConsistencyRepository} from './figure-consistency-repository';
import {ResearchScientificReviewService} from './verification/scientific-review';
import {ResearchKnowledgeJobs} from './knowledge-jobs';
import { ResearchKnowledgeRepository, type KnowledgeSourceWrite } from './knowledge-repository';
import type { ResearchTaskRepository } from './research-task-repository';
import {researchArtifactInspectionBodySchema, researchArtifactInspectResultSchema,
  type ResearchArtifactInspectRequest, type ResearchArtifactInspectResult} from '../../../shared/schemas/research-artifact-inspector';
import {researchGateReviewContextSchema, type ResearchGateReviewRequest, type ResearchGateReviewContext} from '../../../shared/schemas/research-gate-review';
import {researchArtifactVersionsSchema, type ResearchArtifactVersion} from '../../../shared/schemas/research-artifact-version';
import {requireSearchPlanContent, searchPlanApprovalHash} from './search-strategy';
import type {ResearchProductionInput} from '../../../shared/schemas/research-production-inputs';

export const researchStages = [
  'discovery',
  'retrieval',
  'reading',
  'ideation',
  'planning',
  'experiment',
  'figure',
  'writing',
  'review',
  'revision',
  'export'
] as const;

type Clock = () => string;

export class ResearchRepository {
  readonly evidence: ResearchEvidenceRepository;
  readonly manuscripts: ResearchManuscriptRepository;
  readonly argumentOutlines: ResearchArgumentOutlineService;
  readonly submissionProfiles: ResearchSubmissionProfileService;
  readonly feedback: ResearchFeedbackService;
  readonly externalExperiments:ExternalExperimentService;
  readonly manuscriptSync: ResearchManuscriptSyncService;
  readonly impact: ResearchImpactService;
  readonly repairs: ResearchRepairService;
  readonly runs: ResearchRunRepository;
  readonly reviews: ResearchReviewRepository;
  readonly library: ResearchLibraryRepository;
  readonly documents: ResearchDocumentRepository;
  readonly documentAnnotations: ResearchDocumentAnnotationRepository;
  readonly systematicReviews: ResearchSystematicReviewRepository;
  readonly indexing: ResearchIndexRepository;
  readonly scientificIndex: ScientificIndexRepository;
  readonly scientificExtraction: ScientificExtractionRepository;
  private readonly knowledgeSourceListeners = new Set<() => void>();
  readonly experiments: ResearchExperimentRepository;
  readonly pythonEnvironments: ResearchPythonEnvironmentRepository;
  readonly notebooks: ResearchNotebookRepository;
  readonly experimentResults: ResearchExperimentResultRepository;
  readonly figures: ResearchFigureRepository;
  readonly figureRuns: ResearchFigureRunRepository;
  readonly exports: ResearchExportRepository;
  readonly ideas: ResearchIdeaRepository;
  readonly ideaPlans: ResearchIdeaPlanRepository;
  readonly proposals: ResearchProposalRepository;
  readonly ideaOutcomes: ResearchIdeaOutcomeRepository;
  readonly citationReviews: ResearchCitationReviewRepository;
  readonly journalCompliance: ResearchJournalComplianceRepository;
  readonly responseMatrix: ResearchResponseMatrixRepository;
  readonly consistency: ResearchConsistencyRepository;
  readonly figureConsistency: ResearchFigureConsistencyRepository;
  readonly scientificReviews: ResearchScientificReviewService;
  readonly knowledge: ResearchKnowledgeRepository;
  readonly wiki: ResearchWikiRepository;
  readonly paperCards: ResearchPaperCards;
  readonly knowledgeJobs: ResearchKnowledgeJobs;
  private readonly projectLanguageReady: boolean;

  constructor(
    private readonly db: DatabaseConnection,
    readonly tasks: ResearchTaskRepository,
    private readonly now: Clock = () => new Date().toISOString(),
    readonly processing = new ResearchProcessingObserver()
  ) {
    this.projectLanguageReady = this.db.prepare("SELECT 1 FROM pragma_table_info('research_projects') WHERE name = 'language'").get() !== undefined;
    this.evidence = new ResearchEvidenceRepository(db, {
      get: (id) => this.getArtifact(id),
      requireEditable: (id) => this.requireEditableArtifact(id),
      requireReviewable: (id) => this.requireRelationReviewableArtifact(id)
    }, now, id => this.library.get(id), (chunkId, projectId) => this.knowledge.chunkVersion(chunkId, projectId).indexedVersion);
    this.manuscripts = new ResearchManuscriptRepository(db, {
      get: (id) => this.getArtifact(id),
      requireEditable: (id) => this.requireEditableArtifact(id)
    }, this.evidence, now);
    this.manuscriptSync = new ResearchManuscriptSyncService(db, this, now);
    this.argumentOutlines = new ResearchArgumentOutlineService(db, this, now);
    this.submissionProfiles = new ResearchSubmissionProfileService(db, this, now);
    this.feedback = new ResearchFeedbackService(db, this, now);
    this.externalExperiments=new ExternalExperimentService(db,this,now);
    this.impact = new ResearchImpactService(db, this);
    this.repairs = new ResearchRepairService(db, this, this.impact, now);
    this.runs = new ResearchRunRepository(db, this, now);
    this.reviews = new ResearchReviewRepository(db, this, now);
    this.library = new ResearchLibraryRepository(db, this, now);
    this.documents = new ResearchDocumentRepository(db, this, now);
    this.documentAnnotations = new ResearchDocumentAnnotationRepository(db, this, now);
    this.systematicReviews = new ResearchSystematicReviewRepository(db, this, now);
    this.indexing = new ResearchIndexRepository(db, this, now);
    this.scientificIndex = new ScientificIndexRepository(db, now);
    this.scientificExtraction = new ScientificExtractionRepository(db, now);
    this.experiments = new ResearchExperimentRepository(db, this, now);
    this.pythonEnvironments = new ResearchPythonEnvironmentRepository(db, this);
    this.notebooks = new ResearchNotebookRepository(db, this, now);
    this.experimentResults = new ResearchExperimentResultRepository(db, this);
    this.figureRuns = new ResearchFigureRunRepository(db, this, now);
    this.figures = new ResearchFigureRepository(db, this, now);
    this.exports = new ResearchExportRepository(db, this, now);
    this.ideas = new ResearchIdeaRepository(db, this, now);
    this.ideaPlans = new ResearchIdeaPlanRepository(db, this, now);
    this.proposals = new ResearchProposalRepository(db, this, now);
    this.ideaOutcomes = new ResearchIdeaOutcomeRepository(db, this, now);
    this.citationReviews = new ResearchCitationReviewRepository(db, this, now);
    this.journalCompliance = new ResearchJournalComplianceRepository(db, this, now);
    this.responseMatrix = new ResearchResponseMatrixRepository(db, this, now);
    this.consistency = new ResearchConsistencyRepository(db, this, now);
    this.figureConsistency = new ResearchFigureConsistencyRepository(db, this, now);
    this.scientificReviews = new ResearchScientificReviewService(this);
    this.knowledgeJobs = new ResearchKnowledgeJobs(db, now);
    this.knowledge = new ResearchKnowledgeRepository(db, (id) => { this.getProject(id); }, now, this.processing);
    this.wiki = new ResearchWikiRepository(db, this.evidence, id => {this.getProject(id);}, now, this.knowledge, this.processing);
    this.scientificExtraction.subscribeChanges((projectId, documentId) => this.wiki.paperKnowledgeChanged(projectId, documentId));
    this.paperCards = new ResearchPaperCards(db, this.knowledge, this.wiki, undefined, this.processing);
  }

  queueKnowledgeFromSource(input: KnowledgeSourceWrite, _sourceMetadata: Record<string, unknown> = {}): void {
    this.knowledgeJobs.enqueue(input.id);
    this.paperCards.enqueue(input.id);
  }

  subscribeKnowledgeSources(listener: () => void): () => void {
    this.knowledgeSourceListeners.add(listener);
    return () => { this.knowledgeSourceListeners.delete(listener); };
  }

  flushKnowledgeFromSource(): void {
    this.knowledgeJobs.wake(); this.paperCards.wake();
    this.wiki.refreshPaperKnowledgeDependencies();
    for (const listener of this.knowledgeSourceListeners) listener();
  }

  listProjects(): ResearchProject[] {
    const rows = this.db
      .prepare(
        `${this.projectSelectSql()}
         FROM research_projects
         ORDER BY updated_at DESC`
      )
      .all() as ResearchProjectRow[];
    return rows.map((row) => toProject(row));
  }

  getProject(id: string): ResearchProject {
    const row = this.db
      .prepare(
        `${this.projectSelectSql()}
         FROM research_projects WHERE id = ?`
      )
      .get(id) as ResearchProjectRow | undefined;
    if (row === undefined) {
      throw new Error(`research_project_not_found:${id}`);
    }
    return toProject(row);
  }

  createProject(request: ResearchProjectCreateRequest, origin: ResearchProject['origin'] = null): ResearchProject {
    if (request.workspacePath.trim().length === 0) {
      throw new Error('research_project_workspace_required');
    }
    const occupied = this.db
      .prepare('SELECT id FROM research_projects WHERE workspace_path = ? LIMIT 1')
      .get(request.workspacePath) as { id: string } | undefined;
    if (occupied !== undefined) {
      throw new Error(`research_project_workspace_taken:${occupied.id}`);
    }
    const id = `research_${randomUUID()}`;
    const timestamp = this.now();
    const language = request.language ?? 'zh';
    if (!this.projectLanguageReady && (language !== 'zh' || origin !== null)) {
      throw new Error('research_project_language_schema_required');
    }
    const insert = this.db.transaction(() => {
      if (this.projectLanguageReady) {
        this.db
          .prepare(
            `INSERT INTO research_projects
             (id, title, description, workspace_path, status, language, origin_project_id, origin_artifact_id, origin_version, current_stage, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, 'discovery', ?, ?)`
          )
          .run(id, request.title, request.description, request.workspacePath, language, origin?.projectId ?? null, origin?.artifactId ?? null, origin?.version ?? null, timestamp, timestamp);
      } else {
        this.db
          .prepare(
            `INSERT INTO research_projects
             (id, title, description, workspace_path, status, current_stage, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', 'discovery', ?, ?)`
          )
          .run(id, request.title, request.description, request.workspacePath, timestamp, timestamp);
      }
      const insertStage = this.db.prepare(
        `INSERT INTO research_stage_states
         (project_id, stage, status, active_run_id, artifact_ids_json, entered_at, completed_at, gate_required, gate_approved, last_error)
         VALUES (?, ?, ?, NULL, '[]', ?, NULL, ?, 0, NULL)`
      );
      researchStages.forEach((stage, index) => {
        insertStage.run(
          id,
          stage,
          index === 0 ? 'ready' : 'locked',
          index === 0 ? timestamp : null,
          1
        );
      });
      this.runs.initializeProject(id);
      this.indexing.initializeProject(id);
      this.appendEvent(id, 'discovery', 'project_created', '研究项目已创建。', { title: request.title, language, origin }, timestamp);
    });
    insert();
    return this.getProject(id);
  }

  updateProject(request: ResearchProjectUpdateRequest): ResearchProject {
    this.getProject(request.id);
    const current = this.getProject(request.id);
    if (request.workspacePath !== undefined && request.workspacePath !== current.workspacePath) {
      const occupied = this.db
        .prepare('SELECT id FROM research_projects WHERE workspace_path = ? AND id != ? LIMIT 1')
        .get(request.workspacePath, request.id) as { id: string } | undefined;
      if (occupied !== undefined) {
        throw new Error(`research_project_workspace_taken:${occupied.id}`);
      }
    }
    const timestamp = this.now();
    if (request.language !== undefined && !this.projectLanguageReady) throw new Error('research_project_language_schema_required');
    this.db
      .prepare(
        this.projectLanguageReady
          ? `UPDATE research_projects SET title = ?, description = ?, workspace_path = ?, status = ?, language = ?, updated_at = ? WHERE id = ?`
          : `UPDATE research_projects SET title = ?, description = ?, workspace_path = ?, status = ?, updated_at = ? WHERE id = ?`
      )
      .run(
        ...(this.projectLanguageReady
          ? [request.title ?? current.title, request.description ?? current.description,
            request.workspacePath === undefined ? current.workspacePath : request.workspacePath,
            request.status ?? current.status, request.language ?? current.language, timestamp, request.id]
          : [request.title ?? current.title, request.description ?? current.description,
            request.workspacePath === undefined ? current.workspacePath : request.workspacePath,
            request.status ?? current.status, timestamp, request.id])
      );
    return this.getProject(request.id);
  }

  deleteProject(id: string): { id: string; deleted: true } {
    this.db.transaction(() => {
      this.getProject(id);
      // Recovery receipts do not cascade with their project or stage execution.
      this.db.prepare('DELETE FROM research_node_decision_receipts WHERE project_id = ?').run(id);
      this.db.prepare(
        `DELETE FROM research_node_output_receipts
         WHERE execution_id IN (SELECT id FROM research_stage_runs WHERE project_id = ?)`
      ).run(id);
      this.db.prepare('DELETE FROM research_projects WHERE id = ?').run(id);
    })();
    return { id, deleted: true };
  }

  createArtifact(input: ResearchArtifactCreateRequest): ResearchArtifact {
    return this.db.transaction(() => {
      this.requireEditableStage(input.projectId, input.stage);
      if (input.kind !== getResearchStageRoleProfile(input.stage).outputKind) {
        throw new Error('research_artifact_kind_mismatch');
      }
      const timestamp = this.now();
      const id = `artifact_${randomUUID()}`;
      this.db.prepare(
        `INSERT INTO research_artifacts
         (id, project_id, stage, kind, title, path, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?)`
      ).run(id, input.projectId, input.stage, input.kind, input.title, input.path, timestamp, timestamp);
      this.attachArtifactToStage(input.projectId, input.stage, id);
      this.appendEvent(input.projectId, input.stage, 'artifact_created', input.title, { artifactId: id }, timestamp);
      return this.getArtifact(id);
    })();
  }

  getArtifact(id: string): ResearchArtifact {
    const row = this.db.prepare(
      `SELECT id, project_id, stage, kind, title, path, status, created_at, updated_at
       FROM research_artifacts WHERE id = ?`
    ).get(id) as ArtifactRow | undefined;
    if (row === undefined) {
      throw new Error(`research_artifact_not_found:${id}`);
    }
    return toArtifact(row);
  }

  listArtifacts(projectId: string, stage?: ResearchStageState['stage']): ResearchArtifact[] {
    this.getProject(projectId);
    const {where, params} = artifactScope(projectId, stage);
    const rows = this.db.prepare(
      `SELECT id, project_id, stage, kind, title, path, status, created_at, updated_at
       FROM research_artifacts WHERE ${where} ORDER BY updated_at DESC, rowid ASC`
    ).all(...params) as ArtifactRow[];
    return rows.map(toArtifact);
  }

  countArtifacts(projectId: string, stage?: ResearchStageState['stage']): number {
    this.getProject(projectId);
    return this.countScopedArtifacts(projectId, stage);
  }

  listArtifactPage(projectId: string, stage: ResearchStageState['stage'] | undefined, offset: number, limit: number) {
    return this.db.transaction(() => {
      this.getProject(projectId);
      const total = this.countScopedArtifacts(projectId, stage);
      if (offset >= total) return {total, items: []};
      const {where, params} = artifactScope(projectId, stage);
      const rows = this.db.prepare(
        `SELECT id, project_id, stage, kind, title, path, status, created_at, updated_at
         FROM research_artifacts WHERE ${where} ORDER BY updated_at DESC, rowid ASC LIMIT ? OFFSET ?`
      ).all(...params, limit, offset) as ArtifactRow[];
      return {total, items: rows.map(toArtifact)};
    })();
  }

  private countScopedArtifacts(projectId: string, stage?: ResearchStageState['stage']): number {
    const {where, params} = artifactScope(projectId, stage);
    return (this.db.prepare(`SELECT COUNT(*) AS total FROM research_artifacts WHERE ${where}`).get(...params) as {total: number}).total;
  }

  inspectArtifact(request: ResearchArtifactInspectRequest): ResearchArtifactInspectResult {
    return this.db.transaction(() => {
      const project = this.getProject(request.projectId), artifact = this.getArtifact(request.artifactId);
      if (artifact.projectId !== project.id) throw new Error('research_artifact_project_mismatch');
      const content = this.runs.getArtifactContent(project.id, artifact.id);
      const manuscript = artifact.kind === 'manuscript' ? this.manuscripts.getManuscript(artifact.id) : null;
      const claims = this.evidence.listClaims({projectId: project.id, artifactId: artifact.id});
      const relations = this.evidence.relations.forArtifact(artifact.id, project.id);
      const consistency = this.consistency.latest(project.id, artifact.id);
      const consistencyReviews = consistency === null ? [] : [{
        reviewId: consistency.snapshot.id, reviewHash: consistency.snapshotHash,
        version: consistency.snapshot.version, recordedAt: consistency.snapshot.recordedAt
      }];
      const figureConsistency = artifact.kind === 'figure' ? this.figureConsistency.latest(project.id, artifact.id) : null;
      if (figureConsistency !== null) consistencyReviews.push({
        reviewId: figureConsistency.snapshot.id, reviewHash: figureConsistency.snapshotHash,
        version: figureConsistency.snapshot.version, recordedAt: figureConsistency.snapshot.recordedAt
      });
      const citationReviews = this.citationReviews.forArtifact(project.id, artifact.id).map(({snapshot, snapshotHash}) => ({
        reviewId: snapshot.id, reviewHash: snapshotHash, claimId: snapshot.request.claimId,
        evidenceId: snapshot.request.evidenceId, version: snapshot.version,
        directness: snapshot.request.directness, recordedAt: snapshot.recordedAt
      }));
      const response = artifact.kind === 'manuscript' ? this.responseMatrix.latest(project.id, artifact.id) : null;
      const responseMatrix = response === null ? null : {
        reviewId: response.snapshot.id, reviewHash: response.snapshotHash,
        version: response.snapshot.version, recordedAt: response.snapshot.recordedAt
      };
      const journal = artifact.kind === 'manuscript' ? this.journalCompliance.latest(project.id, artifact.id) : null;
      const journalCompliance = journal === null ? null : {
        reviewId: journal.snapshot.id, reviewHash: journal.snapshotHash,
        version: journal.snapshot.version, recordedAt: journal.snapshot.recordedAt
      };
      const ideaCanvas = artifact.kind === 'idea_canvas' ? this.ideas.get(artifact.id) : null;
      const ideaPlan = ideaCanvas === null ? null : this.ideaPlans.history({
        projectId: project.id, artifactId: artifact.id, offset: 0, limit: 1
      }).items[0] ?? null;
      const planBody = ideaPlan?.version.request.body;
      const outcomes = ideaCanvas === null ? [] : this.ideaOutcomes.forArtifact(project.id, artifact.id);
      const ideaOutcomes = outcomes.map(({snapshot, snapshotHash}) => ({
        outcomeId: snapshot.id, outcomeHash: snapshotHash, version: snapshot.version,
        planVersionId: snapshot.request.plan.versionId, resultId: snapshot.request.result.resultId,
        verdict: snapshot.request.verdict, recordedAt: snapshot.recordedAt,
        evidenceIds: snapshot.material.evidence.map(evidence => evidence.id)
      }));
      const ideaEvidenceIds = [...(ideaCanvas?.fields.flatMap(field => field.evidenceIds) ?? []),
        ...ideaOutcomes.flatMap(outcome => outcome.evidenceIds),
        ...(planBody?.novelty.comparisons.map(item => item.evidenceId) ?? []),
        ...(planBody?.observation.kind === 'after_data' ? planBody.observation.evidenceIds : []),
        ...(planBody?.sampleSize.kind === 'calculated' ? planBody.sampleSize.evidenceIds : [])];
      const evidence = [...new Set([...claims.flatMap(claim => claim.evidenceIds), ...relations.map(relation => relation.evidenceId),
        ...ideaEvidenceIds, ...(response?.snapshot.request.rows.flatMap(row => row.evidenceIds) ?? [])])]
        .map(id => this.evidence.inspectEvidence(id, project.id));
      const rows = this.db.prepare(`SELECT id, project_id, artifact_id, subject_type, subject_id,
        source_type, source_id, locator, excerpt, created_at FROM research_provenance
        WHERE project_id = ? AND artifact_id = ? ORDER BY id`).all(project.id, artifact.id) as ProvenanceRow[];
      const run = content === null ? null : this.runs.get(content.runId, project.id);
      const origin = run === null ? null : {id: run.id, taskId: run.taskId, stage: run.stage, status: run.status,
        providerId: run.providerId, modelId: run.modelId, modelVersion: run.modelVersion,
        skillHash: run.skillHash, inputArtifactIds: run.inputArtifactIds, ...(run.handoff && {handoff: run.handoff})};
      const stage = this.readStage(project.id, artifact.stage);
      const availableActions: Array<'return_to_task' | 'review_gate'> = [];
      if (origin !== null && origin.taskId !== null) availableActions.push('return_to_task');
      if (project.status !== 'archived' && project.currentStage === artifact.stage && stage.status === 'waiting_approval' &&
        stage.gateRequired && !stage.gateApproved && stage.artifactIds.includes(artifact.id)) availableActions.push('review_gate');
      let production: ResearchProductionInput['source'] | null = null;
      if (artifact.kind === 'experiment_run') production = {kind: 'experiment', execution: this.experiments.forArtifact(artifact)};
      if (artifact.kind === 'figure') {
        const figure = this.figures.forArtifact(artifact);
        production = {kind: 'figure', figure, execution: this.figureRuns.get(project.id, figure.runId)};
      }
      if (artifact.kind === 'export_package') production = {kind: 'export', execution: this.exports.forArtifact(artifact)};
      const body = researchArtifactInspectionBodySchema.parse({
        artifact, projectStatus: project.status, currentStage: project.currentStage,
        stage, content, origin, claims, evidence, relations,
        ...(manuscript === null ? {} : {manuscript: {sections: manuscript.sections, contentHash: manuscript.contentHash, claimsHash: manuscript.claimsHash}}),
        ...(artifact.kind==='manuscript'?{externalFeedback:this.feedback.mergedComments(project.id,artifact.id).map(comment=>({commentId:comment.commentId,feedbackHash:comment.feedbackHash}))}:{}),
        production, ideaCanvas, ideaPlan, ideaOutcomes, citationReviews, consistencyReviews, responseMatrix, journalCompliance,
        ...(content?.output.scientificReview === undefined ? {} : {scientificReview: this.scientificReviews.inspect(project.id, artifact.id)}),
        provenance: rows.map(toProvenance), availableActions
      });
      const version = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      return researchArtifactInspectResultSchema.parse({
        status: request.expectedVersion === null || request.expectedVersion === version ? 'current' : 'stale',
        snapshot: {...body, version}, readAt: this.now()
      });
    })();
  }

  readGateReviewContext(request: ResearchGateReviewRequest): ResearchGateReviewContext {
    return this.db.transaction(() => {
      const project = this.getProject(request.projectId);
      if (project.status === 'archived') throw new Error('research_project_archived');
      if (project.currentStage !== request.expectedStage) throw new Error('research_workflow_stage_conflict');
      const stage = this.readStage(project.id, project.currentStage);
      this.requireStatus(stage, ['waiting_approval'], 'research_stage_not_waiting_approval');
      if (stage.artifactIds.length === 0) throw new Error('research_stage_artifact_required');
      if (request.artifactId !== null) {
        const selected = this.getArtifact(request.artifactId);
        if (selected.projectId !== project.id) throw new Error('research_artifact_project_mismatch');
        if (selected.stage !== stage.stage || !stage.artifactIds.includes(selected.id)) throw new Error('research_gate_artifact_inactive');
      }
      const artifactLinks = stage.artifactIds.map(artifactId => {
        const {snapshot} = this.inspectArtifact({projectId: project.id, artifactId, expectedVersion: null});
        if (snapshot.artifact.stage !== stage.stage) throw new Error('research_gate_artifact_inactive');
        return {projectId: project.id, artifactId, expectedVersion: snapshot.version,
          title: snapshot.artifact.title, kind: snapshot.artifact.kind};
      });
      const output = stage.stage === 'discovery' && stage.artifactIds.length === 1 ?
        requireSearchPlanContent(this, this.getArtifact(stage.artifactIds[0])) : null;
      if (stage.stage === 'discovery' && output === null) throw new Error('research_search_plan_required');
      return researchGateReviewContextSchema.parse({projectId: project.id, stage: stage.stage, artifactLinks,
        searchPlan: output === null ? null : output.searchPlan,
        searchPlanHash: output === null ? null : searchPlanApprovalHash(project.id, stage.artifactIds[0], output),
        readAt: this.now()});
    })();
  }

  assertArtifactReview(request: {projectId: string; expectedStage: ResearchStage; expectedArtifactVersions: ResearchArtifactVersion[]}): void {
    const versions = researchArtifactVersionsSchema.safeParse(request.expectedArtifactVersions);
    if (!versions.success) throw new Error('research_artifact_review_required');
    const project = this.getProject(request.projectId);
    if (project.status === 'archived') throw new Error('research_project_archived');
    if (project.currentStage !== request.expectedStage) throw new Error('research_workflow_stage_conflict');
    const stage = this.readStage(project.id, project.currentStage);
    this.requireStatus(stage, ['waiting_approval'], 'research_stage_not_waiting_approval');
    if (JSON.stringify([...stage.artifactIds].sort()) !== JSON.stringify(versions.data.map(value => value.artifactId).sort())) {
      throw new Error('research_artifact_review_set_changed');
    }
    for (const value of versions.data) {
      const inspected = this.inspectArtifact({projectId: project.id, artifactId: value.artifactId, expectedVersion: value.version});
      if (inspected.status !== 'current') throw new Error('research_artifact_review_changed');
    }
  }

  updateArtifact(input: ResearchArtifactUpdateRequest): ResearchArtifact {
    const current = this.requireEditableArtifact(input.id);
    if (this.experiments.hasArtifact(input.id)) throw new Error('research_experiment_publication_immutable');
    if (this.figures.hasArtifact(input.id)) throw new Error('research_figure_publication_immutable');
    if (this.exports.hasArtifact(input.id)) throw new Error('research_export_publication_immutable');
    const timestamp = this.now();
    return this.db.transaction(() => {
      this.db.prepare(
        `UPDATE research_artifacts SET title = ?, path = ?, updated_at = ? WHERE id = ?`
      ).run(
        input.title ?? current.title,
        input.path === undefined ? current.path : input.path,
        timestamp,
        input.id
      );
      this.appendEvent(current.projectId, current.stage, 'artifact_updated', input.title ?? current.title, { artifactId: input.id }, timestamp);
      return this.getArtifact(input.id);
    })();
  }

  supersedeArtifact(previousId: string, replacementId: string): void {
    this.db.transaction(() => {
      const previous = this.requireEditableArtifact(previousId);
      const replacement = this.requireEditableArtifact(replacementId);
      const stage = this.readStage(previous.projectId, previous.stage);
      if (previous.id === replacement.id || previous.projectId !== replacement.projectId || previous.stage !== replacement.stage
        || !stage.artifactIds.includes(previousId) || !stage.artifactIds.includes(replacementId)) throw new Error('research_artifact_replacement_invalid');
      this.db.prepare("UPDATE research_artifacts SET status = 'superseded', updated_at = ? WHERE id = ?").run(this.now(), previousId);
      this.db.prepare('UPDATE research_stage_states SET artifact_ids_json = ? WHERE project_id = ? AND stage = ?')
        .run(JSON.stringify(stage.artifactIds.filter((id) => id !== previousId)), previous.projectId, previous.stage);
    })();
  }

  private requireEditableStage(projectId: string, stage: ResearchStageState['stage']): ResearchStageState {
    const project = this.getProject(projectId);
    if (project.status === 'archived') throw new Error('research_project_archived');
    if (project.currentStage !== stage) throw new Error('research_artifact_stage_inactive');
    const state = this.readStage(projectId, stage);
    this.requireStatus(state, ['ready', 'running', 'paused', 'blocked', 'failed'], 'research_stage_not_editable');
    return state;
  }

  requireEditableArtifact(id: string): ResearchArtifact {
    const artifact = this.getArtifact(id);
    if (artifact.status !== 'draft') throw new Error('research_artifact_immutable');
    if (artifact.kind === 'manuscript' && hasResearchHumanContext('research.manuscriptSync.apply', artifact.projectId)) {
      return this.requireRelationReviewableArtifact(id);
    }
    this.requireEditableStage(artifact.projectId, artifact.stage);
    return artifact;
  }

  /** Human relation decisions append review metadata while a draft waits at its original gate. */
  requireRelationReviewableArtifact(id: string): ResearchArtifact {
    const artifact = this.getArtifact(id);
    if (artifact.status !== 'draft') throw new Error('research_artifact_immutable');
    const project = this.getProject(artifact.projectId);
    if (project.status === 'archived') throw new Error('research_project_archived');
    if (project.currentStage !== artifact.stage) throw new Error('research_artifact_stage_inactive');
    const stage = this.readStage(project.id, artifact.stage);
    this.requireStatus(stage, ['ready', 'running', 'paused', 'blocked', 'failed', 'waiting_approval'], 'research_relation_stage_not_reviewable');
    if (!stage.artifactIds.includes(artifact.id)) throw new Error('research_relation_artifact_inactive');
    return artifact;
  }

  private attachArtifactToStage(projectId: string, stage: ResearchStageState['stage'], artifactId: string): void {
    const state = this.readStage(projectId, stage);
    this.db.prepare(
      'UPDATE research_stage_states SET artifact_ids_json = ? WHERE project_id = ? AND stage = ?'
    ).run(JSON.stringify([...state.artifactIds, artifactId]), projectId, stage);
  }

  createTemplate(input: { id: string; projectId: string; rootPath: string; entryPath: string; sourceDigest: string }): ResearchTemplate {
    this.getProject(input.projectId);
    return this.db.transaction(() => {
      const timestamp = this.now();
      this.db.prepare(
        `INSERT INTO research_templates
         (id, project_id, root_path, entry_path, status, pdf_path, errors_json, last_compiled_at, updated_at, source_digest)
         VALUES (?, ?, ?, ?, 'imported', NULL, '[]', NULL, ?, ?)`
      ).run(input.id, input.projectId, input.rootPath, input.entryPath, timestamp, input.sourceDigest);
      const template = this.getTemplate({ projectId: input.projectId, templateId: input.id });
      this.recordTemplateEvent(template, 'template_imported', '已导入 LaTeX 模板。');
      return template;
    })();
  }

  getTemplate(input: ResearchTemplateCompileRequest): ResearchTemplate {
    const row = this.db
      .prepare(
        'SELECT * FROM research_templates WHERE id = ? AND project_id = ?'
      )
      .get(input.templateId, input.projectId) as TemplateRow | undefined;
    if (row === undefined) throw new Error(`research_template_not_found:${input.templateId}`);
    return toTemplate(row);
  }

  listTemplates(projectId: string): ResearchTemplate[] {
    this.getProject(projectId);
    return (this.db.prepare('SELECT * FROM research_templates WHERE project_id = ? ORDER BY updated_at DESC, id')
      .all(projectId) as TemplateRow[]).map(toTemplate);
  }

  saveTemplate(input: ResearchTemplate, expectedRevision: number): ResearchTemplate {
    const next = researchTemplateSchema.parse(input);
    return this.db.transaction(() => {
      const current = this.getTemplate({ projectId: next.projectId, templateId: next.id });
      if (next.rootPath !== current.rootPath) throw new Error('research_template_root_immutable');
      if (next.revision !== current.revision && next.revision !== current.revision + 1) throw new Error('research_template_version_invalid');
      const result = this.db.prepare(`UPDATE research_templates SET entry_path = ?, status = ?, pdf_path = ?, errors_json = ?,
        diagnostics_json = ?, revision = ?, compiled_revision = ?, source_digest = ?, compiled_digest = ?, pdf_hash = ?,
        active_compile_id = ?, last_compiled_at = ?, updated_at = ? WHERE id = ? AND project_id = ? AND revision = ?`)
        .run(next.entryPath, next.status, next.pdfPath, JSON.stringify(next.errors), JSON.stringify(next.diagnostics),
          next.revision, next.compiledRevision, next.sourceDigest, next.compiledDigest, next.pdfHash, next.activeCompileId,
          next.lastCompiledAt, this.now(), next.id, next.projectId, expectedRevision);
      if (result.changes !== 1) throw new Error('research_template_version_conflict');
      const saved = this.getTemplate({ projectId: next.projectId, templateId: next.id });
      if (next.status !== 'imported' && (current.status !== next.status || current.activeCompileId !== next.activeCompileId)) {
        const messages = { compiling: 'LaTeX 编译已开始。', ready: 'PDF 预览已更新。', failed: 'LaTeX 编译失败或已取消。' };
        this.recordTemplateEvent(saved, `template_compile_${next.status}`, messages[next.status]);
      }
      return saved;
    })();
  }

  recoverTemplateCompiles(): void {
    this.db.prepare(`UPDATE research_templates SET status = 'failed', active_compile_id = NULL,
      errors_json = '["research_compile_interrupted"]',
      diagnostics_json = '[{"severity":"error","message":"上次编译已中断，请重新编译。","file":null,"line":null}]',
      updated_at = ? WHERE status = 'compiling'`).run(this.now());
  }

  private recordTemplateEvent(template: ResearchTemplate, type: string, message: string): void {
    const project = this.getProject(template.projectId);
    this.appendEvent(project.id, project.currentStage, type, message, { templateId: template.id, revision: template.revision }, this.now());
  }

  addProvenance(request: ResearchProvenanceCreateRequest): ResearchProvenance {
    this.getProject(request.projectId);
    if (request.artifactId !== null && this.getArtifact(request.artifactId).projectId !== request.projectId) {
      throw new Error('research_provenance_project_mismatch');
    }
    if (request.subjectType === 'artifact') {
      if (this.getArtifact(request.subjectId).projectId !== request.projectId) {
        throw new Error('research_provenance_project_mismatch');
      }
      if (request.artifactId !== request.subjectId) {
        throw new Error('research_provenance_artifact_mismatch');
      }
    } else if (request.subjectType === 'claim' || request.subjectType === 'paragraph' || request.subjectType === 'figure_claim') {
      const claim = this.evidence.getClaim(request.subjectId);
      if (claim.projectId !== request.projectId) throw new Error('research_provenance_project_mismatch');
      const claimSubjectType = request.subjectType === 'figure_claim' ? 'figure' : request.subjectType;
      if (claim.artifactId !== request.artifactId || claim.subjectType !== claimSubjectType) {
        throw new Error('research_provenance_subject_mismatch');
      }
    } else if (request.subjectType === 'figure') {
      const figure = this.db.prepare('SELECT project_id FROM research_figures WHERE id = ?')
        .get(request.subjectId) as { project_id: string } | undefined;
      if (figure === undefined) throw new Error('research_figure_not_found');
      if (figure.project_id !== request.projectId) throw new Error('research_provenance_project_mismatch');
    } else {
      const experiment = this.db.prepare('SELECT project_id FROM research_experiment_runs WHERE id = ?')
        .get(request.subjectId) as { project_id: string } | undefined;
      if (experiment === undefined) throw new Error('research_experiment_not_found');
      if (experiment.project_id !== request.projectId) throw new Error('research_provenance_project_mismatch');
    }
    if (request.artifactId !== null) this.requireEditableArtifact(request.artifactId);
    if (request.sourceType === 'model_run') this.runs.get(request.sourceId, request.projectId);
    if (request.sourceType === 'experiment') {
      const source = this.db.prepare('SELECT project_id,status FROM research_experiment_runs WHERE id = ?').get(request.sourceId) as { project_id: string; status: string } | undefined;
      if (source === undefined || source.project_id !== request.projectId || source.status !== 'completed') throw new Error('research_provenance_source_invalid');
    }
    if (request.sourceType === 'workflow_event') {
      const event = this.db.prepare('SELECT project_id FROM research_workflow_events WHERE id = ?')
        .get(request.sourceId) as { project_id: string } | undefined;
      if (event === undefined || event.project_id !== request.projectId) throw new Error('research_provenance_source_invalid');
    }
    const record: ResearchProvenance = { ...request, id: randomUUID(), createdAt: this.now() };
    this.db
      .prepare(
        `INSERT INTO research_provenance
         (id, project_id, artifact_id, subject_type, subject_id, source_type, source_id, locator, excerpt, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(record.id, record.projectId, record.artifactId, record.subjectType, record.subjectId, record.sourceType, record.sourceId, record.locator, record.excerpt, record.createdAt);
    return record;
  }

  listProvenance(request: ResearchProvenanceListRequest): ResearchProvenance[] {
    const rows = this.db
      .prepare(
        `SELECT id, project_id, artifact_id, subject_type, subject_id, source_type, source_id, locator, excerpt, created_at
         FROM research_provenance WHERE project_id = ? ${request.subjectId === undefined ? '' : 'AND subject_id = ?'}
         ORDER BY created_at DESC`
      )
      .all(...(request.subjectId === undefined ? [request.projectId] : [request.projectId, request.subjectId])) as ProvenanceRow[];
    return rows.map(toProvenance);
  }

  getWorkflow(projectId: string): ResearchWorkflowSnapshot {
    const project = this.getProject(projectId);
    const rows = this.db
      .prepare(
        `SELECT stage, status, active_run_id, artifact_ids_json, entered_at, completed_at,
                gate_required, gate_approved, last_error
         FROM research_stage_states WHERE project_id = ? ORDER BY rowid ASC`
      )
      .all(projectId) as ResearchStageStateRow[];
    const stages = rows.map((row) => toStageState(row));
    const event = this.db
      .prepare(
        `SELECT type, stage, message, created_at
         FROM research_workflow_events WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`
      )
      .get(projectId) as ResearchEventRow | undefined;
    return researchWorkflowSnapshotSchema.parse({
      projectId,
      currentStage: project.currentStage,
      projectStatus: project.status,
      stages,
      lastEvent:
        event === undefined
          ? null
          : { type: event.type, stage: event.stage, message: event.message, createdAt: event.created_at }
    });
  }

  verifyStageForTaskAcceptance(projectId: string, stage: ResearchStage): {
    passed: boolean;
    detail: string;
    refs: { path: string; sha256: string }[];
  } {
    const project = this.getProject(projectId);
    if (project.status === 'archived') throw new Error('research_project_archived');
    const workflow = this.getWorkflow(projectId);
    const state = workflow.stages.find((item) => item.stage === stage);
    if (state === undefined || !['waiting_approval', 'completed'].includes(state.status)) {
      throw new Error('research_stage_not_verified');
    }
    if (state.artifactIds.length === 0) throw new Error('research_stage_artifact_required');
    assertResearchStageArtifacts(this, projectId, state, ['draft', 'approved']);
    const refs = state.artifactIds.map((artifactId) => {
      return {
        path: `research-artifact:${artifactId}`,
        sha256: this.inspectArtifact({projectId, artifactId, expectedVersion: null}).snapshot.version
      };
    });
    return { passed: true, detail: `Existing research stage checks passed for ${refs.length} artifact(s).`, refs };
  }

  transitionWorkflow(request: ResearchWorkflowTransitionRequest): ResearchWorkflowSnapshot {
    const project = this.getProject(request.projectId);
    if (project.status === 'archived') throw new Error('research_project_archived');
    if (project.currentStage !== request.expectedStage) {
      throw new Error(`research_workflow_stage_conflict:${project.currentStage}`);
    }
    const current = this.readStage(request.projectId, project.currentStage);
    const timestamp = this.now();
    const transition = this.db.transaction(() => {
      switch (request.action) {
        case 'start':
          this.requireStatus(current, ['ready'], 'research_stage_not_ready');
          this.updateStage(request.projectId, current.stage, { status: 'running', enteredAt: current.enteredAt ?? timestamp, lastError: null });
          this.updateProjectStatus(request.projectId, 'active', timestamp);
          this.appendEvent(request.projectId, current.stage, 'stage_started', '阶段已开始。', request, timestamp);
          break;
        case 'resume':
          this.requireStatus(current, ['paused'], 'research_stage_not_paused');
          this.updateStage(request.projectId, current.stage, { status: 'running' });
          this.updateProjectStatus(request.projectId, 'active', timestamp);
          this.appendEvent(request.projectId, current.stage, 'stage_resumed', '阶段已恢复。', request, timestamp);
          break;
        case 'pause':
          this.requireStatus(current, ['running'], 'research_stage_not_running');
          this.updateStage(request.projectId, current.stage, { status: 'paused' });
          this.updateProjectStatus(request.projectId, 'paused', timestamp);
          this.appendEvent(request.projectId, current.stage, 'stage_paused', request.note ?? '阶段已暂停。', request, timestamp);
          break;
        case 'complete':
          this.requireStatus(current, ['running'], 'research_stage_not_running');
          if (current.activeRunId !== null) throw new Error('research_stage_run_active');
          this.requireStageArtifacts(request.projectId, current);
          this.db.prepare('UPDATE research_stage_states SET gate_required=1 WHERE project_id=? AND stage=?').run(request.projectId, current.stage);
          this.updateStage(request.projectId, current.stage, { status: 'waiting_approval' });
          this.appendEvent(request.projectId, current.stage, 'approval_requested', '阶段产物等待用户审核。', request, timestamp);
          break;
        case 'approve':
          this.requireStatus(current, ['waiting_approval'], 'research_stage_not_waiting_approval');
          this.assertArtifactReview(request);
          this.requireStageArtifacts(request.projectId, current);
          for (const artifactId of current.artifactIds) {
            this.evidence.assertReviewedSupportForArtifact(this.getArtifact(artifactId));
          }
          recordCapabilityOperationReceipt();
          current.artifactIds.forEach((artifactId) => {
            this.db.prepare("UPDATE research_artifacts SET status = 'approved', updated_at = ? WHERE id = ?").run(timestamp, artifactId);
          });
          this.updateStage(request.projectId, current.stage, { gateApproved: true });
          this.appendEvent(request.projectId, current.stage, 'approval_granted', request.note ?? '阶段产物已通过审核。', {
            artifactIds: current.artifactIds, expectedArtifactVersions: request.expectedArtifactVersions,
            reviewDecision: request.reviewDecision ?? null
          }, timestamp);
          this.completeStage(request.projectId, current.stage, timestamp, request.reviewDecision);
          break;
        case 'reject':
          this.requireStatus(current, ['waiting_approval'], 'research_stage_not_waiting_approval');
          this.assertArtifactReview(request);
          recordCapabilityOperationReceipt();
          this.updateStage(request.projectId, current.stage, { status: 'running', gateApproved: false, lastError: request.note ?? '用户要求修改。' });
          this.appendEvent(request.projectId, current.stage, 'approval_rejected', request.note ?? '用户要求修改。', request, timestamp);
          break;
        case 'move':
          this.moveStage(request.projectId, current, request.targetStage, request.note, timestamp);
          break;
      }
    });
    if (request.action === 'approve' || request.action === 'reject') {
      this.requireStatus(current, ['waiting_approval'], 'research_stage_not_waiting_approval');
      this.assertArtifactReview(request);
      this.runs.commitStageDecision(request.projectId, current.stage, current.artifactIds, request.action === 'approve', transition);
    } else transition();
    return this.getWorkflow(request.projectId);
  }

  listWorkflowEvents(request: ResearchWorkflowEventsRequest): ResearchWorkflowEvent[] {
    this.getProject(request.projectId);
    const rows = this.db.prepare(
      `SELECT id, project_id, stage, type, message, payload_json, created_at
       FROM research_workflow_events WHERE project_id = ? ORDER BY rowid DESC LIMIT ?`
    ).all(request.projectId, request.limit) as Array<{
      id: string; project_id: string; stage: string; type: string; message: string; payload_json: string; created_at: string;
    }>;
    return rows.map((row) => researchWorkflowEventSchema.parse({
      id: row.id, projectId: row.project_id, stage: row.stage, type: row.type,
      message: row.message, payload: decodeWorkflowPayload(row.payload_json), createdAt: row.created_at
    }));
  }

  private requireStageArtifacts(projectId: string, state: ResearchStageState): void {
    assertResearchStageArtifacts(this, projectId, state);
  }

  private moveStage(
    projectId: string,
    current: ResearchStageState,
    target: ResearchStageState['stage'],
    note: string | undefined,
    timestamp: string
  ): void {
    this.requireStatus(current, ['ready', 'paused', 'blocked', 'failed', 'completed'], 'research_stage_cannot_move');
    if (current.activeRunId !== null) throw new Error('research_stage_run_active');
    this.repairs.cancelForMove(projectId);
    const targetIndex = researchStages.indexOf(target);
    const retainedManuscript = ['review', 'revision', 'export'].includes(target)
      ? this.reviews.get(projectId)?.manuscriptArtifactId ?? null : null;
    if (targetIndex <= researchStages.indexOf('review')) {
      this.db.prepare("UPDATE research_review_cycles SET status = 'reviewing', report_artifact_ids_json = '[]', updated_at = ? WHERE project_id = ?")
        .run(timestamp, projectId);
    }
    researchStages.forEach((stage, index) => {
      const state = this.readStage(projectId, stage);
      if (index < targetIndex && state.status === 'completed') return;
      this.db.prepare("UPDATE research_artifacts SET status = 'superseded', updated_at = ? WHERE project_id = ? AND stage = ? AND status != 'superseded' AND (? IS NULL OR id != ?)")
        .run(timestamp, projectId, stage, retainedManuscript, retainedManuscript);
      this.db.prepare("UPDATE research_stage_states SET artifact_ids_json = '[]' WHERE project_id = ? AND stage = ?").run(projectId, stage);
      this.updateStage(projectId, stage, {
        status: index === targetIndex ? 'ready' : 'locked', activeRunId: null,
        enteredAt: index === targetIndex ? timestamp : null, completedAt: null, gateApproved: false, lastError: null
      });
    });
    this.db.prepare("UPDATE research_projects SET current_stage = ?, status = 'active', updated_at = ? WHERE id = ?")
      .run(target, timestamp, projectId);
    const type = targetIndex <= researchStages.indexOf(current.stage) ? 'stage_reopened' : 'stage_entered';
    this.appendEvent(projectId, target, type, note ?? '已切换研究阶段，重新收集本阶段及后续产物。', { fromStage: current.stage, targetStage: target }, timestamp);
  }

  private completeStage(projectId: string, stage: ResearchStageState['stage'], timestamp: string, reviewDecision?: 'accept' | 'revise'): void {
    const index = researchStages.indexOf(stage);
    const artifacts = this.readStage(projectId, stage).artifactIds;
    const repairing = this.repairs.complete(projectId, stage, artifacts);
    const mandated = this.reviews.afterApproval(projectId, stage, artifacts, reviewDecision);
    const nextStage = mandated ?? (repairing ? researchStages.slice(index + 1).find(candidate =>
      this.readStage(projectId, candidate).status !== 'completed') : researchStages[index + 1]);
    this.updateStage(projectId, stage, { status: 'completed', completedAt: timestamp });
    if (nextStage === undefined) {
      this.repairs.finish(projectId);
      this.updateProjectStatus(projectId, 'completed', timestamp);
      this.appendEvent(projectId, stage, 'workflow_completed', '科研流程已完成。', {}, timestamp);
      return;
    }
    if (nextStage === 'review' || nextStage === 'revision') {
      this.db.prepare("UPDATE research_stage_states SET artifact_ids_json = '[]' WHERE project_id = ? AND stage = ?").run(projectId, nextStage);
    }
    this.updateStage(projectId, nextStage, { status: 'ready', enteredAt: timestamp, completedAt: null, gateApproved: false, lastError: null });
    this.db.prepare('UPDATE research_projects SET current_stage = ?, updated_at = ? WHERE id = ?').run(nextStage, timestamp, projectId);
    this.appendEvent(projectId, stage, 'stage_completed', `阶段已完成，下一阶段为 ${nextStage}。`, { nextStage }, timestamp);
  }

  private readStage(projectId: string, stage: ResearchStageState['stage']): ResearchStageState {
    const row = this.db
      .prepare(
        `SELECT stage, status, active_run_id, artifact_ids_json, entered_at, completed_at,
                gate_required, gate_approved, last_error
         FROM research_stage_states WHERE project_id = ? AND stage = ?`
      )
      .get(projectId, stage) as ResearchStageStateRow | undefined;
    if (row === undefined) {
      throw new Error(`research_stage_not_found:${stage}`);
    }
    return toStageState(row);
  }

  private updateStage(
    projectId: string,
    stage: ResearchStageState['stage'],
    update: Partial<Pick<ResearchStageState, 'status' | 'activeRunId' | 'enteredAt' | 'completedAt' | 'gateApproved' | 'lastError'>>
  ): void {
    const current = this.readStage(projectId, stage);
    this.db
      .prepare(
        `UPDATE research_stage_states SET status = ?, active_run_id = ?, entered_at = ?, completed_at = ?,
         gate_approved = ?, last_error = ? WHERE project_id = ? AND stage = ?`
      )
      .run(
        update.status ?? current.status,
        update.activeRunId === undefined ? current.activeRunId : update.activeRunId,
        update.enteredAt === undefined ? current.enteredAt : update.enteredAt,
        update.completedAt === undefined ? current.completedAt : update.completedAt,
        update.gateApproved === undefined ? (current.gateApproved ? 1 : 0) : update.gateApproved ? 1 : 0,
        update.lastError === undefined ? current.lastError : update.lastError,
        projectId,
        stage
      );
  }

  private updateProjectStatus(projectId: string, status: ResearchProject['status'], timestamp: string): void {
    this.db.prepare('UPDATE research_projects SET status = ?, updated_at = ? WHERE id = ?').run(status, timestamp, projectId);
  }

  private appendEvent(projectId: string, stage: string, type: string, message: string, payload: unknown, createdAt: string): void {
    this.db
      .prepare(
        `INSERT INTO research_workflow_events
         (id, project_id, stage, type, message, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(randomUUID(), projectId, stage, type, message, JSON.stringify(payload), createdAt);
  }

  private projectSelectSql(): string {
    return this.projectLanguageReady
      ? `SELECT id, title, description, workspace_path, status, language, origin_project_id, origin_artifact_id, origin_version, current_stage, created_at, updated_at`
      : `SELECT id, title, description, workspace_path, status, 'zh' AS language, NULL AS origin_project_id, NULL AS origin_artifact_id, NULL AS origin_version, current_stage, created_at, updated_at`;
  }

  private requireStatus(current: ResearchStageState, allowed: ResearchStageState['status'][], code: string): void {
    if (!allowed.includes(current.status)) {
      throw new Error(`${code}:${current.stage}:${current.status}`);
    }
  }
}

type ResearchProjectRow = {
  id: string;
  title: string;
  description: string;
  workspace_path: string | null;
  status: ResearchProject['status'];
  language: ResearchProject['language'];
  origin_project_id: string | null;
  origin_artifact_id: string | null;
  origin_version: number | null;
  current_stage: ResearchProject['currentStage'];
  created_at: string;
  updated_at: string;
};

type ResearchStageStateRow = {
  stage: ResearchStageState['stage'];
  status: ResearchStageState['status'];
  active_run_id: string | null;
  artifact_ids_json: string;
  entered_at: string | null;
  completed_at: string | null;
  gate_required: number;
  gate_approved: number;
  last_error: string | null;
};

type ResearchEventRow = {
  type: string;
  stage: ResearchStageState['stage'];
  message: string;
  created_at: string;
};

type ProvenanceRow = {
  id: string;
  project_id: string;
  artifact_id: string | null;
  subject_type: ResearchProvenance['subjectType'];
  subject_id: string;
  source_type: ResearchProvenance['sourceType'];
  source_id: string;
  locator: string | null;
  excerpt: string | null;
  created_at: string;
};

type TemplateRow = {
  id: string;
  project_id: string;
  root_path: string;
  entry_path: string;
  status: ResearchTemplate['status'];
  pdf_path: string | null;
  errors_json: string;
  diagnostics_json: string;
  revision: number;
  compiled_revision: number | null;
  source_digest: string | null;
  compiled_digest: string | null;
  pdf_hash: string | null;
  active_compile_id: string | null;
  last_compiled_at: string | null;
  updated_at: string;
};

type ArtifactRow = {
  id: string;
  project_id: string;
  stage: ResearchArtifact['stage'];
  kind: ResearchArtifact['kind'];
  title: string;
  path: string | null;
  status: ResearchArtifact['status'];
  created_at: string;
  updated_at: string;
};

function toProject(row: ResearchProjectRow): ResearchProject {
  const originFields = [row.origin_project_id, row.origin_artifact_id, row.origin_version];
  const present = originFields.filter((value) => value !== null).length;
  if (present !== 0 && present !== 3) throw new Error('research_project_origin_invalid');
  const origin = present === 0
    ? null
    : { projectId: row.origin_project_id, artifactId: row.origin_artifact_id, version: row.origin_version };
  return researchProjectSchema.parse({
    id: row.id,
    title: row.title,
    description: row.description,
    workspacePath: row.workspace_path,
    status: row.status,
    language: row.language,
    origin,
    currentStage: row.current_stage,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  });
}

function toStageState(row: ResearchStageStateRow): ResearchStageState {
  let artifactIds: unknown;
  try {
    artifactIds = JSON.parse(row.artifact_ids_json);
  } catch {
    throw new Error('research_stage_artifacts_invalid');
  }
  return researchStageStateSchema.parse({
    stage: row.stage,
    status: row.status,
    activeRunId: row.active_run_id,
    artifactIds,
    enteredAt: row.entered_at,
    completedAt: row.completed_at,
    gateRequired: row.gate_required === 1,
    gateApproved: row.gate_approved === 1,
    lastError: row.last_error
  });
}

/**
 * 工作流事件的 `payload_json` 是内部写入的列。
 *
 * `errors_json` 已经在下面单独 try/catch 了；`payload_json` 曾经没有——同一个函数里两列
 * 一条包了、一条没包，坏行就会以 `SyntaxError` 的身份冒到事件列表里。统一成领域码。
 */
function decodeWorkflowPayload(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('research_workflow_event_payload_invalid');
  }
  // schema 要的就是 `Record<string, unknown>`；非对象只可能是坏行，就在边界上判掉。
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('research_workflow_event_payload_invalid');
  }
  return parsed as Record<string, unknown>;
}

/** 同上：`diagnostics_json` 是编译产物诊断，坏行给领域码而不是 `SyntaxError`。 */
function decodeTemplateDiagnostics(value: string): ResearchTemplate['diagnostics'] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('research_template_diagnostics_invalid');
  }
  const result = researchLatexDiagnosticSchema.array().safeParse(parsed);
  if (!result.success) throw new Error('research_template_diagnostics_invalid');
  return result.data;
}

function toTemplate(row: TemplateRow): ResearchTemplate {
  let errors: unknown;
  try {
    errors = JSON.parse(row.errors_json);
  } catch {
    throw new Error('research_template_errors_invalid');
  }
  return researchTemplateSchema.parse({
    id: row.id,
    projectId: row.project_id,
    rootPath: row.root_path,
    entryPath: row.entry_path,
    status: row.status,
    pdfPath: row.pdf_path,
    errors,
    diagnostics: decodeTemplateDiagnostics(row.diagnostics_json),
    revision: row.revision,
    compiledRevision: row.compiled_revision,
    sourceDigest: row.source_digest,
    compiledDigest: row.compiled_digest,
    pdfHash: row.pdf_hash,
    activeCompileId: row.active_compile_id,
    lastCompiledAt: row.last_compiled_at,
    updatedAt: row.updated_at
  });
}

function toArtifact(row: ArtifactRow): ResearchArtifact {
  return {
    id: row.id,
    projectId: row.project_id,
    stage: row.stage,
    kind: row.kind,
    title: row.title,
    path: row.path,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}


function toProvenance(row: ProvenanceRow): ResearchProvenance {
  return {id: row.id, projectId: row.project_id, artifactId: row.artifact_id,
    subjectType: row.subject_type, subjectId: row.subject_id, sourceType: row.source_type,
    sourceId: row.source_id, locator: row.locator, excerpt: row.excerpt, createdAt: row.created_at};
}

function artifactScope(projectId: string, stage?: ResearchStageState['stage']): {where: string; params: string[]} {
  return stage === undefined ? {where: 'project_id = ?', params: [projectId]}
    : {where: 'project_id = ? AND stage = ?', params: [projectId, stage]};
}
