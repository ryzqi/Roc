import { z } from 'zod';
import {ovisModelIdentitySchema, ovisParserVersion, ovisRuntimeSchema} from './research-ovis';
import { researchLatexDiagnosticSchema, researchTemplateCompileRequestSchema } from './research';
import {researchBlockReadingSchema} from './research-document-reading';
import {paperStructureSchema} from './research-paper-structure';
import {paperTableSchema, assertPaperTableBlock} from './research-paper-table';
import {paperEquationSchema, assertPaperEquationBlock} from './research-paper-equation';
import {paperVisualSchema, assertPaperVisualBlock, assertPaperVisualEvidence} from './research-paper-visual';
import {paperParseQualitySchema} from './research-paper-quality';
import {researchPageLocationSchema} from './research-page-location';

export const researchToolchainStatusSchema = z.object({
  available: z.boolean(),
  // 开放记录：工具集增加时（例如 vale）无需再动这张 schema，键集由 lock 的 architectures 决定。
  versions: z.record(z.string(), z.string()).nullable(),
  error: z.string().nullable()
}).strict();

export const researchModelPacks = ['compact', 'complete'] as const;
export type ResearchModelPack = (typeof researchModelPacks)[number];
export const researchModelKinds = ['onnx', 'dictionary', 'mlx'] as const;

export const researchModelStates = ['missing', 'downloading', 'downloading_runtime', 'creating_runtime', 'installing_wheels', 'verifying', 'importing', 'ready', 'incompatible', 'failed'] as const;

export const researchModelPackStatusSchema = z.object({
  pack: z.enum(researchModelPacks),
  ready: z.boolean(),
  bytes: z.number().int().nonnegative(),
  installedBytes: z.number().int().nonnegative(),
  state: z.enum(researchModelStates),
  error: z.string().nullable(),
  models: z.array(z.string())
}).strict();

export const researchModelJobSchema = z.object({
  pack: z.enum(researchModelPacks),
  phase: z.enum(['downloading', 'downloading_runtime', 'creating_runtime', 'installing_wheels', 'verifying', 'importing']),
  bytesDone: z.number().int().nonnegative(),
  bytesTotal: z.number().int().nonnegative(),
  startedAt: z.string()
}).strict();

export const researchModelsStatusSchema = z.object({
  ready: z.boolean(),
  downloading: z.boolean(),
  error: z.string().nullable(),
  selectedPack: z.enum(researchModelPacks),
  job: researchModelJobSchema.nullable(),
  packs: z.array(researchModelPackStatusSchema),
  models: z.array(z.object({
    id: z.string(),
    name: z.string(),
    kind: z.enum(researchModelKinds),
    ready: z.boolean(),
    bytes: z.number().int().nonnegative(),
    error: z.string().nullable()
  }).strict())
}).strict();

export const researchModelsSelectRequestSchema = z.object({ pack: z.enum(researchModelPacks) }).strict();
export const researchModelsDownloadRequestSchema = z.object({ pack: z.enum(researchModelPacks) }).strict();
export const researchModelsImportRequestSchema = z.object({
  directory: z.string().min(1).max(4000),
  pack: z.literal('compact')
}).strict();
export const researchModelsRemoveRequestSchema = z.object({ pack: z.enum(researchModelPacks) }).strict();

export const workspaceLatexCompileRequestSchema = z.object({
  projectId: z.string().min(1), entryPath: z.string().min(1).max(1000), requestId: z.uuid()
}).strict();
export const workspaceLatexCancelRequestSchema = workspaceLatexCompileRequestSchema.pick({ projectId: true, requestId: true });
export const workspaceLatexCompileResultSchema = z.object({
  requestId: z.uuid(), entryPath: z.string(), status: z.enum(['ready', 'failed', 'cancelled']),
  outputPath: z.string().nullable(), pdfHash: z.string().nullable(), diagnostics: z.array(researchLatexDiagnosticSchema)
}).strict();
export const workspaceLatexExportRequestSchema = z.object({
  projectId: z.string().min(1), outputPath: z.string().min(1), pdfHash: z.string().regex(/^[a-f0-9]{64}$/u)
}).strict();
export const workspaceLatexExportResultSchema = z.object({ path: z.string().nullable() }).strict();
export const workspaceLatexCancelResultSchema = z.object({ requested: z.boolean() }).strict();
export type WorkspaceLatexCompileRequest = z.infer<typeof workspaceLatexCompileRequestSchema>;
export type WorkspaceLatexCompileResult = z.infer<typeof workspaceLatexCompileResultSchema>;
export type WorkspaceLatexExportRequest = z.infer<typeof workspaceLatexExportRequestSchema>;

export const researchTemplateListRequestSchema = z.object({ projectId: z.string().min(1) }).strict();
export const researchTemplateFileSchema = z.object({
  path: z.string(), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/u), editable: z.boolean()
}).strict();
export const researchTemplateFileContentSchema = researchTemplateFileSchema.extend({ content: z.string() }).strict();
export const researchTemplateFileRequestSchema = researchTemplateCompileRequestSchema.extend({ path: z.string().min(1).max(1000) }).strict();
export const researchTemplateFileSaveRequestSchema = researchTemplateFileRequestSchema.extend({
  content: z.string().max(1024 * 1024), expectedHash: z.string().regex(/^[a-f0-9]{64}$/u).nullable()
}).strict();
export const researchTemplateEntryRequestSchema = researchTemplateCompileRequestSchema.extend({
  entryPath: z.string().min(1).max(1000), expectedRevision: z.number().int().positive()
}).strict();
export const researchTemplatePreviewRequestSchema = researchTemplateCompileRequestSchema.extend({
  pdfHash: z.string().regex(/^[a-f0-9]{64}$/u)
}).strict();

