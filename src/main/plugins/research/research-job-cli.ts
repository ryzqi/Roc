import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { extractResearchTemplate } from './template-archive';
import { normalizeResearchBibliography, readResearchBibliography, writeResearchBibliography } from './bibliography';
import { renderResearchPdf } from './pdf-render';
import { ResearchProcessError } from './process-runner';
import { summarizeOcrCleanupErrors, summarizeOcrOperationErrors } from './ocr-session-scope';
import type { ResearchModelFiles } from './model-store';
import { researchParseOptionsSchema } from '../../../shared/schemas/research-production';
import { researchFigureRenderJobSchema } from '../../../shared/schemas/research-figures';
import {processingTraceContextSchema, ResearchProcessingTrace, processingTraceWirePrefix} from './processing-trace';
import {ovisStageInputSchema, ovisFinishInputSchema} from './ovis-stage-request';
import {createDocumentResultReceipt} from './document-result-receipt';
import {documentPublicationInputSchema} from './document-publication-transfer';

const absolutePath = z.string().min(1).max(4096).refine(isAbsolute);
const baseRequest = z.object({
  projectRoot: absolutePath,
  sourcePath: absolutePath,
  outputDir: absolutePath
});
const modelFilesSchema = z.object({
  detection: absolutePath,
  recognition: absolutePath,
  dictionary: absolutePath,
  layout: absolutePath,
  table: absolutePath
}).strict();

const jobRequestSchema = z.discriminatedUnion('operation', [
  baseRequest.extend({...documentPublicationInputSchema.shape, operation: z.literal('collect_document_publication')}).strict(),
  baseRequest.extend({operation: z.literal('inspect_document_metadata'), expectedSourceHash: z.string().regex(/^[a-f0-9]{64}$/u)}).strict(),
  baseRequest.extend({...ovisStageInputSchema.shape, operation: z.literal('prepare_ovis_source'),
    traceContext: processingTraceContextSchema.optional()}).strict(),
  baseRequest.extend({...ovisFinishInputSchema.shape, operation: z.literal('finish_ovis_source'),
    traceContext: processingTraceContextSchema.optional()}).strict(),
  baseRequest.extend({ operation: z.literal('extract_template') }).strict(),
  baseRequest.extend({ operation: z.literal('render_pdf'), page: z.number().int().positive(), scale: z.number().min(0.5).max(4) }).strict(),
  baseRequest.extend({ operation: z.literal('read_bibliography'), format: z.enum(['bibtex', 'biblatex', 'csl-json']) }).strict(),
  baseRequest.extend({ operation: z.literal('normalize_bibliography') }).strict(),
  baseRequest.extend({ operation: z.literal('write_bibliography'), format: z.enum(['bibtex', 'biblatex', 'csl-json']) }).strict(),
  baseRequest.extend({
    operation: z.literal('parse_document'),
    options: researchParseOptionsSchema,
    modelFiles: modelFilesSchema.nullable(),
    modelManifest: z.union([z.string().regex(/^[a-f0-9]{64}$/u), z.literal('')]),
    expectedSourceHash: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
    traceContext: processingTraceContextSchema.optional()
  }).strict(),
  researchFigureRenderJobSchema
]);
type JobRequest = z.infer<typeof jobRequestSchema>;

async function readRequest(): Promise<JobRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.byteLength;
    if (size > 16 * 1024 * 1024) throw new ResearchProcessError('research_request_too_large');
    chunks.push(chunk as Buffer);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new ResearchProcessError('research_json_invalid');
  }
  const request = jobRequestSchema.safeParse(value);
  if (!request.success) throw new ResearchProcessError('research_request_invalid');
  return request.data;
}

