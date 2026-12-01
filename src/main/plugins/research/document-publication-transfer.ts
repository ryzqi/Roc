import {constants} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {isAbsolute, join, relative} from 'node:path';
import {setImmediate as yieldTurn} from 'node:timers/promises';
import {z} from 'zod';
import {researchDocumentLimits, researchPaddleParsedDocumentSchema, researchOvisParsedDocumentSchema} from '../../../shared/schemas/research-production';
import {researchDocumentAssetSchema, researchDocumentBlockSchema} from '../../../shared/schemas/research-documents';
import {researchDocumentCoordinateFrameSchema} from '../../../shared/schemas/research-document-coordinates';
import {paperSectionSchema, paperBlockSemanticSchema} from '../../../shared/schemas/research-paper-structure';
import {pageParseQualitySchema} from '../../../shared/schemas/research-paper-quality';
import {researchBlockReadingSchema} from '../../../shared/schemas/research-document-reading';
import {researchPageLocationSchema} from '../../../shared/schemas/research-page-location';
import {paperTableSchema, paperTableLimits} from '../../../shared/schemas/research-paper-table';
import {paperEquationSchema, equationEvidenceSchema} from '../../../shared/schemas/research-paper-equation';
import {paperVisualSchema} from '../../../shared/schemas/research-paper-visual';
import {documentResultReceiptSchema, type DocumentResultReceipt} from './document-result-receipt';
import {researchPath, researchRelativePath} from './research-files';
import type {CollectedDocumentContent} from './document-files';

/** Transient transport limits; no stored content/schema version changes. */
export const documentPublicationLimits = {
  maxRecordBytes: 64 * 1024, stringChunkChars: 8 * 1024,
  maxBytes: 4 * researchDocumentLimits.maxArtifactBytes,
  maxStringChars: researchDocumentLimits.maxArtifactBytes,
  maxDepth: 64, maxNodes: 4_000_000, maxRecords: 12_000_000,
  maxContainerEntries: 100_000, maxKeyChars: 1024
} as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const identitySchema = z.object({dev: z.number().int().nonnegative(), ino: z.number().int().positive()}).strict();
const bindingSchema = z.object({requestId: z.uuid(), sourceHash: digest, parserFingerprint: digest,
  parsedArtifactHash: digest}).strict();
export const documentPublicationReceiptSchema = bindingSchema.extend({
  protocolVersion: z.literal(1), outputIdentity: identitySchema,
  artifact: z.object({path: z.literal('document-publication.ndjson'), sha256: digest,
    bytes: z.number().int().positive().max(documentPublicationLimits.maxBytes)}).strict(),
  records: z.number().int().positive().max(documentPublicationLimits.maxRecords)
}).strict();
export type DocumentPublicationReceipt = z.infer<typeof documentPublicationReceiptSchema>;
export type DocumentPublicationExpectation = {projectRoot: string; parseOutputDir: string;
  parseReceipt: DocumentResultReceipt; expectedSourceHash: string; requestId: string};
const absolutePath = z.string().min(1).max(4096).refine(isAbsolute);
export const documentPublicationInputSchema = z.object({
  projectRoot: absolutePath, parseOutputDir: absolutePath, outputDir: absolutePath,
  parseReceipt: documentResultReceiptSchema, expectedSourceHash: digest, requestId: z.uuid()
}).strict();

const sequence = z.number().int().nonnegative().max(documentPublicationLimits.maxRecords);
const recordSchema = z.discriminatedUnion('type', [
  bindingSchema.extend({seq: sequence, type: z.literal('header'), protocolVersion: z.literal(1)}).strict(),
  z.object({seq: sequence, type: z.enum(['object', 'array', 'string', 'end', 'eof'])}).strict(),
  z.object({seq: sequence, type: z.literal('key'), value: z.string().max(documentPublicationLimits.maxKeyChars)}).strict(),
  z.object({seq: sequence, type: z.literal('chunk'), value: z.string().min(1).max(documentPublicationLimits.stringChunkChars)}).strict(),
  z.object({seq: sequence, type: z.literal('value'), value: z.union([z.null(), z.boolean(), z.number().finite()])}).strict()
]);
type WireRecord = z.infer<typeof recordSchema>;
type TreeRecord = {type: 'object' | 'array' | 'string' | 'end'} | {type: 'key' | 'chunk'; value: string} |
  {type: 'value'; value: null | boolean | number};
