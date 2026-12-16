import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, readlink, realpath, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import toolsLock from '../../../../resources/research-runtime/tools.lock.json';
import { researchDocumentLimits, researchParseOptionsSchema, type researchParsedDocumentSchema, researchRenderedPdfSchema, type researchToolchainStatusSchema,
  type ResearchParseOptions } from '../../../shared/schemas/research-production';
import { researchBibliographyEntrySchema, type researchBibliographyFormatSchema } from '../../../shared/schemas/research-library';
import type { ResearchModelPack } from '../../../shared/schemas/research-production';
import { researchFigureRenderJobResultSchema, researchFigureRenderJobSchema, type ResearchFigureRenderJob } from '../../../shared/schemas/research-figures';
import {ovisModelIdentitySchema, type OvisModelIdentity} from '../../../shared/schemas/research-ovis';
import { assertResearchDescendant, createResearchDirectory, inspectResearchFile, readResearchFile, researchContentHash, researchPath, researchRelativePath } from './research-files';
import { lockedToolVersions, toolVersionsMatch } from './toolchain-versions';
import { runResearchProcess, ResearchProcessError, type ResearchProcessResult } from './process-runner';
import {hasUnprovenResearchProcessExit} from './process-exit-state';
import type {ResearchModelFiles, ResearchModelsStatus} from './model-store';
import {ResearchProductionModels, type OvisProductionConfig} from './production-models';
import {selectedPageNumbers} from './parse-page-range';
import type { ResearchProcessAdmissionRequest } from '../../services/deep-agent/tool-resource-coordinator';
import { experimentFileLimit } from './experiment-files';
import {processingTraceContextSchema, type ResearchProcessingTrace} from './processing-trace';
import {documentImportMetadataResultSchema, type DocumentImportMetadata} from './document-import-contract';
import {SharedOvisParses} from './ovis-shared-parse';
import {DocumentParseCache, type DocumentParseCacheDeletion} from './document-parse-cache';
import {ovisPreparedSourceSchema} from './ovis-stage-contract';
import {documentResultReceiptSchema, readDocumentParseResult, type DocumentResultReceipt} from './document-result-receipt';
import {documentPublicationInputSchema, documentPublicationLimits, documentPublicationReceiptSchema,
  readDocumentPublication, validateDocumentPublicationPaths} from './document-publication-transfer';

const utilityOutputLimits = { maxFileBytes: experimentFileLimit, maxTotalBytes: researchDocumentLimits.maxTotalAssetBytes,
  maxFiles: 10_000, maxEntries: 20_000 };
const workerOutputLimits = { maxFileBytes: researchDocumentLimits.maxArtifactBytes,
  maxTotalBytes: researchDocumentLimits.maxTotalAssetBytes + 3 * researchDocumentLimits.maxArtifactBytes,
  maxFiles: researchDocumentLimits.maxAssets + 1000, maxEntries: 2 * (researchDocumentLimits.maxAssets + 1000) };

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const manifestSchema = z.object({
  schemaVersion: z.literal(1), platform: z.literal('darwin'), architecture: z.literal('arm64'),
  // 版本键是开放的：`checkToolVersions` 按 `architectures[arch]` 实际有哪些工具逐键比对，
  // 所以加一个工具（例如 vale）只需要改 lock 与 prepare，不用再动这张 schema。
  versions: z.record(z.string(), z.string()),
  lockHashes: z.record(z.string(), digestSchema),
  entries: z.array(z.discriminatedUnion('type', [
    z.object({ path: z.string(), type: z.literal('file'), size: z.number().int().nonnegative(), sha256: digestSchema, executable: z.boolean() }).strict(),
    z.object({ path: z.string(), type: z.literal('symlink'), target: z.string() }).strict()
  ])).max(100_000)
}).strict();

type Manifest = z.infer<typeof manifestSchema>;
export type ResearchProcessScope = Pick<ResearchProcessAdmissionRequest, 'projectId' | 'priority'>;
type WorkerInput = { projectRoot: string; sourcePath: string; outputDir: string; jobDir: string; signal?: AbortSignal; admission: ResearchProcessScope; trace?: ResearchProcessingTrace };
type DocumentWorkerInput = WorkerInput & {options: ResearchParseOptions; expectedSourceHash?: string; force?: boolean};
type FigureWorkerInput = WorkerInput & Pick<ResearchFigureRenderJob, 'inputPaths' | 'label' | 'timeoutMs' | 'figure'>;
export type ResearchTypeScriptRuntime = {
  root: string; executable: string; runnerPath: string; runnerHash: string; nodeVersion: string; platform: string; architecture: string;
  hash: string; packageEntries: Record<'csv-parse' | 'csv-stringify' | 'simple-statistics', string>;
  packageRoots: string[]; packages: Array<{ name: string; version: string }>; environment: NodeJS.ProcessEnv;
};

type ResolvedToolchain = { root: string; manifest: Manifest };

export class ResearchToolchain {
  private verification: Promise<ResolvedToolchain> | null = null;
  private readonly models: ResearchProductionModels;
  private readonly sharedOvis = new SharedOvisParses();
  private readonly parseCache: DocumentParseCache | null;

  constructor(private readonly rootPath: string | null, modelsRoot: string | null = null,
    ovis: OvisProductionConfig | null = null) {
    this.models = new ResearchProductionModels(modelsRoot, ovis);
    this.parseCache = modelsRoot === null ? null : new DocumentParseCache(modelsRoot);
  }

