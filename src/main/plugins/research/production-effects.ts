import type {ResearchPythonEnvironmentService} from './python-environment-service';
import {pythonEnvironmentActivePhases} from '../../../shared/schemas/research-python-environments';
import type {RoleExperimentStart} from './role-production-schemas';
import type {ResearchProductionInput, ResearchProductionInputRead} from '../../../shared/schemas/research-production-inputs';
import type { ResearchExperimentExecution, ResearchExperimentStart, ResearchWorkspaceFileContent, ResearchWorkspaceFileSaveRequest } from '../../../shared/schemas/research-experiments';
import type { ResearchFigureRun } from '../../../shared/schemas/research-figures';
import type { ResearchExportExecution, ResearchExportPrepare } from '../../../shared/schemas/research-exports';
import type { ResearchFigurePublication, ResearchFigureStart } from '../../../shared/schemas/research-figures';
import type { ResearchTemplate, ResearchTemplateFileContent } from '../../../shared/types';
import type { ResearchExperimentService } from './experiment-service';
import type { ResearchExportService } from './export-service';
import type { ResearchFigureService } from './figure-service';
import type { ResearchRepository } from './repository';
import type { ResearchTemplateService } from './template-service';
import type { ResearchWorkspaceFileService } from './workspace-files';
import { experimentFileLimit, experimentInputTotalLimit } from './experiment-files';
import { readResearchFile, researchContentHash, researchWorkspace } from './research-files';

type TemplateSave = Parameters<ResearchTemplateService['saveFile']>[0];
type TemplateRead = Parameters<ResearchTemplateService['readFile']>[0];
type WithoutExperimentOwner<T> = T extends unknown ? Omit<T, 'projectId' | 'ownerRunId'> : never;
type ExperimentStartInput = WithoutExperimentOwner<ResearchExperimentStart>;

export class ResearchProductionEffectService {
  constructor(
    private readonly repository: ResearchRepository,
    private readonly files: ResearchWorkspaceFileService,
    private readonly experiments: ResearchExperimentService,
    private readonly figures: ResearchFigureService,
    private readonly templates: ResearchTemplateService,
    private readonly exports: ResearchExportService,
    private readonly pythonEnvironments: ResearchPythonEnvironmentService
  ) {}

  async preparePythonEnvironment(ownerRunId: string, projectId: string, requestId: string, signal: AbortSignal) {
    this.requireOwner(ownerRunId, projectId); signal.throwIfAborted();
    const started = await this.pythonEnvironments.prepareOwned({projectId, requestId}, ownerRunId, signal);
    try { this.requireOwner(ownerRunId, projectId); signal.throwIfAborted(); return started; }
    catch (error) {
      if (started.ownerRunId === ownerRunId && pythonEnvironmentActivePhases.has(started.phase))
        await this.pythonEnvironments.cancelOwned({projectId, operationId: started.id}, ownerRunId);
      throw error;
    }
  }

  async completePythonEnvironment(ownerRunId: string, projectId: string, requestId: string, signal: AbortSignal) {
    const started = await this.preparePythonEnvironment(ownerRunId, projectId, requestId, signal);
    const completed = await this.pythonEnvironments.waitOwned(projectId, started.id, ownerRunId);
    this.requireOwner(ownerRunId, projectId);
    signal.throwIfAborted();
    return completed;
  }

  async cancelPythonEnvironment(ownerRunId: string, projectId: string, operationId: string) {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.pythonEnvironments.cancelOwned({projectId, operationId}, ownerRunId);
    this.requireOwner(ownerRunId, projectId);
    return result;
  }

  async readWorkspaceFile(ownerRunId: string, projectId: string, path: string): Promise<ResearchWorkspaceFileContent> {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.files.read(projectId, path);
    this.requireOwner(ownerRunId, projectId);
    return result;
  }

  async saveWorkspaceFile(ownerRunId: string, projectId: string, request: Omit<ResearchWorkspaceFileSaveRequest, 'projectId'>): Promise<ResearchWorkspaceFileContent> {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.files.save({ ...request, projectId }, ownerRunId);
    this.requireOwner(ownerRunId, projectId);
    return result;
  }

  async readTemplateFile(ownerRunId: string, projectId: string, request: Omit<TemplateRead, 'projectId'>): Promise<ResearchTemplateFileContent> {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.templates.readFile({ ...request, projectId });
    this.requireOwner(ownerRunId, projectId);
    return result;
  }

