import type {Database} from 'better-sqlite3';
import {figureUnderstandingRequestSchema, figureUnderstandingResultSchema, figureUnderstandingVersion,
  type FigureUnderstandingRequest, type FigureUnderstandingResult} from '../../../shared/schemas/research-figure-understanding';
import type {ResearchRepository} from './repository';
import {scientificInferenceImage} from './scientific-context-image';
import {containsPaperSpan, irContentPlan} from './paper-content-policy';
import {ScientificSearchSnapshots, type ScientificSearchPaper} from './scientific-search-snapshot';
import {figureUnderstandingPromptVersion, type FigureUnderstandingSessionFactory} from './figure-understanding-model';

const storedResultSchema = figureUnderstandingResultSchema.extend({
  projectId: figureUnderstandingRequestSchema.shape.projectId.nullable()
});
type StoredResult = ReturnType<typeof storedResultSchema.parse>;
type Job = {projectId: string; controller: AbortController; done: Promise<FigureUnderstandingResult>};
/** Interpretations are source-bound candidates and never create approved Evidence. */
export class FigureUnderstandingService {
  private readonly snapshots: ScientificSearchSnapshots;
  private readonly jobs = new Set<Job>();
  private readonly releasing = new Set<string>();
  private closed = false;
  constructor(private readonly repository: ResearchRepository, roots: {library: string | null; index: string | null},
    private readonly createSession: FigureUnderstandingSessionFactory, private readonly modelStamp: () => string,
    private readonly db?: Database) {
    this.snapshots = new ScientificSearchSnapshots(repository, roots);
  }

  async analyze(input: FigureUnderstandingRequest, external = new AbortController().signal): Promise<FigureUnderstandingResult> {
    const request = figureUnderstandingRequestSchema.parse(input), {projectId, documentId, objectId} = request;
    this.requireProject(projectId); external.throwIfAborted();
    if (this.jobs.size >= 2 || [...this.jobs].some(j => j.projectId === projectId)) throw new Error('research_figure_busy');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('research_figure_deadline_exceeded')), 120_000);
    timer.unref();
    const signal = AbortSignal.any([controller.signal, external]);
    const done = Promise.resolve().then(async () => {
      const generations = this.snapshots.catalog(projectId, [documentId]).filter(g => g.snapshot.paperIR.identity.documentId === documentId);
      const [paper] = await this.snapshots.capture(projectId, generations, signal);
      const figure = paper?.ir.figures.find(f => f.id === objectId);
      if (!paper || !figure) throw new Error('research_figure_object_invalid');
      return figureUnderstandingResultSchema.parse(await this.inspect(projectId, paper, objectId, signal));
    });
    const job = {projectId, controller, done}; this.jobs.add(job);
    try {return await done;} finally {clearTimeout(timer); this.jobs.delete(job);}
  }
  async prepareAutomatic(projectId: string | null, paper: ScientificSearchPaper, objectId: string,
    signal: AbortSignal): Promise<void> {
    if (projectId !== null) this.requireProject(projectId);
    await this.inspect(projectId, paper, objectId, AbortSignal.any([signal, AbortSignal.timeout(120_000)]), true);
  }

  private async inspect(projectId: string | null, paper: ScientificSearchPaper, objectId: string,
    signal: AbortSignal, persist = false): Promise<StoredResult> {
    const figure = paper.ir.figures.find(f => f.id === objectId);
    if (!figure) throw new Error('research_figure_object_invalid');
    const plan = irContentPlan(paper.ir);
    if (!plan.get(figure.blockId)?.include) throw new Error('research_figure_object_invalid');
    const {asset, reason} = await this.snapshots.readVisualAsset(paper, objectId, 8192, signal);
    if (!asset) throw new Error(`research_figure_asset_unavailable:${reason}`);
    const files = await this.snapshots.guardFiles(projectId, [paper.generation], signal), stamp = this.modelStamp();
    const fence = () => {
      signal.throwIfAborted();
      if (projectId !== null) this.requireProject(projectId);
      if (this.modelStamp() !== stamp) throw new Error('research_figure_model_changed');
      files(); asset.assertCurrent(); this.snapshots.assertReceiptCurrent(projectId, paper.receipt);
    };
    fence();
    const cached = this.db?.prepare(`SELECT result_json FROM research_paper_figure_interpretations
      WHERE generation_id=? AND object_id=? AND model_stamp=?`).pluck().get(paper.generation.id, objectId, stamp);
    if (typeof cached === 'string') {
      const saved = storedResultSchema.parse(JSON.parse(cached));
      if (saved.promptVersion === figureUnderstandingPromptVersion && saved.source.objectId === objectId &&
          saved.source.source.ownerHash === paper.receipt.ownerHash &&
          saved.source.image.sha256 === asset.image.sha256) return {...saved, projectId};
    }
    const session = await this.createSession();
    await this.snapshots.assertCurrent(projectId, [paper.receipt], signal); fence();
    const caption = figure.data.captions.filter(c => c.status === 'linked' &&
      containsPaperSpan(plan, c.evidence.blockId, c.evidence.textSpan)).map(c => c.evidence.text).join('\n');
    const bytes = await scientificInferenceImage(asset, signal);
    if (bytes.length > 8 * 1024 ** 2) throw new Error('research_figure_image_budget_exceeded');
    const interpretation = await session.interpret({bytes, caption: caption.slice(0, 8000) || null}, signal);
    await this.snapshots.assertCurrent(projectId, [paper.receipt], signal); fence();
    const result = storedResultSchema.parse({version: figureUnderstandingVersion, projectId,
      source: {documentId: paper.ir.identity.documentId, objectId, kind: 'figure', source: paper.receipt, image: asset.image},
      model: session.model, promptVersion: figureUnderstandingPromptVersion, createdAt: new Date().toISOString(),
      interpretationKind: 'derived', scientificApproval: 'unreviewed', verification: 'verify_original_pdf',
      exactValues: 'requires_table_or_text', interpretation});
    if (persist) this.db?.prepare(`INSERT INTO research_paper_figure_interpretations VALUES (?,?,?,?)
      ON CONFLICT(generation_id,object_id) DO UPDATE SET model_stamp=excluded.model_stamp,result_json=excluded.result_json`)
      .run(paper.generation.id, objectId, stamp, JSON.stringify(result));
    return result;
  }

  private requireProject(projectId: string): void {
    if (this.closed) throw new Error('research_figure_closed');
    if (this.releasing.has(projectId)) throw new Error('research_figure_project_releasing');
    if (this.repository.getProject(projectId).status === 'archived') throw new Error('research_project_archived');
  }
  async releaseProject(projectId: string): Promise<void> {
    const jobs = [...this.jobs].filter(j => j.projectId === projectId);
    for (const job of jobs) job.controller.abort(new Error('research_figure_cancelled'));
    await Promise.allSettled(jobs.map(j => j.done));
  }
  async withProjectReleased<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('research_figure_closed');
    if (this.releasing.has(projectId)) throw new Error('research_figure_project_releasing');
    this.repository.getProject(projectId); this.releasing.add(projectId);
    try {await this.releaseProject(projectId); return await action();}
    finally {this.releasing.delete(projectId);}
  }
  async shutdown(): Promise<void> {
    this.closed = true;
    for (const job of this.jobs) job.controller.abort(new Error('research_figure_cancelled'));
    await Promise.allSettled([...this.jobs].map(j => j.done));
  }
}