type JsonValue = null | boolean | number | string | JsonValue[] | {[key: string]: JsonValue};
function fail(suffix = 'invalid'): never {throw new Error(`research_document_publication_${suffix}`);}
const safeKey = (key: string): boolean => key.length <= documentPublicationLimits.maxKeyChars &&
  !['__proto__', 'constructor', 'prototype'].includes(key);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function record(value: unknown, required: readonly string[], optional: readonly string[] = []): asserts value is Record<string, unknown> {
  if (!object(value) || required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('fields_invalid');
}
function list(value: unknown, maximum: number): asserts value is unknown[] {
  if (!Array.isArray(value) || value.length > maximum) fail('fields_invalid');
}
function path(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length > 4096) fail('path_invalid');
  researchRelativePath(value);
}
function scheduler(signal: AbortSignal) {
  let count = 0, started = performance.now();
  return async (): Promise<void> => {
    signal.throwIfAborted();
    if (++count >= 128 || performance.now() - started >= 8) {
      await yieldTurn(); signal.throwIfAborted(); count = 0; started = performance.now();
    }
  };
}

async function directoryIdentity(directory: string) {
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) fail('directory_invalid');
  return {dev: info.dev, ino: info.ino};
}
function sameIdentity(left: {dev: number; ino: number}, right: {dev: number; ino: number}): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}
export async function validateDocumentPublicationPaths(outputDir: string, expected: DocumentPublicationExpectation) {
  if (![outputDir, expected.projectRoot, expected.parseOutputDir].every(isAbsolute)) fail('path_invalid');
  const root = await realpath(expected.projectRoot);
  const output = await researchPath(root, researchRelativePath(relative(root, outputDir)));
  const parsed = await researchPath(root, researchRelativePath(relative(root, expected.parseOutputDir)));
  if (output === parsed || output.startsWith(`${parsed}/`) || parsed.startsWith(`${output}/`)) fail('directory_overlap');
  const parseReceipt = documentResultReceiptSchema.parse(expected.parseReceipt);
  if (parseReceipt.sourceHash !== expected.expectedSourceHash ||
      !sameIdentity(await directoryIdentity(parsed), parseReceipt.outputIdentity)) fail('binding_invalid');
  return {root, output, parsed, outputIdentity: await directoryIdentity(output), parseReceipt};
}

/** Keep a surrogate pair in one chunk so incremental JSON hashing matches JSON.stringify. */
function* chunks(value: string): Generator<string> {
  for (let start = 0; start < value.length;) {
    let end = Math.min(value.length, start + documentPublicationLimits.stringChunkChars);
    if (end < value.length && /[\ud800-\udbff]/u.test(value[end - 1]) && /[\udc00-\udfff]/u.test(value[end])) end--;
    yield value.slice(start, end); start = end;
  }
}
function* treeRecords(value: unknown, depth = 0): Generator<TreeRecord> {
  if (depth > documentPublicationLimits.maxDepth) fail('depth_limit');
  if (typeof value === 'string') {
    if (value.length > documentPublicationLimits.maxStringChars) fail('string_limit');
    yield {type: 'string'};
    for (const part of chunks(value)) yield {type: 'chunk', value: part};
    yield {type: 'end'};
  } else if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) {
    yield {type: 'value', value};
  } else if (Array.isArray(value)) {
    if (value.length > documentPublicationLimits.maxContainerEntries) fail('node_limit');
    yield {type: 'array'};
    for (const item of value) yield* treeRecords(item, depth + 1);
    yield {type: 'end'};
  } else if (object(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length > documentPublicationLimits.maxContainerEntries) fail('node_limit');
    yield {type: 'object'};
    for (const [key, item] of entries) {
      if (!safeKey(key)) fail('key_invalid');
      yield {type: 'key', value: key}; yield* treeRecords(item, depth + 1);
    }
    yield {type: 'end'};
  } else fail();
}

