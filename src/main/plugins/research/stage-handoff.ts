import {researchStageSchema} from '../../../shared/schemas/research';
import type {ResearchStage, ResearchStageOutput, ResearchStageRun} from '../../../shared/types';
import type {ResearchExecutionContext} from './run-repository';

type Receipt = NonNullable<ResearchStageRun['handoff']>;
type Read = Receipt['reads'][number];
type Handle = Receipt['writingContexts'][number];

export const writingSectionKey = (title: string): string => title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();

/** Direct material only. The review cycle selects the current manuscript and reports before dispatch. */
export function handoffStages(stage: ResearchStage, revised: boolean): ResearchStage[] {
  const manuscript = revised ? 'revision' : 'writing';
  switch (stage) {
    case 'discovery': return [];
    case 'writing': return ['reading', 'planning', 'experiment', 'figure'];
    case 'review': return [manuscript];
    case 'revision': return [manuscript, 'review'];
    case 'export': return [manuscript, 'review', 'figure'];
    default: return [researchStageSchema.options[researchStageSchema.options.indexOf(stage) - 1]!];
  }
}

/** One attempt, one set of successful tool pages. Never carry read progress across model restarts. */
export class StageHandoff {
  private readonly required: Read[];
  private readonly pages = new Map<string, {total: number; ranges: Array<{start: number; end: number}>}>();
  private readonly contexts = new Map<string, Handle>();

  constructor(run: ResearchStageRun, context: ResearchExecutionContext) {
    if (run.stage === 'review') {
      // Independent reviewers receive the frozen claims directly, never other reviewers' output.
      this.required = context.reviewReports.map(({artifactId}) => ({artifactId, tool: 'read_review_report'}));
      return;
    }
    const stages = handoffStages(run.stage, context.inputs.some(({artifact}) =>
      artifact.stage === 'revision' && artifact.kind === 'manuscript'));
    this.required = context.inputs.filter(({artifact}) => stages.includes(artifact.stage)).map(({artifact}) =>
      artifact.kind === 'experiment_run' || artifact.kind === 'figure'
        ? {artifactId: artifact.id, tool: 'inspect_production_input', section: 'summary'}
        : {artifactId: artifact.id, tool: 'read_artifact'});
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

  pending() {
    return this.required.flatMap(read => {
      const offset = this.nextOffset(read.artifactId);
      return offset === null ? [] : [{...read, offset, limit: 8000}];
    });
  }

  readCorrection(): string | null {
    const pending = this.pending();
    return pending.length ? `research_stage_inputs_unread: 请按以下工具和参数补读，沿 nextOffset 继续至 null，再依据材料提交。不要重复已完成的操作。${JSON.stringify(pending)}` : null;
  }

  remember({contextId, basisDigest, sectionTitle, anchorArtifactId}: Omit<Handle, 'freshness'>): void {
    this.contexts.set(writingSectionKey(sectionTitle), {contextId, basisDigest, sectionTitle, anchorArtifactId,
      freshness: 'stored_not_rechecked'});
  }

  receipt(output: ResearchStageOutput): Receipt {
    if (this.pending().length) throw new Error('research_stage_inputs_unread');
    const titles = output.sections.map(section => writingSectionKey(section.title));
    return {reads: this.required, writingContexts: titles.flatMap(key => {
      const handle = this.contexts.get(key);
      return handle && titles.indexOf(key) === titles.lastIndexOf(key) ? [handle] : [];
    })};
  }
}
