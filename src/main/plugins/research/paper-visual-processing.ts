import {setTimeout as delay} from 'node:timers/promises';
import type {Database} from 'better-sqlite3';
import type {ResearchParseTier} from '../../../shared/schemas/research-production';
import type {RocPluginContext} from '../../kernel/types';
import type {FigureUnderstandingService} from './figure-understanding-service';
import {irContentPlan} from './paper-content-policy';
import type {ResearchRepository} from './repository';
import {ScientificSearchSnapshots} from './scientific-search-snapshot';
import type {VisualIndexService} from './visual-index-service';

type Job = {generation_id: string; tier: ResearchParseTier};

/** Runs after the text index commits. A partial visual run can reuse each published result on restart. */
export class PaperVisualProcessing {
  private readonly snapshots: ScientificSearchSnapshots;
  private readonly controller = new AbortController();
  private pending: Promise<void> | null = null;
  private wakeRequested = false;

  constructor(private readonly db: Database, private readonly repository: ResearchRepository,
    roots: {library: string | null; index: string | null}, private readonly visual: VisualIndexService,
    private readonly understanding: FigureUnderstandingService, private readonly logger: RocPluginContext['logger']) {
    this.snapshots = new ScientificSearchSnapshots(repository, roots);
  }

  enqueue(generationId: string, tier: ResearchParseTier): void {
    this.db.prepare("INSERT OR IGNORE INTO research_paper_visual_jobs VALUES (?,?,'pending',NULL)").run(generationId, tier);
    this.wake();
  }

  wake(): void {
    if (this.controller.signal.aborted) return;
    if (this.pending) {this.wakeRequested = true; return;}
    // The caller may still be in the transaction publishing the source and its generation.
    this.pending = Promise.resolve().then(() => this.drain()).catch(error => {
      if (!this.controller.signal.aborted) this.logger.warn('Paper visual processing could not update its queue.', {
        error: error instanceof Error ? error.message : 'research_visual_processing_failed'
      });
    }).finally(() => {
      this.pending = null;
      if (this.wakeRequested) {this.wakeRequested = false; this.wake();}
    });
  }

  private async drain(): Promise<void> {
    const signal = this.controller.signal;
    while (!signal.aborted) {
      const job = this.db.prepare("SELECT generation_id,tier FROM research_paper_visual_jobs WHERE status='pending' ORDER BY rowid LIMIT 1")
        .get() as Job | undefined;
      if (!job) return;
      let error: string | null;
      try {error = await this.process(job, signal);}
      catch (cause) {error = cause instanceof Error ? cause.message : 'research_visual_processing_failed';}
      if (signal.aborted) return;
      if (error) this.logger.warn('Paper visual processing finished with unavailable results.', {generationId: job.generation_id, error});
      this.db.prepare('UPDATE research_paper_visual_jobs SET status=?,error=? WHERE generation_id=?')
        .run(error ? 'failed' : 'ready', error, job.generation_id);
    }
  }

  private async process(job: Job, signal: AbortSignal): Promise<string | null> {
    const generation = this.repository.scientificIndex.get(job.generation_id);
    if (generation.status !== 'active') return null;
    const projectId = generation.snapshot.projectId;
    const documentId = generation.snapshot.paperIR.identity.documentId;
    const [paper] = await this.snapshots.capture(projectId, [generation], signal);
    if (!paper) return null;
    const plan = irContentPlan(paper.ir);
    const hasImage = (visual: {blockId: string; assetId: string | null; imagePath: string | null}) =>
      Boolean(visual.assetId || visual.imagePath) && plan.get(visual.blockId)?.include;
    const figures = paper.ir.figures.filter(figure => hasImage(figure.data));
    const tables = paper.ir.tables.filter(table => table.visual && hasImage(table.visual));
    const projects = projectId !== null ? [projectId] : paper.libraryItemId === null ? []
      : this.repository.library.get(paper.libraryItemId).projectIds;
    const assets = [...figures, ...tables].map(object => ({documentId, objectId: object.id}));
    let failure: string | null = null;
    const record = (error: unknown) => {
      signal.throwIfAborted();
      failure ??= error instanceof Error ? error.message : 'research_visual_processing_failed';
    };
    if (assets.length) for (const project of projects) {
      if (this.repository.getProject(project).status === 'archived' || !this.visual.readConfig(project).enabled) continue;
      for (let index = 0; index < assets.length; index += 4) {
        const requested = {projectId: project, assets: assets.slice(index, index + 4)};
        for (let attempt = 0; attempt < 3; attempt++) {
          try {await this.visual.append(requested, signal); break;}
          catch (error) {
            if (attempt === 2 || !(error instanceof Error && error.message === 'research_visual_busy')) {record(error); break;}
            await delay(500 * (attempt + 1), undefined, {signal});
          }
        }
      }
    }
    if (job.tier === 'complete') for (const figure of figures) {
      try {await this.understanding.prepareAutomatic(projectId, paper, figure.id, signal);}
      catch (error) {record(error);}
    }
    return failure;
  }

  async shutdown(): Promise<void> {
    this.controller.abort();
    await this.pending;
  }
}
