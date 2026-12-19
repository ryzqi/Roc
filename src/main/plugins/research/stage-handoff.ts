import {researchStageSchema} from '../../../shared/schemas/research';
import {researchFigureDataPath} from '../../../shared/schemas/research-figure-data';
import {researchProductionInputFileSchema, researchProductionPreviewMaxBytes} from '../../../shared/schemas/research-production-inputs';
import type {z} from 'zod';
import type {ResearchStage, ResearchStageOutput, ResearchStageRun} from '../../../shared/types';
import type {ResearchExecutionContext} from './run-repository';

type Receipt = NonNullable<ResearchStageRun['handoff']>;
type Read = Receipt['reads'][number];
type Handle = Receipt['writingContexts'][number];
type PreparedWritingRead = {evidenceIds: readonly string[]; revalidate: () => Promise<void>; assertCurrent: () => void};
type ProductionMaterial = NonNullable<Receipt['productionMaterials']>[number];
type ProductionFile = z.infer<typeof researchProductionInputFileSchema>;
type OutputFile = ProductionFile & {area: 'output'};
type RequiredRead = (Read & {offset: number; limit: number}) | {
  artifactId: string; tool: 'read_production_input_file'; area: 'output'; path: string; offset: number; limit: number;
};
type ProductionPlan = {
  files: string;
  candidates: OutputFile[];
  unavailable: Set<string>;
  offsets: Map<string, number>;
  result: ProductionMaterial | null;
};
const pageLimit = 8000;
const resultSampleMin = 2000;
const maxResultCandidates = 3;

function resultCandidatePriority(path: string): number {
  return /(?:^|\/)(?:metrics|results?|measurements)\.[^/]+$/iu.test(path) ? 0 : 1;
}

function resultCandidates(files: ProductionFile[], kind: 'experiment_run' | 'figure'): OutputFile[] {
  const output = files.filter((file): file is OutputFile => file.area === 'output' && file.size > 0 &&
    file.size <= researchProductionPreviewMaxBytes);
  if (kind === 'figure') return output.filter(file => file.path === researchFigureDataPath);
  return output.filter(file => /\.(?:csv|tsv|json|jsonl|ndjson|txt|md|ya?ml)$/iu.test(file.path))
    .sort((a, b) => resultCandidatePriority(a.path) - resultCandidatePriority(b.path) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, maxResultCandidates);
}

export const writingSectionKey = (title: string): string => title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

/** Direct material only. The review cycle selects the current manuscript and reports before dispatch. */
export function handoffStages(stage: ResearchStage, revised: boolean): ResearchStage[] {
  const manuscript = revised ? 'revision' : 'writing';
  switch (stage) {
    case 'discovery': return [];
    case 'writing': return ['reading', 'planning', 'experiment', 'figure'];
    case 'review': return [manuscript, 'experiment', 'figure'];
    case 'revision': return [manuscript, 'review', 'experiment', 'figure'];
    case 'export': return [manuscript, 'review', 'figure'];
    default: return [researchStageSchema.options[researchStageSchema.options.indexOf(stage) - 1]!];
  }
}

/** One attempt, one set of successful tool pages. Never carry read progress across model restarts. */
export class StageHandoff {
  private readonly required: Read[];
  private readonly pages = new Map<string, {total: number; ranges: Array<{start: number; end: number}>}>();
  private readonly contexts = new Map<string, Handle>();
  private readonly preparedWritingReads = new Map<string, PreparedWritingRead>();
  private readonly requiredProduction = new Map<string, 'experiment_run' | 'figure'>();
  private readonly production = new Map<string, ProductionPlan>();