/** Worker-only writer: callers must finish strict domain and raw-evidence validation first. */
export async function writeDocumentPublication(outputDir: string, value: CollectedDocumentContent,
  expected: DocumentPublicationExpectation, signal = new AbortController().signal): Promise<DocumentPublicationReceipt> {
  signal.throwIfAborted();
  const validated = await validateDocumentPublicationPaths(outputDir, expected);
  const binding = bindingSchema.parse({requestId: expected.requestId, sourceHash: expected.expectedSourceHash,
    parserFingerprint: validated.parseReceipt.parserFingerprint, parsedArtifactHash: validated.parseReceipt.artifact.sha256});
  const target = join(validated.output, 'document-publication.ndjson');
  const file = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const hash = createHash('sha256'), pending: Buffer[] = [];
  let bytes = 0, records = 0, nodes = 0, buffered = 0;
  const next = scheduler(signal);
  const flush = async (): Promise<void> => {
    if (!buffered) return;
    await file.writeFile(Buffer.concat(pending, buffered)); pending.length = 0; buffered = 0;
  };
  type WithoutSequence<T> = T extends {seq: number} ? Omit<T, 'seq'> : never;
  const emit = async (item: WithoutSequence<WireRecord> | TreeRecord): Promise<void> => {
    if (++records > documentPublicationLimits.maxRecords) fail('record_limit');
    const encoded = Buffer.from(JSON.stringify({seq: records - 1, ...item}) + '\n');
    if (encoded.length > documentPublicationLimits.maxRecordBytes) fail('record_limit');
    bytes += encoded.length;
    if (bytes > documentPublicationLimits.maxBytes) fail('byte_limit');
    hash.update(encoded); pending.push(encoded); buffered += encoded.length;
    if (buffered >= documentPublicationLimits.maxRecordBytes) await flush();
    await next();
  };
  try {
    await emit({type: 'header', protocolVersion: 1, ...binding});
    for (const item of treeRecords(value)) {
      if (['object', 'array', 'string', 'value'].includes(item.type) && ++nodes > documentPublicationLimits.maxNodes) fail('node_limit');
      await emit(item);
    }
    await emit({type: 'eof'}); await flush(); await file.sync();
    if (!sameIdentity(await directoryIdentity(outputDir), validated.outputIdentity) || await realpath(outputDir) !== validated.output) {
      fail('directory_changed');
    }
    signal.throwIfAborted();
    return documentPublicationReceiptSchema.parse({protocolVersion: 1, ...binding, outputIdentity: validated.outputIdentity,
      artifact: {path: 'document-publication.ndjson', sha256: hash.digest('hex'), bytes}, records});
  } finally {await file.close();}
}

type Frame = {kind: 'object'; value: {[key: string]: JsonValue}; key: string | null; seen: Set<string>;
  lastIndex: number; stringKeySeen: boolean} |
  {kind: 'array'; value: JsonValue[]} | {kind: 'string'; value: string};
class TreeReader {
  private readonly stack: Frame[] = [];
  private root: JsonValue | undefined;
  private nodes = 0;
  private readonly contentDigest = createHash('sha256');
  private readonly encoded: Array<{kind: 'object' | 'array' | 'string'; count: number; highSurrogate: boolean}> = [];
  private hashing = false;
  contentHash: string | null = null;
  ended = false;