  async saveTemplateFile(ownerRunId: string, projectId: string, request: Omit<TemplateSave, 'projectId'>): Promise<ResearchTemplateFileContent> {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.templates.saveFile({ ...request, projectId }, ownerRunId);
    this.requireOwner(ownerRunId, projectId);
    return result;
  }

  async compileTemplate(ownerRunId: string, projectId: string, templateId: string): Promise<ResearchTemplate> {
    this.requireOwner(ownerRunId, projectId);
    const result = await this.templates.compile({ projectId, templateId }, ownerRunId);
    try { this.requireOwner(ownerRunId, projectId); return result; }
    catch (error) {
      await this.templates.cancel({ projectId, templateId });
      throw error;
    }
  }

  async startExperiment(ownerRunId: string, projectId: string, request: ExperimentStartInput): Promise<ResearchExperimentExecution> {
    this.requireOwner(ownerRunId, projectId);
    const started = await this.experiments.start({ ...request, projectId, ownerRunId });
    try { this.requireOwner(ownerRunId, projectId); return started; }
    catch (error) {
      if (['preparing', 'running'].includes(started.status)) await this.experiments.cancel(projectId, started.id);
      throw error;
    }
  }

  async executeExperiment(ownerRunId: string, projectId: string, request: RoleExperimentStart, signal: AbortSignal) {
    this.requireOwner(ownerRunId, projectId); signal.throwIfAborted();
    if (request.engine === 'python') {
      const preparation = await this.completePythonEnvironment(ownerRunId, projectId, `experiment:${request.requestId}`, signal);
      if (preparation.phase !== 'ready' || preparation.environmentRef === null) return {preparation, execution: null};
      const runtime = {kind: 'python' as const, environmentId: preparation.environmentRef.environmentId,
        expectedHash: preparation.environmentRef.expectedHash};
      const environment = await this.experiments.inspect(projectId, runtime);
      this.requireOwner(ownerRunId, projectId); signal.throwIfAborted();
      return {preparation, execution: await this.completeExperiment(ownerRunId, projectId,
        {...request, runtime, expectedEnvironmentHash: environment.hash}, signal)};
    }
    const runtime = {kind: 'bundled-node' as const};
    const environment = await this.experiments.inspect(projectId, runtime);
    this.requireOwner(ownerRunId, projectId); signal.throwIfAborted();
    return {preparation: null, execution: await this.completeExperiment(ownerRunId, projectId,
      {...request, runtime, expectedEnvironmentHash: environment.hash}, signal)};
  }

  async completeExperiment(ownerRunId: string, projectId: string, request: ExperimentStartInput, signal: AbortSignal): Promise<ResearchExperimentExecution> {
    signal.throwIfAborted();
    const started = await this.startExperiment(ownerRunId, projectId, request);
    const abort = () => this.experiments.abort(started.id);
    signal.addEventListener('abort', abort, {once: true});
    try {
      if (signal.aborted) abort();
      await this.experiments.wait(projectId, started.id);
      signal.throwIfAborted();
      const completed = this.requireOwnedExperiment(ownerRunId, projectId, started.id);
      if (completed.status !== 'completed' || completed.artifactId !== null) return completed;
      return await this.publishExperiment(ownerRunId, projectId, completed.id);
    } finally { signal.removeEventListener('abort', abort); }
  }

  async readCompletionDiagnostics(ownerRunId: string, projectId: string, run: ResearchExperimentExecution | ResearchFigureRun) {
    const diagnostics = [];
    for (const file of run.files.filter(file => file.area === 'log' && ['stdout.txt', 'stderr.txt'].includes(file.path))) {
      const request = {projectId, runId: run.id, ...file};
      const result = run.request.engine === 'vega-lite'
        ? await this.figures.read(request) : await this.readExperimentFile(ownerRunId, projectId, run.id, file);
      this.requireOwner(ownerRunId, projectId);
      if (run.request.engine === 'vega-lite') this.requireOwnedFigure(ownerRunId, projectId, run.id);
      if (result.encoding !== 'utf8') throw new Error('research_production_diagnostic_text_required');
      const content = result.content.slice(0, 8000);
      diagnostics.push({file, content, totalChars: result.content.length, truncated: content.length < result.content.length});
    }
    return diagnostics;
  }