  constructor(run: ResearchStageRun, context: ResearchExecutionContext) {
    if (run.stage === 'review' && (run.parentRunId == null || context.handoffInputIds === undefined)) {
      // The synthesis role reads only reports. Old independent-review snapshots
      // predate required input IDs and already include directly frozen claims.
      this.required = context.reviewReports.map(({artifactId}) => ({artifactId, tool: 'read_review_report'}));
      return;
    }
    const stages = handoffStages(run.stage, context.inputs.some(({artifact}) =>
      artifact.stage === 'revision' && artifact.kind === 'manuscript'));
    const requiredIds = context.handoffInputIds === undefined ? null : new Set(context.handoffInputIds);
    this.required = context.inputs.filter(({artifact}) => requiredIds === null
      ? stages.includes(artifact.stage) : requiredIds.has(artifact.id)).map(({artifact}) => {
      if (artifact.kind === 'experiment_run' || artifact.kind === 'figure') {
        this.requiredProduction.set(artifact.id, artifact.kind);
        return {artifactId: artifact.id, tool: 'inspect_production_input', section: 'summary'};
      }
      return {artifactId: artifact.id, tool: 'read_artifact'};
    });
    if (requiredIds !== null && requiredIds.size !== this.required.length) throw new Error('research_stage_inputs_stale');
  }

  /** Uses the host-verified manifest, not file names or availability declared in model output. */
  bindProductionFiles(artifactId: string, files: ProductionFile[]) {
    const kind = this.requiredProduction.get(artifactId);
    if (kind === undefined) return null;
    const identity = JSON.stringify(files);
    let plan = this.production.get(artifactId);
    if (plan === undefined) {
      const candidates = resultCandidates(files, kind);
      plan = {files: identity, candidates, unavailable: new Set(), offsets: new Map(),
        result: candidates.length ? null : {
          artifactId, status: 'result_text_unavailable', reason: files.some(file => file.area === 'output')
            ? 'no_previewable_result_file' : 'no_output_files'
        }};
      this.production.set(artifactId, plan);
    }
    if (plan.files !== identity) throw new Error('research_stage_inputs_stale');
    // Stable metadata across all summary pages; a failed candidate is advanced
    // through pending() rather than rewriting already-returned summary text.
    return plan.candidates.length ? {status: 'bounded_result_text_required', candidates: plan.candidates}
      : plan.result;
  }

  observeProductionFile(artifactId: string, received: ProductionFile, offset: number,
    text: {body: string; page: string} | null): void {
    const plan = this.production.get(artifactId);
    if (plan === undefined || plan.result !== null) return;
    const expected = plan.candidates.find(file => file.area === received.area && file.path === received.path);
    if (expected === undefined) return;
    if (expected.sha256 !== received.sha256 || expected.size !== received.size) throw new Error('research_stage_inputs_stale');
    const firstText = text?.body.search(/\S/u) ?? -1;
    if (text === null || firstText < 0) {
      plan.unavailable.add(expected.path);
      if (plan.unavailable.size === plan.candidates.length) {
        plan.result = {artifactId, status: 'result_text_unavailable', reason: 'candidate_previews_unavailable'};
      }
      return;
    }
    const sampleOffset = firstText >= pageLimit - resultSampleMin ? firstText : 0;
    plan.offsets.set(expected.path, sampleOffset);
    if (offset !== sampleOffset ||
      text.page.length < Math.min(resultSampleMin, text.body.length - sampleOffset) ||
      !/\S/u.test(text.page)) return;
    plan.result = {artifactId, status: 'result_text_observed', file: expected, offset,
      chars: text.page.length, totalChars: text.body.length};
  }

  observe(tool: Read['tool'], offset: number, page: {artifactId: string; content: string; totalChars: number}): void {
    if (!this.required.some(read => read.artifactId === page.artifactId && read.tool === tool)) return;
    const entry = this.pages.get(page.artifactId) ?? {total: page.totalChars, ranges: []};
    if (entry.total !== page.totalChars) throw new Error('research_stage_inputs_stale');
    entry.ranges.push({start: offset, end: offset + page.content.length});
    this.pages.set(page.artifactId, entry);
  }

  nextOffset(artifactId: string): number | null {
    const page = this.pages.get(artifactId);
    if (!page) return 0;
    let through = 0;
    for (const range of page.ranges.sort((a, b) => a.start - b.start)) {
      if (range.start > through) break;
      through = Math.max(through, range.end);
    }
    return through >= page.total ? null : through;
  }