  attachModelConfig(config: {get<T>(key: string): T | null; set<T>(key: string, value: T): void}): void {
    this.models.attachConfig(config);
  }

  async status(): Promise<z.infer<typeof researchToolchainStatusSchema>> {
    try {
      const { manifest } = await this.resolve();
      return { available: true, versions: manifest.versions, error: null };
    } catch (error) {
      return { available: false, versions: null, error: error instanceof ResearchProcessError ? error.code : 'research_toolchain_invalid' };
    }
  }

  async identity(mediaType = 'application/pdf', tier = this.defaultParseOptions(mediaType).tier): Promise<string> {
    return this.models.identity(tier);
  }

  /** Utility provenance includes pinned binaries, rules and styles; parser identity stays stable. */
  async utilityIdentity(): Promise<string> {
    const {manifest} = await this.resolve();
    return researchContentHash(JSON.stringify(manifest));
  }

  async typescriptRuntime(jobDir: string): Promise<ResearchTypeScriptRuntime> {
    const { root } = await this.resolve();
    const runnerPath = await researchPath(root, 'typescript-experiment-runner.mts');
    const runnerHash = researchContentHash(await readResearchFile(root, 'typescript-experiment-runner.mts', 1024 * 1024));
    const specifiers = ['csv-parse', 'csv-stringify', 'simple-statistics'] as const;
    const packageEntries = {} as ResearchTypeScriptRuntime['packageEntries'];
    const packageRoots: string[] = [];
    const packages: Array<{ name: string; version: string }> = [];
    for (const specifier of specifiers) {
      const entryUrl = import.meta.resolve(specifier);
      if (!entryUrl.startsWith('file:')) throw new ResearchProcessError('research_experiment_package_invalid');
      const entry = await realpath(fileURLToPath(entryUrl));
      let packageRoot = dirname(entry);
      while (!existsSync(join(packageRoot, 'package.json')) && dirname(packageRoot) !== packageRoot) packageRoot = dirname(packageRoot);
      if (!existsSync(join(packageRoot, 'package.json'))) throw new ResearchProcessError('research_experiment_package_missing');
      const packageJson = parseJson((await readResearchFile(packageRoot, 'package.json', 1024 * 1024)).toString('utf8'));
      if (packageJson === null || typeof packageJson !== 'object' || !('version' in packageJson) || typeof packageJson.version !== 'string') {
        throw new ResearchProcessError('research_experiment_package_invalid');
      }
      packageEntries[specifier] = entry;
      packageRoots.push(await realpath(packageRoot));
      packages.push({ name: specifier, version: packageJson.version });
    }
    packages.sort((left, right) => left.name.localeCompare(right.name));
    const nodeVersion = process.versions.node;
    const platform = process.platform;
    const architecture = process.arch;
    if (process.features.typescript !== 'strip' || process.versions.electron === undefined) {
      throw new ResearchProcessError('research_experiment_typescript_runtime_unavailable');
    }
    const identity = { engine: 'typescript', sourceVersion: 1, nodeVersion, electronVersion: process.versions.electron,
      platform, architecture, runnerHash, packages };
    return { root, executable: process.execPath, runnerPath, runnerHash, nodeVersion, platform, architecture,
      hash: researchContentHash(JSON.stringify(identity)), packageEntries, packageRoots: [...new Set(packageRoots)], packages,
      environment: await this.baseEnvironment(root, jobDir, false) };
  }

  /** Complete PDF/image parsing requires the verified Ovis installation; compact retains native text support. */
  async parseDocument(input: DocumentWorkerInput): Promise<z.infer<typeof researchParsedDocumentSchema>> {
    return readDocumentParseResult(input.outputDir, await this.parseDocumentReceipt(input), input.expectedSourceHash, input.signal);
  }

  async parseDocumentReceipt(input: DocumentWorkerInput): Promise<DocumentResultReceipt> {
    input = {...input, options: researchParseOptionsSchema.parse(input.options)};
    if (this.parseCache && extname(input.sourcePath).toLowerCase() === '.pdf') {
      return this.parseCache.withSource({...input, signal: input.signal ?? new AbortController().signal},
        (deletionSignal, sourceHash) => this.parseDocumentReceiptInner({...input, expectedSourceHash: sourceHash}, deletionSignal));
    }
    return this.parseDocumentReceiptInner(input);
  }

  async beginDocumentParseCacheDeletion(owner: string, sourceHashes: readonly string[]): Promise<DocumentParseCacheDeletion> {
    return this.parseCache ? this.parseCache.beginDeletion(owner, sourceHashes) : {purge: async () => {}, release: () => {}};
  }