  accept(item: WireRecord): void {
    if (this.ended || item.type === 'header') fail('record_invalid');
    this.hashContentRecord(item);
    const top = this.stack.at(-1);
    if (item.type === 'eof') {
      if (this.stack.length || this.root === undefined) fail('incomplete');
      this.ended = true; return;
    }
    if (item.type === 'key') {
      if (top?.kind !== 'object' || top.key !== null || !safeKey(item.value) || top.seen.has(item.value)) fail('key_invalid');
      // JSON.stringify enumerates array-index keys first, in ascending numeric order.
      // Requiring that order keeps the streamed hash equal to the assembled object's hash.
      const index = Number(item.value);
      if (Number.isInteger(index) && index >= 0 && index < 0xffff_ffff && String(index) === item.value) {
        if (top.stringKeySeen || index <= top.lastIndex) fail('key_order_invalid');
        top.lastIndex = index;
      } else top.stringKeySeen = true;
      top.seen.add(item.value); top.key = item.value;
      if (top.seen.size > documentPublicationLimits.maxContainerEntries) fail('node_limit');
      return;
    }
    if (item.type === 'chunk') {
      if (top?.kind !== 'string' || top.value.length + item.value.length > documentPublicationLimits.maxStringChars) fail('string_limit');
      // V8 can retain a bounded-chunk rope; no final whole-string join/JSON parse is needed.
      top.value += item.value; return;
    }
    if (item.type === 'end') {
      if (!top || top.kind === 'object' && top.key !== null) fail('record_invalid');
      this.stack.pop(); this.append(top.value); return;
    }
    if (++this.nodes > documentPublicationLimits.maxNodes) fail('node_limit');
    if (item.type === 'value') {this.append(item.value); return;}
    if (top?.kind === 'string' || top?.kind === 'object' && top.key === null || !top && this.root !== undefined) fail('record_invalid');
    if (this.stack.length >= documentPublicationLimits.maxDepth) fail('depth_limit');
    if (item.type === 'object') this.stack.push({kind: 'object', value: {}, key: null, seen: new Set(), lastIndex: -1, stringKeySeen: false});
    else if (item.type === 'array') this.stack.push({kind: 'array', value: []});
    else this.stack.push({kind: 'string', value: ''});
  }
  private append(value: JsonValue): void {
    const parent = this.stack.at(-1);
    if (!parent) {
      if (this.root !== undefined) fail('record_invalid');
      this.root = value;
    } else if (parent.kind === 'array') {
      if (parent.value.length >= documentPublicationLimits.maxContainerEntries) fail('node_limit');
      parent.value.push(value);
    } else if (parent.kind === 'object' && parent.key !== null) {
      Object.defineProperty(parent.value, parent.key, {value, enumerable: true, configurable: true, writable: true});
      parent.key = null;
    } else fail('record_invalid');
  }
  result(): unknown {
    if (!this.ended) fail('incomplete');
    return this.root;
  }
  /** Recreate the existing JSON hash directly from small wire records, never flatten a completed string. */
  private hashContentRecord(item: WireRecord): void {
    const root = this.stack[0], parent = this.stack[1];
    if (!this.hashing && this.contentHash === null && item.type === 'object' && this.stack.length === 2 &&
        root.kind === 'object' && root.key === 'data' && parent.kind === 'object' && parent.key === 'content') this.hashing = true;
    if (!this.hashing) return;
    const top = this.encoded.at(-1), hash = this.contentDigest;
    if (item.type === 'key') {
      if (top?.kind !== 'object') fail('record_invalid');
      if (top.count++) hash.update(',');
      hash.update(JSON.stringify(item.value)); hash.update(':'); return;
    }
    if (item.type === 'chunk') {
      if (top?.kind !== 'string' || top.highSurrogate && /[\udc00-\udfff]/u.test(item.value[0])) fail('string_chunk_invalid');
      hash.update(JSON.stringify(item.value).slice(1, -1));
      top.highSurrogate = /[\ud800-\udbff]/u.test(item.value.at(-1)!); return;
    }
    if (item.type === 'end') {
      if (!top) fail('record_invalid');
      hash.update(top.kind === 'object' ? '}' : top.kind === 'array' ? ']' : '"'); this.encoded.pop();
      if (!this.encoded.length) {this.contentHash = hash.digest('hex'); this.hashing = false;}
      return;
    }
    if (top?.kind === 'array' && top.count++) hash.update(',');
    if (item.type === 'value') {hash.update(JSON.stringify(item.value)); return;}
    if (item.type !== 'object' && item.type !== 'array' && item.type !== 'string') fail('record_invalid');
    hash.update(item.type === 'object' ? '{' : item.type === 'array' ? '[' : '"');
    this.encoded.push({kind: item.type, count: 0, highSurrogate: false});
  }
}

const omitted = {content: true, blocks: true, assets: true, runtime: true, structure: true, quality: true, warnings: true} as const;
const contentHeader = z.discriminatedUnion('engine', [researchPaddleParsedDocumentSchema.omit(omitted), researchOvisParsedDocumentSchema.omit(omitted)]);
const blockHeader = researchDocumentBlockSchema.omit({locations: true, reading: true, table: true, equation: true, visual: true});