  pending(): RequiredRead[] {
    return this.required.flatMap((read): RequiredRead[] => {
      const offset = this.nextOffset(read.artifactId);
      const plan = this.production.get(read.artifactId);
      if (offset !== null || (read.tool === 'inspect_production_input' && plan === undefined)) {
        return [{...read, offset: offset ?? 0, limit: pageLimit}];
      }
      const file = plan?.result === null ? plan.candidates.find(item => !plan.unavailable.has(item.path)) : undefined;
      return file === undefined ? [] : [{
        artifactId: read.artifactId, tool: 'read_production_input_file', area: file.area, path: file.path,
        offset: plan?.offsets.get(file.path) ?? 0, limit: pageLimit
      }];
    });
  }

  readCorrection(): string | null {
    const pending = this.pending();
    return pending.length ? `research_stage_inputs_unread: 请按以下工具和参数补读。工件和摘要沿 nextOffset 读完；生产结果文本只需读取指定的有界片段。再依据材料提交，不要重复已完成的操作。${JSON.stringify(pending)}` : null;
  }

  remember({contextId, basisDigest, sectionTitle, anchorArtifactId}: Omit<Handle, 'freshness'>,
    prepared?: PreparedWritingRead): void {
    if (prepared) {
      // Map order identifies the last receipt actually returned to the author.
      this.preparedWritingReads.delete(contextId);
      this.preparedWritingReads.set(contextId, prepared);
    }
    this.contexts.set(writingSectionKey(sectionTitle), {contextId, basisDigest, sectionTitle, anchorArtifactId,
      freshness: 'stored_not_rechecked'});
  }

  /** Check receipts attached by section, or whose evidence a saved paragraph actually cites.
   * Unused alternative searches do not hold up the draft. No new retrieval or evidence is created. */
  async revalidateWriting(output: ResearchStageOutput, signal: AbortSignal): Promise<() => void> {
    const contextIds = new Set(output.sections.map(section => this.contexts.get(writingSectionKey(section.title))?.contextId));
    const citations = new Set(output.sections.flatMap(section =>
      section.claimIndexes.flatMap(index => output.claims[index]?.evidenceIds ?? [])));
    const latestForCitation = new Map<string, string>();
    for (const [id, candidate] of this.preparedWritingReads) {
      for (const evidenceId of candidate.evidenceIds) {
        if (citations.has(evidenceId)) latestForCitation.set(evidenceId, id);
      }
    }
    for (const id of latestForCitation.values()) contextIds.add(id);
    const selected = [...this.preparedWritingReads].filter(([id]) => contextIds.has(id)).map(([, entry]) => entry);
    for (let i = 0; i < selected.length; i += 3) {
      signal.throwIfAborted();
      // Join every started verifier before closing the stage and its I/O leases.
      const settled = await Promise.allSettled(selected.slice(i, i + 3).map(entry => entry.revalidate()));
      const failure = settled.find(item => item.status === 'rejected');
      if (failure?.status === 'rejected') {
        signal.throwIfAborted();
        throw new Error('research_writing_submit_basis_stale', {cause: failure.reason});
      }
    }
    return () => {
      signal.throwIfAborted();
      try { for (const entry of selected) entry.assertCurrent(); }
      catch (cause) { throw new Error('research_writing_submit_basis_stale', {cause}); }
    };
  }

  receipt(output: ResearchStageOutput): Receipt {
    if (this.pending().length) throw new Error('research_stage_inputs_unread');
    const titles = output.sections.map(section => writingSectionKey(section.title));
    const productionMaterials = [...this.requiredProduction.keys()].map(artifactId => {
      const result = this.production.get(artifactId)?.result;
      if (result == null) throw new Error('research_stage_inputs_unread');
      return result;
    });
    return {reads: this.required, writingContexts: titles.flatMap(key => {
      const handle = this.contexts.get(key);
      return handle && titles.indexOf(key) === titles.lastIndexOf(key) ? [handle] : [];
    }), ...(productionMaterials.length > 0 ? {productionMaterials} : {})};
  }
}