  private async parseDocumentReceiptInner(input: DocumentWorkerInput, deletionSignal?: AbortSignal): Promise<DocumentResultReceipt> {
    deletionSignal?.throwIfAborted();
    // Main owns the cache; parser workers receive only their private source snapshot and writable job.
    // Explicit reparsing bypasses both completed results and in-flight work, without replacing a good checkpoint.
    if (this.parseCache && !input.force && extname(input.sourcePath).toLowerCase() === '.pdf') {
      const signal = input.signal ?? new AbortController().signal;
      signal.throwIfAborted();
      const pages = selectedPageNumbers(input.options.pageRange);
      const parser = await this.identity('application/pdf', input.options.tier);
      if (input.options.tier === 'complete') {
        const model = ovisModelIdentitySchema.parse((await (await this.models.ovis()).status(signal)).identity);
        const identity = JSON.stringify({parser, model, options: {...input.options, pageRange: pages}});
        return this.parseCache.parse({...input, identity, signal}, async (paths, sharedSignal) => {
          const request = {...input, ...paths, signal: sharedSignal};
          return this.validateParseCacheResult(request, await this.parseCompleteDocument(request, sharedSignal, model));
        }, deletionSignal!);
      }
      const models = await this.models.tryRequireCompact();
      const manifest = models?.manifest ?? '';
      if (models) this.models.releaseCompact();
      const identity = JSON.stringify({parser, manifest, options: {...input.options, pageRange: pages}});
      return this.parseCache.parse({...input, identity, signal}, async (paths, sharedSignal) => {
        const request = {...input, ...paths, signal: sharedSignal};
        return this.validateParseCacheResult(request, await this.parseCompactDocument(request, false, manifest));
      }, deletionSignal!);
    }
    if (deletionSignal) input = {...input, signal: AbortSignal.any([deletionSignal, ...(input.signal ? [input.signal] : [])])};
    const isHtml = ['.html', '.htm'].includes(extname(input.sourcePath).toLowerCase());
    if (!isHtml && input.options.tier === 'complete') {
      const signal = input.signal ?? new AbortController().signal;
      signal.throwIfAborted();
      if (input.force || !input.expectedSourceHash) return this.parseCompleteDocument(input, signal);
      const pages = selectedPageNumbers(input.options.pageRange);
      const model = (await (await this.models.ovis()).status(signal)).identity;
      return this.sharedOvis.parse({...input, signal, expectedSourceHash: input.expectedSourceHash, pages, model},
        (paths, sharedSignal) => this.parseCompleteDocument({...input, ...paths}, sharedSignal, model));
    }
    return this.parseCompactDocument(input, isHtml);
  }

  private async validateParseCacheResult(input: DocumentWorkerInput & {expectedSourceHash: string},
    parseReceipt: DocumentResultReceipt): Promise<DocumentResultReceipt> {
    const jobDir = await createResearchDirectory(input.projectRoot, 'cache-validation');
    const outputDir = await createResearchDirectory(jobDir, 'output');
    const request = documentPublicationInputSchema.parse({projectRoot: input.projectRoot, parseOutputDir: input.outputDir,
      outputDir, parseReceipt, expectedSourceHash: input.expectedSourceHash, requestId: randomUUID()});
    // Reuse the no-model collector in its sandbox. Only its bounded receipt enters Main; the transfer is disposable.
    const receipt = await this.job({...input, jobDir, outputDir}, {...request, operation: 'collect_document_publication'},
      documentPublicationReceiptSchema, [input.outputDir]);
    const validated = await validateDocumentPublicationPaths(outputDir, request);
    if (receipt.requestId !== request.requestId || receipt.sourceHash !== request.expectedSourceHash ||
        receipt.parserFingerprint !== parseReceipt.parserFingerprint || receipt.parsedArtifactHash !== parseReceipt.artifact.sha256 ||
        receipt.outputIdentity.dev !== validated.outputIdentity.dev || receipt.outputIdentity.ino !== validated.outputIdentity.ino) {
      throw new Error('research_document_publication_binding_invalid');
    }
    const artifact = await inspectResearchFile(outputDir, receipt.artifact.path, receipt.artifact.bytes, input.signal);
    if (artifact.sha256 !== receipt.artifact.sha256 || artifact.bytes !== receipt.artifact.bytes) {
      throw new Error('research_document_publication_artifact_changed');
    }
    return parseReceipt;
  }

  private async parseCompactDocument(input: DocumentWorkerInput, isHtml: boolean, expectedManifest?: string): Promise<DocumentResultReceipt> {
    const models = isHtml ? null : await this.models.tryRequireCompact();
    let retainModels = false;
    try {
      if (expectedManifest !== undefined && expectedManifest !== (models?.manifest ?? '')) {
        throw new Error('research_model_manifest_mismatch');
      }
      return await this.job(input, {
        operation: 'parse_document', options: {...input.options, tier: 'compact'}, expectedSourceHash: input.expectedSourceHash,
        ...(input.trace ? {traceContext: processingTraceContextSchema.parse(input.trace.context)} : {}),
        modelFiles: models?.files ?? null, modelManifest: models?.manifest ?? ''
      }, documentResultReceiptSchema);
    } catch (error) {
      retainModels = hasUnprovenResearchProcessExit(error);
      throw error;
    } finally {
      if (models !== null && !retainModels) this.models.releaseCompact();
    }
  }