type NextTurn = () => Promise<void>;
/** Reuse every original scalar/leaf schema, while large arrays are checked one element at a time. */
async function shapeFields(value: unknown, shape: Record<string, z.ZodType>, arrays: readonly string[], next: NextTurn) {
  record(value, Object.keys(shape));
  for (const [key, schema] of Object.entries(shape)) {
    if (!arrays.includes(key)) schema.parse(value[key]);
    await next();
  }
  return value;
}
async function shapeArray(value: unknown, maximum: number, schema: z.ZodType, next: NextTurn): Promise<void> {
  list(value, maximum);
  for (const item of value) {schema.parse(item); await next();}
}
async function evidenceShape(value: unknown, next: NextTurn): Promise<void> {
  const evidence = await shapeFields(value, equationEvidenceSchema.shape, ['locations'], next);
  await shapeArray(evidence.locations, documentPublicationLimits.maxContainerEntries, researchPageLocationSchema, next);
  const span = evidence.textSpan as {start: number; end: number};
  if (span.end - span.start !== (evidence.text as string).length) fail('fields_invalid');
}
async function linkedEvidenceShape(value: unknown, shape: Record<string, z.ZodType>, next: NextTurn,
  extraArrays: readonly string[] = []) {
  const link = await shapeFields(value, shape, ['evidence', ...extraArrays], next);
  await evidenceShape(link.evidence, next);
  return link;
}
async function scientificShapes(table: unknown, equation: unknown, visual: unknown, next: NextTurn): Promise<void> {
  if (table !== undefined) {
    const value = await shapeFields(table, paperTableSchema.shape, ['columns', 'rows', 'footnotes', 'warnings'], next);
    list(value.columns, paperTableLimits.maxAxis); list(value.rows, paperTableLimits.maxAxis);
    for (const column of value.columns) {
      const item = await shapeFields(column, paperTableSchema.shape.columns.element.shape, ['headerCellIds'], next);
      await shapeArray(item.headerCellIds, paperTableLimits.maxCells, paperTableSchema.shape.columns.element.shape.headerCellIds.element, next);
    }
    let cells = 0;
    for (const row of value.rows) {
      const item = await shapeFields(row, paperTableSchema.shape.rows.element.shape, ['cells'], next);
      list(item.cells, paperTableLimits.maxCells); cells += item.cells.length;
      if (cells > paperTableLimits.maxCells) fail('node_limit');
      await shapeArray(item.cells, paperTableLimits.maxCells, paperTableSchema.shape.rows.element.shape.cells.element, next);
    }
    await shapeArray(value.footnotes, paperTableLimits.maxAxis, paperTableSchema.shape.footnotes.element, next);
    await shapeArray(value.warnings, 100, paperTableSchema.shape.warnings.element, next);
  }
  if (equation !== undefined) {
    const value = await shapeFields(equation, paperEquationSchema.shape,
      ['numberEvidence', 'contexts', 'references', 'variables', 'warnings'], next);
    if (value.numberEvidence !== null) {
      if (!object(value.numberEvidence)) fail('fields_invalid');
      const variants = paperEquationSchema.shape.numberEvidence.unwrap().options;
      if (value.numberEvidence.kind === 'latex') variants[0].parse(value.numberEvidence);
      else await linkedEvidenceShape(value.numberEvidence, variants[1].shape, next);
    }
    list(value.contexts, 4); list(value.references, 10_000); list(value.variables, 100);
    for (const evidence of value.contexts) await evidenceShape(evidence, next);
    for (const reference of value.references) await linkedEvidenceShape(reference, paperEquationSchema.shape.references.element.shape, next);
    for (const variable of value.variables) await linkedEvidenceShape(variable, paperEquationSchema.shape.variables.element.shape, next);
    await shapeArray(value.warnings, 100, paperEquationSchema.shape.warnings.element, next);
  }
  if (visual !== undefined) {
    const value = await shapeFields(visual, paperVisualSchema.shape, ['captions', 'references', 'warnings'], next);
    list(value.captions, 100); list(value.references, 10_000);
    for (const caption of value.captions) {
      const item = await linkedEvidenceShape(caption, paperVisualSchema.shape.captions.element.shape, next, ['signals']);
      await shapeArray(item.signals, 8, paperVisualSchema.shape.captions.element.shape.signals.element, next);
    }
    for (const reference of value.references) await linkedEvidenceShape(reference, paperVisualSchema.shape.references.element.shape, next);
    await shapeArray(value.warnings, 100, paperVisualSchema.shape.warnings.element, next);
  }
}