  async readStartInputIdentity(ownerRunId: string, projectId: string,
    request: ExperimentStartInput | RoleExperimentStart | Omit<ResearchFigureStart, 'projectId' | 'ownerRunId'>) {
    this.requireOwner(ownerRunId, projectId);
    const workspace = await researchWorkspace(this.repository.getProject(projectId).workspacePath);
    // Notebook identity already includes its frozen expectedHash; its generated source is not a workspace file.
    const sourcePaths = request.engine === 'python'
      ? request.source.kind === 'file' ? [request.source.path] : [] : [request.sourcePath];
    const paths = [...new Set([...sourcePaths, ...request.inputPaths])].sort();
    const files = [];
    let total = 0;
    for (const path of paths) {
      this.requireOwner(ownerRunId, projectId);
      const bytes = await readResearchFile(workspace, path, experimentFileLimit);
      total += bytes.length;
      if (total > experimentInputTotalLimit) throw new Error('research_experiment_input_limit');
      files.push({path, size: bytes.length, sha256: researchContentHash(bytes)});
    }
    this.requireOwner(ownerRunId, projectId);
    return files;
  }

  async startFigure(ownerRunId: string, projectId: string, request: Omit<ResearchFigureStart, 'projectId' | 'ownerRunId'>): Promise<ResearchFigureRun> {
    this.requireOwner(ownerRunId, projectId);
    const started = await this.figures.start({ ...request, projectId, ownerRunId });
    try { this.requireOwner(ownerRunId, projectId); return started; }
    catch (error) {
      if (['preparing', 'running'].includes(started.status)) await this.figures.cancel(projectId, started.id);
      throw error;
    }
  }

  async completeFigure(ownerRunId: string, projectId: string, request: Omit<ResearchFigureStart, 'projectId' | 'ownerRunId'>,
    replacesFigureId: string | null, signal: AbortSignal): Promise<ResearchFigureRun> {
    signal.throwIfAborted();
    this.requireOwner(ownerRunId, projectId);
    const targetHash = replacesFigureId === null ? null : researchContentHash(JSON.stringify(this.repository.figures.get(projectId, replacesFigureId)));
    const started = await this.startFigure(ownerRunId, projectId, request);
    const abort = () => this.figures.abort(started.id);
    signal.addEventListener('abort', abort, {once: true});
    try {
      if (signal.aborted) abort();
      await this.figures.wait(projectId, started.id);
      signal.throwIfAborted();
      const completed = this.requireOwnedFigure(ownerRunId, projectId, started.id);
      if (completed.status !== 'completed' || completed.artifactId !== null) return completed;
      if (replacesFigureId !== null && researchContentHash(JSON.stringify(this.repository.figures.get(projectId, replacesFigureId))) !== targetHash) {
        throw new Error('research_figure_replacement_changed');
      }
      await this.publishFigure(ownerRunId, projectId, completed.id, replacesFigureId);
      return this.requireOwnedFigure(ownerRunId, projectId, completed.id);
    } finally { signal.removeEventListener('abort', abort); }
  }

  async inspectFigureEnvironment(ownerRunId: string, projectId: string) {
    this.requireOwner(ownerRunId, projectId);
    const environment = await this.figures.inspect(projectId);
    this.requireOwner(ownerRunId, projectId);
    return environment;
  }

  getExperiment(ownerRunId: string, projectId: string, experimentId: string): ResearchExperimentExecution {
    return this.requireOwnedExperiment(ownerRunId, projectId, experimentId);
  }

  async readExperimentFile(ownerRunId: string, projectId: string, experimentId: string,
    file: Pick<ResearchExperimentExecution['files'][number], 'area' | 'path'>): ReturnType<ResearchExperimentService['read']> {
    this.requireOwnedExperiment(ownerRunId, projectId, experimentId);
    const result = await this.experiments.read({ projectId, runId: experimentId, ...file });
    this.requireOwnedExperiment(ownerRunId, projectId, experimentId);
    return result;
  }

  getFigure(ownerRunId: string, projectId: string, runId: string): ResearchFigureRun {
    return this.requireOwnedFigure(ownerRunId, projectId, runId);
  }