  private async parseCompleteDocument(input: DocumentWorkerInput, signal: AbortSignal, expectedModel?: OvisModelIdentity): Promise<DocumentResultReceipt> {
    const {parseIsolatedOvisDocument} = await import('./ovis-isolated-parser');
    signal.throwIfAborted();
    return parseIsolatedOvisDocument({projectRoot: input.projectRoot, sourcePath: input.sourcePath, outputDir: input.outputDir,
      sourceKind: extname(input.sourcePath).toLowerCase() === '.pdf' ? 'pdf' : 'image',
      pages: selectedPageNumbers(input.options.pageRange), admission: {...input.admission, resourceClass: 'parse'},
      expectedSourceHash: input.expectedSourceHash, trace: input.trace, timeoutMs: 3_600_000, signal}, await this.models.ovis(), {
      prepare: request => {
        if (expectedModel && JSON.stringify(ovisModelIdentitySchema.parse(request.installation.identity)) !==
            JSON.stringify(ovisModelIdentitySchema.parse(expectedModel))) {
          throw new Error('research_ovis_installation_changed');
        }
        return this.job({...input, signal: request.signal, admission: request.admission}, {
          operation: 'prepare_ovis_source', sourceKind: request.sourceKind, pages: request.pages,
          installation: request.installation, expectedSourceHash: request.expectedSourceHash,
          ...(input.trace ? {traceContext: processingTraceContextSchema.parse(input.trace.context)} : {})
        }, ovisPreparedSourceSchema);
      },
      finish: (request, prepared, artifacts) => this.job({...input, signal: request.signal, admission: request.admission}, {
        operation: 'finish_ovis_source', sourceKind: request.sourceKind, pages: request.pages,
        installation: request.installation, expectedSourceHash: request.expectedSourceHash, prepared, artifacts,
        ...(input.trace ? {traceContext: processingTraceContextSchema.parse(input.trace.context)} : {})
      }, documentResultReceiptSchema, [artifacts.output])
    });
  }

  async inspectDocumentMetadata(input: WorkerInput & {expectedSourceHash: string}): Promise<DocumentImportMetadata> {
    const result = await this.job(input, {operation: 'inspect_document_metadata', expectedSourceHash: input.expectedSourceHash},
      documentImportMetadataResultSchema);
    if (result.sourceHash !== input.expectedSourceHash) throw new Error('research_document_source_changed');
    return result.metadata;
  }

  async collectDocumentPublication(input: WorkerInput & {parseOutputDir: string; parseReceipt: DocumentResultReceipt;
    expectedSourceHash: string; requestId: string}) {
    const request = documentPublicationInputSchema.parse({projectRoot: input.projectRoot, parseOutputDir: input.parseOutputDir,
      outputDir: input.outputDir, parseReceipt: input.parseReceipt, expectedSourceHash: input.expectedSourceHash, requestId: input.requestId});
    const receipt = await this.job(input, {...request, operation: 'collect_document_publication'}, documentPublicationReceiptSchema,
      [input.parseOutputDir]);
    return readDocumentPublication(input.outputDir, receipt, request, input.signal);
  }

  /** Basic parsing defaults to CPU; the complete route records its actual Metal device. */
  defaultParseOptions(mediaType: string): ResearchParseOptions {
    return researchParseOptionsSchema.parse({ tier: mediaType === 'text/html' ? 'compact' : this.models.selectedPack, device: 'cpu', pageRange: '' });
  }

  async renderFigure(input: FigureWorkerInput): Promise<z.infer<typeof researchFigureRenderJobResultSchema>> {
    const operation = researchFigureRenderJobSchema.parse({
      operation: 'render_figure', projectRoot: input.projectRoot, sourcePath: input.sourcePath, outputDir: input.outputDir,
      inputPaths: input.inputPaths, label: input.label, timeoutMs: input.timeoutMs, figure: input.figure
    });
    return await this.job(input, operation, researchFigureRenderJobResultSchema);
  }

  async renderPdf(input: WorkerInput & { page: number; scale: number }): Promise<z.infer<typeof researchRenderedPdfSchema>> {
    return await this.job(input, { operation: 'render_pdf', page: input.page, scale: input.scale }, researchRenderedPdfSchema);
  }

  async extractTemplate(input: WorkerInput): Promise<void> {
    await this.job(input, { operation: 'extract_template' }, z.object({ sourceHash: z.string(), fileCount: z.number().int().nonnegative() }).strict());
  }

  async readBibliography(input: WorkerInput & { format: z.infer<typeof researchBibliographyFormatSchema> }): Promise<z.infer<typeof researchBibliographyEntrySchema>[]> {
    const result = await this.job(input, { operation: 'read_bibliography', format: input.format },
      z.object({ sourceHash: z.string(), entries: z.array(researchBibliographyEntrySchema) }).strict());
    return result.entries;
  }

  async normalizeBibliography(input: WorkerInput): Promise<z.infer<typeof researchBibliographyEntrySchema>[]> {
    const result = await this.job(input, { operation: 'normalize_bibliography' },
      z.object({ sourceHash: z.string(), entries: z.array(researchBibliographyEntrySchema) }).strict());
    return result.entries;
  }

  async writeBibliography(input: WorkerInput & { format: z.infer<typeof researchBibliographyFormatSchema> }): Promise<{ filename: string; content: string }> {
    const result = await this.job(input, { operation: 'write_bibliography', format: input.format },
      z.object({ sourceHash: z.string(), filename: z.string(), content: z.string() }).strict());
    return { filename: result.filename, content: result.content };
  }