/** Main validates bounded transport, usable field shapes and source/coordinate/asset bindings.
 * The independent collector owns full scientific reconstruction. Repository.complete retains
 * the strict scientific schema and transaction boundary; this is not a substitute validator.
 */
async function validatePublication(value: unknown, expected: DocumentPublicationExpectation, parseHash: string | null,
  signal: AbortSignal): Promise<CollectedDocumentContent> {
  const next = scheduler(signal);
  record(value, ['data', 'coordinates']); record(value.data, ['content', 'outputPath', 'files']);
  const data = value.data, content = data.content;
  if (!object(content)) fail('fields_invalid');
  const {content: text, blocks, assets, runtime, structure, quality, warnings, ...header} = content;
  contentHeader.parse(header);
  if (typeof text !== 'string' || content.sourceHash !== expected.expectedSourceHash ||
      content.parserFingerprint !== expected.parseReceipt.parserFingerprint || content.engine !== expected.parseReceipt.engine) fail('binding_invalid');
  path(data.outputPath);
  if (data.outputPath !== relative(await realpath(expected.projectRoot), await realpath(expected.parseOutputDir))) fail('binding_invalid');
  list(blocks, researchDocumentLimits.maxBlocks); list(assets, researchDocumentLimits.maxAssets);
  list(warnings, documentPublicationLimits.maxContainerEntries);
  for (const warning of warnings) {if (typeof warning !== 'string') fail('fields_invalid'); await next();}
  if (!object(runtime) || !object(data.files)) fail('fields_invalid');
  for (const entry of Object.values(runtime)) {if (typeof entry !== 'string') fail('fields_invalid'); await next();}
  const assetIds = new Set<string>(), assetPaths = new Set<string>(); let assetBytes = 0;
  for (const asset of assets) {
    const item = researchDocumentAssetSchema.parse(asset);
    if (assetIds.has(item.id) || item.page !== null && item.page > Number(content.pageCount)) fail('binding_invalid');
    assetIds.add(item.id);
    const filePath = data.files[item.id]; path(filePath);
    if (assetPaths.has(filePath)) fail('binding_invalid');
    assetPaths.add(filePath); assetBytes += item.size;
    if (assetBytes > researchDocumentLimits.maxTotalAssetBytes) fail('byte_limit');
    await next();
  }
  if (Object.keys(data.files).length !== assetIds.size) fail('binding_invalid');
  const blockIds = new Set<string>(), blockTexts = new Map<string, string>();
  for (const item of blocks) {
    if (!object(item)) fail('fields_invalid');
    const {locations, reading, table, equation, visual, ...fields} = item;
    const block = blockHeader.parse(fields);
    if (block.id.length > 4096 || blockIds.has(block.id) ||
        block.imageAssetId !== null && !assetIds.has(block.imageAssetId)) fail('binding_invalid');
    blockIds.add(block.id); blockTexts.set(block.id, block.text); list(locations, documentPublicationLimits.maxContainerEntries);
    for (const location of locations) {researchPageLocationSchema.parse(location); await next();}
    if (reading !== undefined) researchBlockReadingSchema.parse(reading);
    for (const scientific of [table, equation, visual]) if (scientific !== undefined &&
        (!object(scientific) || scientific.blockId !== block.id || scientific.assetId !== block.imageAssetId)) fail('binding_invalid');
    await scientificShapes(table, equation, visual, next);
    await next();
  }
  if (structure !== undefined) {
    record(structure, ['version', 'ruleVersion', 'sections', 'blocks']);
    if (structure.version !== 1 || typeof structure.ruleVersion !== 'string' || !structure.ruleVersion.length) fail('fields_invalid');
    list(structure.sections, 50_000); list(structure.blocks, 50_000);
    if (structure.blocks.length !== blocks.length) fail('binding_invalid');
    const sections = new Map<string, z.infer<typeof paperSectionSchema>>(), assigned = new Set<string>();
    // Mirror assertPaperStructure incrementally before any consumer follows parent links.
    for (const input of structure.sections) {
      const section = paperSectionSchema.parse(input), text = blockTexts.get(section.blockId);
      const parent = section.parentId === null ? null : sections.get(section.parentId);
      if (text === undefined || sections.has(section.id) || section.end <= section.start || section.end > text.length ||
          section.end - section.start !== section.title.length ||
          section.parentId !== null && (!parent || parent.level >= section.level)) fail('binding_invalid');
      for (let offset = 0; offset < section.title.length; offset += documentPublicationLimits.stringChunkChars) {
        const end = Math.min(section.title.length, offset + documentPublicationLimits.stringChunkChars);
        if (text.slice(section.start + offset, section.start + end) !== section.title.slice(offset, end)) fail('binding_invalid');
        await next();
      }
      sections.set(section.id, section); await next();
    }
    for (const item of structure.blocks) {
      record(item, ['blockId', 'sectionIds', 'semantic']);
      if (typeof item.blockId !== 'string' || !blockIds.has(item.blockId) || assigned.has(item.blockId)) fail('binding_invalid');
      assigned.add(item.blockId);
      list(item.sectionIds, 12);
      let parentId: string | null = null;
      for (const id of item.sectionIds) {
        if (typeof id !== 'string') fail('fields_invalid');
        const section = sections.get(id);
        if (!section || section.parentId !== parentId) fail('binding_invalid');
        parentId = id; await next();
      }
      paperBlockSemanticSchema.parse(item.semantic); await next();
    }
  }
  if (quality !== undefined) {
    record(quality, ['version', 'coverageDefinition', 'pages', 'status', 'failure']);
    if (quality.version !== 'roc-paper-quality/1' || quality.coverageDefinition !== 'clipped-rectangle-union/measured-page-area' ||
        !['good', 'review', 'failed'].includes(String(quality.status)) || quality.failure !== null && typeof quality.failure !== 'string') fail('fields_invalid');
    list(quality.pages, 500);
    for (const page of quality.pages) {pageParseQualitySchema.parse(page); await next();}
  }
  if (value.coordinates !== null) {
    const coordinates = value.coordinates;
    record(coordinates, ['contractVersion', 'sourceHash', 'parseHash', 'artifact', 'pages']);
    record(coordinates.artifact, ['path', 'sha256', 'size']); list(coordinates.pages, 500);
    if (coordinates.contractVersion !== 1 || coordinates.sourceHash !== expected.expectedSourceHash ||
        coordinates.artifact.path !== expected.parseReceipt.artifact.path ||
        coordinates.artifact.sha256 !== expected.parseReceipt.artifact.sha256 ||
        coordinates.artifact.size !== expected.parseReceipt.artifact.bytes ||
        coordinates.parseHash !== parseHash) fail('binding_invalid');
    const frames = new Map<number, z.infer<typeof researchDocumentCoordinateFrameSchema> | null>();
    for (const page of coordinates.pages) {
      record(page, ['page', 'frame']);
      if (!Number.isSafeInteger(page.page) || Number(page.page) < 1 || Number(page.page) > Number(content.pageCount) || frames.has(Number(page.page))) fail('binding_invalid');
      const frame = page.frame === null ? null : researchDocumentCoordinateFrameSchema.parse(page.frame);
      if (frame !== null && frame.page !== page.page || (frame === null) !== (content.parseMode === 'html')) fail('binding_invalid');
      frames.set(Number(page.page), frame); await next();
    }
    for (const item of blocks) {
      const block = item as {locations: Array<{page: number; bbox: [number, number, number, number] | null}>};
      for (const location of block.locations) {
        const frame = frames.get(location.page);
        if (frame === undefined) fail('binding_invalid');
        if (frame && location.bbox) {
          const [x1, y1, x2, y2] = location.bbox;
          if (x1 < 0 || y1 < 0 || x2 > frame.width || y2 > frame.height || x2 <= x1 || y2 <= y1) fail('binding_invalid');
        }
        await next();
      }
    }
  } else if (content.engine === 'ovisocr3-mlx' || Number(/^roc-research-parser\/(\d+)$/u.exec(String(content.parserVersion))?.[1] ?? 0) >= 6) fail('binding_invalid');
  signal.throwIfAborted();
  return value as CollectedDocumentContent;
}