const hash = z.string().regex(/^[a-f0-9]{64}$/u);

export const researchDocumentLimits = {
  maxBlocks: 100_000,
  maxAssets: 5_000,
  maxAssetBytes: 64 * 1024 * 1024,
  maxTotalAssetBytes: 512 * 1024 * 1024,
  maxArtifactBytes: 128 * 1024 * 1024
} as const;

export const researchParseContractVersion = 6;
/** Increment when text, locations or indexed scientific objects change; retain immutable prior parses. */
export const researchDerivationGenerationVersion = 12;
export const researchParserVersion = 'roc-research-parser/12' as const;

/** Stable index identity tracks derivation semantics, not the artifact contract version. */
export function researchParserIdentityPayload(modelManifest: string) {
  return {
    engine: 'paddleocr.js' as const,
    contractVersion: researchDerivationGenerationVersion,
    parserVersion: researchParserVersion,
    modelManifest
  };
}

export const researchParseTiers = researchModelPacks;
export const researchParseOptionsSchema = z.object({
  tier: z.enum(researchParseTiers),
  device: z.enum(['coreml', 'cpu']),
  pageRange: z.string().max(64)
}).strict();
export type ResearchParseOptions = z.infer<typeof researchParseOptionsSchema>;
export type ResearchParseTier = (typeof researchParseTiers)[number];

export const researchParsedBlockSchema = z.object({
  id: z.string(), kind: z.enum(['heading', 'paragraph', 'table', 'figure', 'formula']), label: z.string(), text: z.string(),
  locator: z.string(), imagePath: z.string().nullable(), reading: researchBlockReadingSchema.optional(),
  table: paperTableSchema.optional(),
  equation: paperEquationSchema.optional(),
  visual: paperVisualSchema.optional(),
  locations: z.array(researchPageLocationSchema)
}).strict();
export const researchParsedBlocksSchema = z.array(researchParsedBlockSchema).max(researchDocumentLimits.maxBlocks).superRefine((blocks, context) => {
  for (const block of blocks) try {assertPaperTableBlock(block); assertPaperEquationBlock(block); assertPaperVisualBlock(block);}
  catch (error) {context.addIssue({code: 'custom', message: (error as Error).message});}
  try {assertPaperVisualEvidence(blocks);}
  catch (error) {context.addIssue({code: 'custom', message: (error as Error).message});}
});

/** Native-text page-image availability is explicit in `assets`. */
export const researchPaddleParsedDocumentSchema = z.object({
  contractVersion: z.literal(researchParseContractVersion),
  engine: z.literal('paddleocr.js'),
  engineVersion: z.string(),
  parserVersion: z.string(),
  parserFingerprint: hash,
  modelManifest: z.union([hash, z.literal('')]),
  runtime: z.record(z.string(), z.string()),
  tier: z.enum(researchParseTiers),
  tableCaptureDigest: hash.optional(),
  parseMode: z.enum(['ocr', 'native-text', 'mixed', 'html']),
  device: z.enum(['coreml', 'cpu']),
  sourceHash: hash,
  pageCount: z.number().int().nonnegative(),
  content: z.string(),
  structure: paperStructureSchema.optional(),
  quality: paperParseQualitySchema.optional(),
  blocks: researchParsedBlocksSchema,
  assets: z.array(z.object({ path: z.string(), kind: z.enum(['page', 'figure', 'table']), page: z.number().int().positive().nullable() }).strict())
    .max(researchDocumentLimits.maxAssets),
  artifacts: z.object({ middleJson: z.string(), markdown: z.string(), structuredContent: z.string() }).strict(),
  warnings: z.array(z.string())
}).strict();

export const researchOvisParsedDocumentSchema = researchPaddleParsedDocumentSchema.extend({
  engine: z.literal('ovisocr3-mlx'), engineVersion: ovisRuntimeSchema.shape['mlx-vlm'], parserVersion: z.literal(ovisParserVersion),
  modelManifest: hash, modelIdentity: ovisModelIdentitySchema, runtime: ovisRuntimeSchema,
  tier: z.literal('complete'), parseMode: z.literal('ocr'), device: z.literal('metal'),
  sourceCapture: z.object({path: z.literal('manifest.json'), sha256: hash}).strict(),
  structure: paperStructureSchema, quality: paperParseQualitySchema
}).strict();
export const researchParsedDocumentSchema = z.discriminatedUnion('engine', [
  researchPaddleParsedDocumentSchema, researchOvisParsedDocumentSchema
]).refine(value => value.engine !== 'ovisocr3-mlx' || value.modelManifest === value.modelIdentity.installationReceiptSha256,
  'research_ovis_model_identity_mismatch');

export const researchRenderedPdfSchema = z.object({
  path: z.string(), page: z.number().int().positive(), pageCount: z.number().int().positive(),
  width: z.number().int().positive(), height: z.number().int().positive(), text: z.string(),
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/u)
}).strict();