  /**
   * 用随包的 Vale 检查一段文稿投影，返回**未经信任**的 JSON 报告。
   *
   * 两个不变量比功能本身重要：
   *
   * 1. **离线且无全局配置**。`--no-global` 是必需的：没有它 Vale 会读 `$HOME/.vale.ini` 与
   *    `$XDG_CONFIG_HOME` 下用户装的 style 包，同一段文稿在不同机器上就会给出不同结论，
   *    而这些结论要进导出溯源。`networkAccess: 'none'` 保证 `vale sync` 类行为直接失败。
   * 2. **只写 jobDir**。投影文件是我们自己写进 `jobDir/prose/` 的，Vale 的 `HOME`/`TMPDIR`/
   *    缓存全部指向 jobDir 内的目录，工具链根目录仅只读挂载。
   *
   * 参数顺序与开关是实测得来的，不是照文档抄的：`--sort` 与 `--glob` 在 Vale 3.24.0 会报
   * `argument 'file' does not exist`，`--no-exit` 必须给（有 error 级告警时 Vale 退出码非零，
   * 那不是失败）。另外 Vale 对读不到的文件**静默返回空对象**，所以文件由本方法写入并核对。
   */
  async lintProse(input: { jobDir: string; units: readonly { path: string; content: string }[]; signal?: AbortSignal; admission: ResearchProcessScope }): Promise<unknown> {
    const { root } = await this.resolve();
    if (input.units.length === 0) throw new ResearchProcessError('research_prose_no_units');
    const proseDir = await createResearchDirectory(input.jobDir, 'prose');
    const targets: string[] = [];
    for (const unit of input.units) {
      const relative = researchRelativePath(unit.path);
      const target = join(proseDir, relative);
      assertResearchDescendant(proseDir, target);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, unit.content, 'utf8');
      targets.push(relative);
    }
    const result = await runResearchProcess({
      command: join(root, 'bin/vale'),
      args: ['--config', join(root, 'vale/.vale.ini'), '--no-global', '--no-color', '--no-exit', '--output=JSON',
        '--minAlertLevel=suggestion', ...targets],
      cwd: proseDir,
      readablePaths: [root, proseDir],
      writablePaths: [input.jobDir],
      environment: await this.proseEnvironment(root, input.jobDir),
      writeLimits: [{ path: input.jobDir, ...utilityOutputLimits }],
      timeoutMs: 120_000, signal: input.signal, allowGpuAcceleration: false, networkAccess: 'none',
      resourceLimits: { mode: 'monitored', cpuTimeMs: 480_000, maxResidentBytes: 2 * 1024 ** 3 },
      admission: { ...input.admission, resourceClass: 'utility' }
    });
    if (result.exitCode !== 0) throw new ResearchProcessError('research_prose_lint_failed', result.stdout, result.stderr);
    const parsed = parseJson(result.stdout);
    // 配置或用法错误时 Vale 不回报告，而是一个 `{Code: 'E100', Text: …}` 对象且退出码非零。
    // 走到这里说明退出码是 0，但两端都判一次：静默把 E100 当「没有命中」是这套检查最坏的失败模式。
    if (isProseErrorEnvelope(parsed)) throw new ResearchProcessError('research_prose_lint_failed', result.stdout, result.stderr);
    return parsed;
  }

  private async proseEnvironment(root: string, jobDir: string): Promise<NodeJS.ProcessEnv> {
    const temporary = await createResearchDirectory(jobDir, 'tmp');
    const cache = await createResearchDirectory(jobDir, 'cache');
    const home = await createResearchDirectory(jobDir, 'home');
    // `HOME` 不给系统用户目录：Vale 会去 `$HOME/.config/vale` 与 `$XDG_DATA_HOME` 找配置和
    // 缓存，而那些路径既不在可读名单里，也不应该被读。给一个空目录 + `--no-global` 把
    // 「这台机器上装过什么」从检查结果里剔除。
    return { PATH: `${join(root, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, LANG: 'en_US.UTF-8',
      TMPDIR: temporary, XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share') };
  }

  async compile(input: { rootPath: string; entryPath: string; outputDir: string; jobDir: string; signal?: AbortSignal; admission: ResearchProcessScope }): Promise<ResearchProcessResult> {
    const { root } = await this.resolve();
    const environment = await this.baseEnvironment(root, input.jobDir, true);
    // Keep .bbl for submission compatibility; the target bibliography processor must be reviewed.
    // 中间文件只落在 `outputDir`（即导出的 scratch），不会进交付包——取 `.bbl` 是调用方的事。
    return await runResearchProcess({ command: join(root, 'bin/tectonic'),
      args: ['--bundle', join(root, 'tex/bundle.zip'), '--only-cached', '--untrusted', '--keep-logs', '--keep-intermediates',
        // CTeX 2.5.8 用 Menlo 探测 macOS。隐藏该路径，让未指定 fontset 的文档选用离线包内的 Fandol。
        '--hide', '/System/Library/Fonts/Menlo.ttc', '--outdir', input.outputDir, input.entryPath],
      cwd: input.rootPath, readablePaths: [root, input.rootPath], writablePaths: [input.jobDir],
      writeLimits: [{ path: input.jobDir, ...utilityOutputLimits }], environment,
      resourceLimits: { mode: 'monitored', cpuTimeMs: 720_000, maxResidentBytes: 2 * 1024 ** 3 },
      admission: { ...input.admission, resourceClass: 'utility' },
      timeoutMs: 180_000, signal: input.signal, allowGpuAcceleration: false, networkAccess: 'none' });
  }

  /**
   * Typst 编译：只服务导出附带的**报告**（`typst-report.ts`），不进 LaTeX 主链。
   *
   * 三个边界与 `compile()` 一致：离线、只写 jobDir、只读工具链根与本次输入的根目录。
   * 额外一条是字体：Typeface 在沙箱里没有 `$HOME/Library/Fonts`，也没有全盘读权限，
   * 所以显式给 `--font-path`（系统字体目录），并把它加入 `readablePaths`。
   * 这样同一台机器上生成的报告不会因为用户装了字型而变样（与 Vale 的 `--no-global` 同一个理由）。
   */
  async compileTypst(input: { rootPath: string; sourcePath: string; outputPath: string; jobDir: string; signal?: AbortSignal; admission: ResearchProcessScope }): Promise<ResearchProcessResult> {
    const { root } = await this.resolve();
    // 只加真实存在的目录：沙箱配置会对每个路径做 realpath，不存在就整次失败。
    const fontPaths = ['/System/Library/Fonts', '/System/Library/Fonts/Supplemental'].filter((path) => existsSync(path));
    const temporary = await createResearchDirectory(input.jobDir, 'tmp');
    const cache = await createResearchDirectory(input.jobDir, 'cache');
    const home = await createResearchDirectory(input.jobDir, 'home');
    return await runResearchProcess({ command: join(root, 'bin/typst'),
      args: ['compile', '--root', input.rootPath,
        ...fontPaths.flatMap((path) => ['--font-path', path]),
        input.sourcePath, input.outputPath],
      cwd: input.rootPath,
      readablePaths: [root, input.rootPath, ...fontPaths],
      writablePaths: [input.jobDir],
      environment: { PATH: `${join(root, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, LANG: 'en_US.UTF-8',
        HOME: home, TMPDIR: temporary, XDG_CACHE_HOME: cache },
      writeLimits: [{ path: input.jobDir, ...utilityOutputLimits }],
      resourceLimits: { mode: 'monitored', cpuTimeMs: 480_000, maxResidentBytes: 2 * 1024 ** 3 },
      admission: { ...input.admission, resourceClass: 'utility' },
      timeoutMs: 120_000, signal: input.signal, allowGpuAcceleration: false, networkAccess: 'none' });
  }

  /**
   * 读一份随包的 CSL 样式文件（`csl/<name>`）。
   *
   * 样式是**数据**：它决定报告里参考文献的排法，所以与 Vale 规则集一样进 `lockHashes`。
   * 只允许 `csl/` 下的 `.csl` 文件名，不把路径拼串交给调用方。
   */
  async typstStyle(name: string): Promise<Buffer> {
    if (!/^[\w.-]+\.csl$/u.test(name)) throw new ResearchProcessError('research_typst_style_invalid');
    const { root } = await this.resolve();
    return await readResearchFile(root, `csl/${name}`, 1024 * 1024);
  }

  /** Only Roc-generated AST and local resources enter this offline conversion process. */
  async convertDocument(input: { rootPath: string; format: 'docx' | 'html'; jobDir: string;
    signal?: AbortSignal; admission: ResearchProcessScope }): Promise<ResearchProcessResult> {
    const { root } = await this.resolve();
    return await runResearchProcess({command: join(root, 'bin/pandoc'),
      // The process runner supplies the OS sandbox and denies network access. Pandoc's
      // internal --sandbox currently rejects local image resources even when they are
      // under --resource-path, so keep resource reads governed by the outer sandbox.
      args: ['document.json', '--from=json', `--to=${input.format === 'html' ? 'html5' : 'docx'}`,
        '--standalone', '--fail-if-warnings', '--citeproc', '--bibliography=references.bib',
        '--csl=style.csl', '--resource-path=.', ...(input.format === 'html' ? ['--embed-resources'] : []),
        '--output', `paper.${input.format}`],
      cwd: input.rootPath, readablePaths: [root, input.rootPath], writablePaths: [input.jobDir],
      environment: await this.baseEnvironment(root, input.jobDir, true),
      writeLimits: [{path: input.jobDir, ...utilityOutputLimits}],
      resourceLimits: {mode: 'monitored', cpuTimeMs: 120_000, maxResidentBytes: 1024 ** 3},
      admission: {...input.admission, resourceClass: 'utility'}, timeoutMs: 60_000,
      signal: input.signal, allowGpuAcceleration: false, networkAccess: 'none'});
  }

  async modelsStatus(): Promise<ResearchModelsStatus> {
    return await this.models.status();
  }

  async selectModels(pack: ResearchModelPack): Promise<ResearchModelsStatus> {
    this.models.select(pack);
    return this.models.status();
  }

  async downloadModels(pack: ResearchModelPack): Promise<ResearchModelsStatus> {return this.models.download(pack);}
  async cancelModelsDownload(): Promise<ResearchModelsStatus> {return this.models.cancel();}
  async importModels(directory: string, pack: 'compact'): Promise<ResearchModelsStatus> {
    if (pack !== 'compact') throw new Error('research_model_import_unsupported');
    return this.models.importCompact(directory);
  }
  async removeModels(pack: ResearchModelPack): Promise<ResearchModelsStatus> {return this.models.remove(pack);}

  private async job<T>(input: WorkerInput, operation: Record<string, unknown>, schema: z.ZodType<T>,
    stageReadPaths: string[] = []): Promise<T> {
    const request = { ...operation, projectRoot: input.projectRoot, sourcePath: input.sourcePath, outputDir: input.outputDir };
    const packagedCli = fileURLToPath(new URL('./research-job-cli.js', import.meta.url));
    if (!existsSync(packagedCli)) throw new ResearchProcessError('research_worker_unavailable');
    const modelFiles = operation.operation === 'parse_document' && operation.modelFiles !== null && typeof operation.modelFiles === 'object'
      ? operation.modelFiles as Partial<ResearchModelFiles> : null;
    const modelPaths = modelFiles === null ? [] : Object.values(modelFiles).filter((path): path is string => typeof path === 'string');
    // Unpacked dist/dev output lives below the repository package scope. Node
    // reads that package.json to load ESM, and dependencies remain external for native modules.
    let packageScope = dirname(packagedCli);
    while (!existsSync(join(packageScope, 'package.json')) && dirname(packageScope) !== packageScope) {
      packageScope = dirname(packageScope);
    }
    if (!existsSync(join(packageScope, 'package.json'))) throw new ResearchProcessError('research_worker_package_scope_missing');
    // Document operations need one frozen source; publication needs only parser evidence.
    // Figure and other project utilities keep their separately validated project inputs.
    const sourceOnly = ['parse_document', 'inspect_document_metadata', 'prepare_ovis_source',
      'finish_ovis_source', 'render_pdf'].includes(String(operation.operation));
    const inputReadPaths = operation.operation === 'collect_document_publication' ? []
      : [sourceOnly ? input.sourcePath : input.projectRoot];
    const readablePaths = [
      dirname(packagedCli),
      join(packageScope, 'package.json'),
      // Resolve transitive imports from the application's installed code, including pnpm links.
      join(packageScope, 'node_modules'),
      process.execPath,
      join(dirname(process.execPath), '..'),
      ...inputReadPaths,
      ...modelPaths, ...stageReadPaths
    ];
    const parseOptions = operation.operation === 'parse_document' && operation.options !== null && typeof operation.options === 'object'
      ? operation.options as Partial<ResearchParseOptions> : null;
    let resourceClass: ResearchProcessAdmissionRequest['resourceClass'] = 'utility';
    let timeoutMs = 60_000;
    let terminationGraceMs = 1000;
    if (operation.operation === 'parse_document') {
      resourceClass = modelPaths.length === 0 ? 'native-parse' : 'parse';
      // The parser's own timeout aborts its job first; leave time for an active native inference to settle and release sessions.
      timeoutMs = 660_000;
      terminationGraceMs = 60_000;
    }
    else if (['prepare_ovis_source', 'finish_ovis_source', 'inspect_document_metadata', 'collect_document_publication'].includes(String(operation.operation))) {
      resourceClass = 'native-parse';
      timeoutMs = operation.operation === 'inspect_document_metadata' ? 60_000 : 660_000;
      terminationGraceMs = 1000;
    }
    else if (operation.operation === 'render_figure') {
      resourceClass = 'compute';
      const requestedTimeout = typeof operation.timeoutMs === 'number' ? operation.timeoutMs : 60_000;
      timeoutMs = Math.max(1, Math.min(3_600_000, requestedTimeout));
    }
    const admission = parseOptions === null ? undefined : input.trace?.start('parse_admission_wait');
    let result: ResearchProcessResult;
    try {
      result = await runResearchProcess({
      command: process.execPath,
      args: [packagedCli],
      cwd: input.jobDir,
      readablePaths,
      writablePaths: [input.jobDir],
      environment: { ELECTRON_RUN_AS_NODE: '1', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      writeLimits: [{ path: input.jobDir, ...(operation.operation === 'collect_document_publication'
        ? {maxFileBytes: documentPublicationLimits.maxBytes, maxTotalBytes: documentPublicationLimits.maxBytes, maxFiles: 1, maxEntries: 2}
        : workerOutputLimits) }],
      timeoutMs,
      resourceLimits: { mode: 'monitored', cpuTimeMs: timeoutMs * 4, maxResidentBytes: 4 * 1024 ** 3 },
      admission: { ...input.admission, resourceClass },
      onAdmitted: waitMs => admission?.finish(undefined, {}, waitMs),
      terminationGraceMs,
      signal: input.signal,
      input: JSON.stringify(request),
      allowGpuAcceleration: parseOptions?.device === 'coreml' && modelPaths.length > 0,
      networkAccess: 'none'
      });
    } catch (error) {
      admission?.fail(error);
      if (error instanceof ResearchProcessError && input.trace) {
        try {input.trace.forwardWorker(error.stderr);}
        catch (diagnosticError) {
          Object.defineProperty(error, 'traceError', {value: diagnosticError, configurable: true});
        }
      }
      throw error;
    }
    input.trace?.forwardWorker(result.stderr);
    const envelope = z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), result: schema }).strict(),
      z.object({ ok: z.literal(false), error: z.object({ code: z.string(), type: z.string() }).strict() }).strict()
    ]).safeParse(parseJson(result.stdout, result.stderr));
    if (!envelope.success) throw new ResearchProcessError('research_worker_response_invalid', '', result.stderr);
    if (!envelope.data.ok) throw new ResearchProcessError(envelope.data.error.code, '', result.stderr);
    if (result.exitCode !== 0) throw new ResearchProcessError('research_worker_failed', '', result.stderr);
    return envelope.data.result;
  }

  private async baseEnvironment(root: string, jobDir: string, includeRuntimeTools: boolean): Promise<NodeJS.ProcessEnv> {
    const temporary = await createResearchDirectory(jobDir, 'tmp');
    const cache = await createResearchDirectory(jobDir, 'cache');
    const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';
    return { PATH: includeRuntimeTools ? `${join(root, 'bin')}:${systemPath}` : systemPath, LANG: 'en_US.UTF-8',
      TMPDIR: temporary, XDG_CACHE_HOME: cache, TECTONIC_CACHE_DIR: join(cache, 'tectonic') };
  }

  private async resolve(): Promise<ResolvedToolchain> {
    if (this.verification === null) {
      this.verification = this.verify().catch((error: unknown) => { this.verification = null; throw error; });
    }
    return await this.verification;
  }

  private async verify(): Promise<ResolvedToolchain> {
    if (this.rootPath === null || !isAbsolute(this.rootPath)) throw new ResearchProcessError('research_toolchain_unavailable');
    let root: string;
    try { root = await realpath(this.rootPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ResearchProcessError('research_toolchain_unavailable');
      throw error;
    }
    const manifest = manifestSchema.parse(parseJson((await readResearchFile(root, 'manifest.json', 32 * 1024 * 1024)).toString('utf8')));
    // 只认 arm64：一个 x64 工具链能在它自己的架构上跑起来，但对这个只发 arm64 的应用是错的运行时。
    const expected = lockedToolVersions(toolsLock, 'arm64');
    if (manifest.architecture !== 'arm64' || expected === null || !toolVersionsMatch(manifest.versions, expected)) {
      throw new ResearchProcessError('research_toolchain_version_mismatch');
    }
    const entries = new Map(manifest.entries.map((entry) => [researchRelativePath(entry.path), entry]));
    if (entries.size !== manifest.entries.length) throw new ResearchProcessError('research_toolchain_manifest_invalid');
    // A machine-specific compressed ZIP digest is not part of the source lock.
    // The build verifies its contents against the pinned upstream tarball;
    // this runtime verifies the packaged ZIP against the signed file manifest
    // in verifyNextEntries(), alongside every other packaged toolchain file.
    if (entries.get('tex/bundle.zip')?.type !== 'file') {
      throw new ResearchProcessError('research_toolchain_source_mismatch');
    }
    const actual: string[] = [];
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        const relativePath = relative(root, path);
        if (isPackagedModelPath(relativePath)) continue;
        if (entry.isDirectory()) await visit(path);
        else if (relativePath !== 'manifest.json') actual.push(relativePath);
      }
    };
    await visit(root);
    const tracked = [...entries.keys()].filter((path) => !isPackagedModelPath(path));
    if (actual.length !== tracked.length || actual.some((path) => !entries.has(path) || isPackagedModelPath(path))) {
      throw new ResearchProcessError('research_toolchain_integrity_mismatch');
    }
    let index = 0;
    // 抽成命名函数而不是内联 async 回调：`Array.from` 的回调必须显式返回值，
    // 而这里是一个消费共享游标的 while 循环（四个 worker 并行校验条目）。
    const verifyNextEntries = async (): Promise<void> => {
      while (index < manifest.entries.length) {
        const entry = manifest.entries[index++];
        if (isPackagedModelPath(entry.path)) continue;
        const path = join(root, entry.path);
        const info = await lstat(path);
        if (entry.type === 'symlink') {
          if (!info.isSymbolicLink() || isAbsolute(entry.target) || await readlink(path) !== entry.target) {
            throw new ResearchProcessError('research_toolchain_integrity_mismatch');
          }
          assertResearchDescendant(root, await realpath(path));
        } else {
          if (!info.isFile() || info.size !== entry.size || Boolean(info.mode & 0o100) !== entry.executable) {
            throw new ResearchProcessError('research_toolchain_integrity_mismatch');
          }
          const hash = createHash('sha256');
          if (entry.size <= 1024 * 1024) hash.update(await readFile(path));
          else for await (const buffer of createReadStream(path, { highWaterMark: 1024 * 1024 })) hash.update(buffer);
          if (hash.digest('hex') !== entry.sha256) throw new ResearchProcessError('research_toolchain_integrity_mismatch');
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, () => verifyNextEntries()));
    return { root, manifest };
  }
}

/** 子进程/清单的 JSON 形状：先按结构收窄，再由调用方的 zod schema 决定是不是领域对象。 */
type JsonDocument = string | number | boolean | null | JsonDocument[] | { [key: string]: JsonDocument };

function parseJson(value: string, stderr = ''): JsonDocument {
  try { return JSON.parse(value) as JsonDocument; }
  catch { throw new ResearchProcessError('research_json_invalid', value, stderr); }
}

/**
 * Vale 的配置/用法错误信封：一个 `{Line, Path, Text, Code, Span}` 对象，而不是
 * `{ "<file>": [alert, …] }`。区分它和「一个字都没报」是必要的——两者都是合法的 JSON。
 */
function isProseErrorEnvelope(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && typeof (value as Record<string, unknown>).Code === 'string';
}

function isPackagedModelPath(path: string): boolean {
  return path === 'models' || path.startsWith('models/');
}