/** Read only after the collector process has exited. Never materialize raw page evidence or a giant JSON string. */
export async function readDocumentPublication(outputDir: string, input: DocumentPublicationReceipt,
  expected: DocumentPublicationExpectation, signal = new AbortController().signal): Promise<CollectedDocumentContent> {
  signal.throwIfAborted();
  const receipt = documentPublicationReceiptSchema.parse(input), validated = await validateDocumentPublicationPaths(outputDir, expected);
  if (receipt.requestId !== expected.requestId || receipt.sourceHash !== expected.expectedSourceHash ||
      receipt.parserFingerprint !== validated.parseReceipt.parserFingerprint ||
      receipt.parsedArtifactHash !== validated.parseReceipt.artifact.sha256 ||
      !sameIdentity(receipt.outputIdentity, validated.outputIdentity)) fail('binding_invalid');
  const target = await researchPath(validated.output, receipt.artifact.path);
  const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash('sha256'), reader = new TreeReader(), next = scheduler(signal);
  const buffer = Buffer.allocUnsafe(documentPublicationLimits.maxRecordBytes);
  const line = Buffer.allocUnsafe(documentPublicationLimits.maxRecordBytes);
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let total = 0, used = 0, sequence = 0;
  try {
    const before = await file.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size !== receipt.artifact.bytes) fail('file_invalid');
    for (;;) {
      signal.throwIfAborted();
      const {bytesRead} = await file.read(buffer, 0, buffer.length, total);
      if (!bytesRead) break;
      total += bytesRead;
      if (total > receipt.artifact.bytes) fail('file_changed');
      hash.update(buffer.subarray(0, bytesRead));
      for (let start = 0; start < bytesRead;) {
        const found = buffer.indexOf(10, start), end = found === -1 || found >= bytesRead ? bytesRead : found;
        const length = end - start;
        if (used + length >= documentPublicationLimits.maxRecordBytes) fail('record_limit');
        buffer.copy(line, used, start, end); used += length;
        if (end === bytesRead) break;
        if (!used || sequence >= receipt.records) fail('record_invalid');
        const item = recordSchema.parse(JSON.parse(decoder.decode(line.subarray(0, used)))); used = 0;
        if (item.seq !== sequence++) fail('sequence_invalid');
        if (item.seq === 0) {
          if (item.type !== 'header' || item.requestId !== receipt.requestId || item.sourceHash !== receipt.sourceHash ||
              item.parserFingerprint !== receipt.parserFingerprint || item.parsedArtifactHash !== receipt.parsedArtifactHash) fail('binding_invalid');
        } else reader.accept(item);
        await next(); start = end + 1;
      }
    }
    const after = await file.stat(), current = await lstat(target);
    if (used || sequence !== receipt.records || total !== receipt.artifact.bytes || hash.digest('hex') !== receipt.artifact.sha256 ||
        !sameIdentity(before, after) || !sameIdentity(before, current) || current.isSymbolicLink() || !current.isFile() ||
        before.size !== after.size || before.size !== current.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
        before.mtimeMs !== current.mtimeMs || before.ctimeMs !== current.ctimeMs ||
        !sameIdentity(await directoryIdentity(outputDir), receipt.outputIdentity) || await realpath(outputDir) !== validated.output ||
        await researchPath(validated.output, receipt.artifact.path) !== target) fail('file_changed');
    const result = await validatePublication(reader.result(), expected, reader.contentHash, signal);
    const final = await validateDocumentPublicationPaths(outputDir, expected);
    if (!sameIdentity(final.outputIdentity, receipt.outputIdentity) || final.output !== validated.output) fail('directory_changed');
    signal.throwIfAborted();
    return result;
  } finally {await file.close();}
}