async function execute(request: JobRequest, signal: AbortSignal): Promise<unknown> {
  switch (request.operation) {
    case 'collect_document_publication': {
      const {collectDocumentPublication} = await import('./document-publication-worker');
      const {operation: _operation, sourcePath: _sourcePath, ...input} = request;
      return collectDocumentPublication({...input, signal});
    }
    case 'inspect_document_metadata': {
      const {inspectDocumentMetadata} = await import('./document-import-worker');
      return inspectDocumentMetadata({...request, signal});
    }
    case 'prepare_ovis_source':
    case 'finish_ovis_source': {
      const {prepareOvisStage, finishOvisStage} = await import('./ovis-stage-worker');
      const stage = {signal, timeoutMs: 600_000,
        ...(request.traceContext ? {trace: new ResearchProcessingTrace(request.traceContext, event => {
          process.stderr.write(`${processingTraceWirePrefix}${JSON.stringify(event)}\n`);
        })} : {})};
      if (request.operation === 'prepare_ovis_source') return prepareOvisStage({...request, ...stage});
      return createDocumentResultReceipt(request.outputDir, await finishOvisStage({...request, ...stage}), signal);
    }
    case 'extract_template':
      return await extractResearchTemplate({ ...request, signal });
    case 'render_pdf':
      return await renderResearchPdf({ ...request, signal });
    case 'read_bibliography':
      return await readResearchBibliography({ ...request, signal });
    case 'normalize_bibliography':
      return await normalizeResearchBibliography({ ...request, signal });
    case 'write_bibliography':
      return await writeResearchBibliography({ ...request, signal });
    case 'parse_document': {
      const { parseResearchDocument } = await import('./document-parser');
      const parserInput: {
        projectRoot: string;
        sourcePath: string;
        outputDir: string;
        options: z.infer<typeof researchParseOptionsSchema>;
        modelFiles: ResearchModelFiles | null;
        modelManifest: string;
        expectedSourceHash?: string;
        signal: AbortSignal;
        timeoutMs: number;
        trace?: ResearchProcessingTrace;
      } = { ...request, signal, timeoutMs: 600_000,
        ...(request.traceContext ? {trace: new ResearchProcessingTrace(request.traceContext, event => {
          process.stderr.write(`${processingTraceWirePrefix}${JSON.stringify(event)}\n`);
        })} : {}) };
      return await createDocumentResultReceipt(request.outputDir, await parseResearchDocument(parserInput), signal);
    }
    case 'render_figure': {
      const { renderResearchFigure } = await import('./figure-renderer');
      return await renderResearchFigure(request, signal);
    }
    default:
      throw new ResearchProcessError('research_operation_unsupported');
  }
}

export async function runResearchJobCli(): Promise<number> {
  const controller = new AbortController();
  const abort = (): void => controller.abort(new ResearchProcessError('research_cancelled'));
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  try {
    const result = await execute(await readRequest(), controller.signal);
    process.stdout.write(`${JSON.stringify({ ok: true, result })}\n`);
    return 0;
  } catch (error) {
    let code = 'research_runtime_failed';
    if (error instanceof ResearchProcessError) code = error.code;
    else if (error instanceof Error && 'code' in error && typeof error.code === 'string') code = error.code;
    else if (error instanceof Error && error.message.startsWith('research_')) code = error.message;
    process.stderr.write(error instanceof Error ? `${error.stack ?? error.message}\n` : `${String(error)}\n`);
    const cleanupErrors = summarizeOcrCleanupErrors(error);
    if (cleanupErrors.length > 0) {
      process.stderr.write(`research_ocr_cleanup_errors:${JSON.stringify(cleanupErrors)}\n`);
    }
    const operationErrors = summarizeOcrOperationErrors(error);
    if (operationErrors.length > 0) {
      process.stderr.write(`research_ocr_post_abort_errors:${JSON.stringify(operationErrors)}\n`);
    }
    const outputCleanupErrors = summarizeErrorProperty(error, 'outputCleanupErrors');
    if (outputCleanupErrors.length > 0) {
      process.stderr.write(`research_job_output_cleanup_errors:${JSON.stringify(outputCleanupErrors)}\n`);
    }
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, type: error instanceof Error ? error.constructor.name : 'Error' } })}\n`);
    return 1;
  } finally {
    process.removeListener('SIGTERM', abort);
    process.removeListener('SIGINT', abort);
  }
}

function summarizeErrorProperty(error: unknown, property: string): string[] {
  if (!(error instanceof Error)) return [];
  const values = (error as Error & Record<string, unknown[]>)[property];
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    if (value instanceof AggregateError) return value.errors.map(summarizeErrorValue);
    return [summarizeErrorValue(value)];
  }).slice(0, 20);
}

function summarizeErrorValue(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.slice(0, 1000);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await runResearchJobCli();
}