  async publishExperiment(ownerRunId: string, projectId: string, experimentId: string): Promise<ResearchExperimentExecution> {
    this.requireOwnedExperiment(ownerRunId, projectId, experimentId);
    const published = await this.experiments.publish(projectId, experimentId);
    this.requireOwner(ownerRunId, projectId);
    this.requireSameNode(ownerRunId, projectId, published.ownerRunId);
    return published;
  }

  async publishFigure(ownerRunId: string, projectId: string, runId: string, replacesFigureId: string | null): Promise<ResearchFigurePublication> {
    this.requireOwnedFigure(ownerRunId, projectId, runId);
    const published = await this.figures.publish(projectId, runId, replacesFigureId);
    this.requireOwner(ownerRunId, projectId);
    return published;
  }

  async prepareExport(ownerRunId: string, projectId: string, request: Omit<ResearchExportPrepare, 'projectId' | 'ownerRunId'>): Promise<ResearchExportExecution> {
    this.requireOwner(ownerRunId, projectId);
    const started = await this.exports.prepare({ ...request, projectId, ownerRunId });
    try { this.requireOwner(ownerRunId, projectId); return started; }
    catch (error) {
      if (started.status === 'preparing') await this.exports.cancel(projectId, started.id);
      throw error;
    }
  }

  async completeExport(ownerRunId: string, projectId: string, request: Omit<ResearchExportPrepare, 'projectId' | 'ownerRunId'>,
    replacesExportId: string | null, signal: AbortSignal): Promise<ResearchExportExecution> {
    signal.throwIfAborted();
    this.requireOwner(ownerRunId, projectId);
    const targetHash = replacesExportId === null ? null : researchContentHash(JSON.stringify(this.repository.exports.get(projectId, replacesExportId)));
    const started = await this.prepareExport(ownerRunId, projectId, request);
    const abort = () => this.exports.abort(started.id);
    signal.addEventListener('abort', abort, {once: true});
    try {
      if (signal.aborted) abort();
      await this.exports.wait(projectId, started.id);
      signal.throwIfAborted();
      const completed = this.getExport(ownerRunId, projectId, started.id);
      if (completed.status !== 'ready' || completed.artifactId !== null) return completed;
      if (replacesExportId !== null && researchContentHash(JSON.stringify(this.repository.exports.get(projectId, replacesExportId))) !== targetHash) {
        throw new Error('research_export_replacement_changed');
      }
      return await this.publishExport(ownerRunId, projectId, completed.id, replacesExportId);
    } finally { signal.removeEventListener('abort', abort); }
  }

  getExport(ownerRunId: string, projectId: string, exportId: string): ResearchExportExecution {
    this.requireOwner(ownerRunId, projectId);
    const record = this.repository.exports.get(projectId, exportId);
    this.requireSameNode(ownerRunId, projectId, record.ownerRunId);
    return record;
  }

  async publishExport(ownerRunId: string, projectId: string, exportId: string, replacesExportId: string | null): Promise<ResearchExportExecution> {
    this.requireOwner(ownerRunId, projectId);
    const record = this.repository.exports.get(projectId, exportId);
    this.requireSameNode(ownerRunId, projectId, record.ownerRunId);
    const published = await this.exports.publish(projectId, exportId, replacesExportId);
    this.requireOwner(ownerRunId, projectId);
    return published;
  }

  requireOwnedProductionInput(ownerRunId: string, projectId: string, artifactId: string): ResearchProductionInput {
    this.requireOwner(ownerRunId, projectId);
    const artifact = this.repository.getArtifact(artifactId);
    if (artifact.projectId !== projectId || artifact.status === 'superseded') throw new Error('research_production_owner_mismatch');
    let input: ResearchProductionInput;
    if (artifact.kind === 'experiment_run') {
      const execution = this.repository.experiments.forArtifact(artifact);
      this.requireOwnedExperiment(ownerRunId, projectId, execution.id);
      input = {artifact, files: execution.files, source: {kind: 'experiment', execution}};
    } else if (artifact.kind === 'figure') {
      const figure = this.repository.figures.forArtifact(artifact);
      const execution = this.requireOwnedFigure(ownerRunId, projectId, figure.runId);
      input = {artifact, files: execution.files, source: {kind: 'figure', figure, execution}};
    } else if (artifact.kind === 'export_package') {
      const execution = this.repository.exports.forArtifact(artifact);
      this.getExport(ownerRunId, projectId, execution.id);
      input = {artifact, files: execution.files.map(file => ({...file, area: 'bundle'})), source: {kind: 'export', execution}};
    } else throw new Error('research_production_artifact_required');
    return input;
  }

