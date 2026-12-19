import {AsyncLocalStorage} from 'node:async_hooks';
import type {ResearchRelationReviewer} from '../../shared/schemas/research-evidence-relations';
import {RocDomainError} from './errors';

export type ResearchHumanCapability = 'research.diagrams.renderFromHost' | 'research.library.delete' | 'research.wiki.save' | 'research.wiki.rollback' | 'research.wiki.synthesis.submit' | 'research.task.diagnostics.export' | 'research.task.facts.save' | 'research.zenodo.saveCredential' | 'research.zenodo.clearCredential' | 'research.zenodo.start' | 'research.zenodo.resume' | 'research.zenodo.approvePublication' | 'research.zenodo.publish' | 'research.zenodo.cancel' | 'research.zenodo.prepare' | 'research.monitors.save' | 'research.monitors.control' | 'research.monitors.check' | 'research.monitors.cancel' | 'research.monitors.acknowledge' | 'research.huggingfaceDownloads.start' | 'research.resourceAssociations.save' | 'research.journalCompliance.save' | 'research.responseMatrix.save' | 'research.figureConsistency.save' | 'research.consistency.save' | 'research.citationReviews.save' | 'research.ideaOutcomes.save' | 'research.ideaPlans.save' | 'research.ideaPlans.freeze' | 'research.experimentResults.review' | 'research.experimentResults.captureEvidence' | 'research.notebooks.import' | 'research.pythonEnvironments.prepare' | 'research.pythonEnvironments.cancel' | 'research.relations.propose' | 'research.relations.review' |
  'research.sourceMigrations.capture' | 'research.sourceMigrations.reject' | 'research.sourceReplacements.replace' |
  'research.annotations.create' | 'research.annotations.capture' |
  'research.documentImportBatch.start' | 'research.documentImportBatch.list' | 'research.documentImportBatch.read' | 'research.documentImportBatch.retry' |
  'research.reviewProtocol.save' | 'research.reviewProtocol.freeze' |
  'research.reviewSearch.start' | 'research.reviewSearch.cancel' | 'research.reviewCorpus.create' |
  'research.reviewDeduplication.save' | 'research.reviewDeduplication.freeze' |
  'research.reviewScreening.submitSuggestion' | 'research.reviewFullTextScreening.submitSuggestion' |
  'research.reviewScreening.createPlan' | 'research.reviewScreening.save' | 'research.reviewScreening.adjudicate' | 'research.reviewScreening.freeze' |
  'research.reviewFullText.save' | 'research.reviewFullTextScreening.save' | 'research.reviewFullTextScreening.adjudicate' | 'research.reviewFullTextScreening.freeze' |
  'research.reviewExtraction.save' | 'research.reviewQuality.createPlan' | 'research.reviewQuality.saveAssessment' | 'research.reviewStudies.save' |
  'research.proposals.submit' | 'research.workflow.startRun' | 'research.workflow.cancelRun' | 'research.workflow.retryRun' | 'research.workflow.transition' |
  'research.proposals.reject' | 'research.manuscriptSync.attach' | 'research.manuscriptSync.apply' | 'research.impact.repair' |
  'research.argumentOutlines.save' | 'research.argumentOutlines.materialize' | 'research.submissionProfiles.save' |
  'research.submissions.prepare' | 'research.submissions.deliver' | 'research.feedback.import' | 'research.feedback.merge' |
  'research.externalExperiments.create' | 'research.externalExperiments.bind' | 'research.externalExperiments.importResult' | 'research.externalExperiments.captureMetric';
type HumanContext = Readonly<{
  capability: ResearchHumanCapability;
  projectId: string | null;
  actor: ResearchRelationReviewer;
}>;
const humanContext = new AsyncLocalStorage<HumanContext>();

/** Main IPC binds the validated sender. Wire arguments cannot supply human authority. */
export function withResearchHumanContext<T>(
  input: {capability: ResearchHumanCapability; projectId: string | null; windowId: number},
  action: () => T
): T {
  if (!Number.isInteger(input.windowId) || input.windowId <= 0) {
    throw new RocDomainError({code: 'research_sender_required',
      message: '研究审核缺少有效的窗口调用身份。', category: 'permission', retryable: false});
  }
  return humanContext.run(Object.freeze({
    capability: input.capability, projectId: input.projectId,
    actor: Object.freeze({kind: 'user', id: `window:${input.windowId}`})
  }), action);
}

export function requireResearchHuman(capability: ResearchHumanCapability, projectId: string | null): ResearchRelationReviewer {
  const context = humanContext.getStore();
  if (context === undefined || context.capability !== capability) throw new Error('research_human_required');
  if (context.projectId !== projectId) throw new Error('research_human_project_mismatch');
  return context.actor;
}

export function hasResearchHumanContext(capability: ResearchHumanCapability, projectId: string): boolean {
  const context = humanContext.getStore();
  return context?.capability === capability && context.projectId === projectId;
}