  async inspectOwnedProductionInput(ownerRunId: string, projectId: string, artifactId: string): Promise<ResearchProductionInput> {
    const input = this.requireOwnedProductionInput(ownerRunId, projectId, artifactId);
    if (input.source.kind === 'experiment') await this.experiments.verifyPublication(projectId, artifactId);
    else if (input.source.kind === 'figure') await this.figures.verify(projectId, input.source.figure.id);
    else await this.exports.inspect(projectId, input.source.execution.id);
    return this.requireOwnedProductionInput(ownerRunId, projectId, artifactId);
  }

  async readOwnedProductionFile(ownerRunId: string, request: ResearchProductionInputRead) {
    const input = this.requireOwnedProductionInput(ownerRunId, request.projectId, request.artifactId);
    const file = input.files.find(file => file.area === request.area && file.path === request.path);
    if (file === undefined) throw new Error('research_production_file_not_found');
    if (file.size > 4 * 1024 * 1024) throw new Error('research_production_preview_limit');
    const source = input.source;
    const result = source.kind === 'export'
      ? await this.exports.read(request.projectId, source.execution.id, request.path)
      : request.area === 'bundle' ? (() => {throw new Error('research_production_file_not_found');})()
      : source.kind === 'figure' ? await this.figures.read({projectId: request.projectId, runId: source.execution.id, area: request.area, path: request.path})
      : await this.experiments.read({projectId: request.projectId, runId: source.execution.id, area: request.area, path: request.path});
    const latest = this.requireOwnedProductionInput(ownerRunId, request.projectId, request.artifactId).files
      .find(entry => entry.area === file.area && entry.path === file.path);
    if (latest?.sha256 !== file.sha256 || latest.size !== file.size || result.file.sha256 !== file.sha256 || result.file.size !== file.size) {
      throw new Error('research_production_snapshot_changed');
    }
    return {file, content: result.content, encoding: result.encoding};
  }

  async cancelOwned(projectId: string, ownerRunId: string): Promise<void> {
    const experiments = this.repository.experiments.ownedActive(projectId, ownerRunId);
    const figures = this.repository.figureRuns.ownedActive(projectId, ownerRunId);
    const exports = this.repository.exports.ownedPreparing(projectId, ownerRunId);
    for (const run of experiments) this.experiments.abort(run.id);
    for (const run of figures) this.figures.abort(run.id);
    for (const record of exports) this.exports.abort(record.id);
    this.templates.abortOwned(ownerRunId);
    const python = this.pythonEnvironments.status({projectId}).operation;
    await Promise.all([
      ...(python?.ownerRunId === ownerRunId && pythonEnvironmentActivePhases.has(python.phase)
        ? [this.pythonEnvironments.cancelOwned({projectId, operationId: python.id}, ownerRunId)] : []),
      ...experiments.map((run) => this.experiments.cancel(projectId, run.id)),
      ...figures.map((run) => this.figures.cancel(projectId, run.id)),
      ...exports.map((record) => this.exports.cancel(projectId, record.id))
    ]);
  }

  private requireOwnedFigure(ownerRunId: string, projectId: string, runId: string): ResearchFigureRun {
    this.requireOwner(ownerRunId, projectId);
    const execution = this.repository.figureRuns.get(projectId, runId);
    this.requireSameNode(ownerRunId, projectId, execution.ownerRunId);
    return execution;
  }

  private requireOwnedExperiment(ownerRunId: string, projectId: string, experimentId: string): ResearchExperimentExecution {
    this.requireOwner(ownerRunId, projectId);
    const execution = this.repository.experiments.get(projectId, experimentId);
    this.requireSameNode(ownerRunId, projectId, execution.ownerRunId);
    return execution;
  }

  private requireSameNode(ownerRunId: string, projectId: string, producerRunId: string | null): void {
    if (producerRunId === null || this.repository.runs.requireProductionOwner(producerRunId, projectId).id !== ownerRunId) {
      throw new Error('research_production_owner_mismatch');
    }
  }

  private requireOwner(ownerRunId: string, projectId: string) {
    const run = this.repository.runs.requireActive(ownerRunId, projectId);
    if (run.status !== 'running') throw new Error('research_run_not_current');
    return run;
  }
}
