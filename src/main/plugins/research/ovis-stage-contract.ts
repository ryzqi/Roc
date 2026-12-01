import {lstat, realpath} from 'node:fs/promises';
import {isAbsolute, join, relative, resolve} from 'node:path';
import {z} from 'zod';
import {researchDocumentCoordinateFrameSchema} from '../../../shared/schemas/research-document-coordinates';
import {ovisModelIdentitySchema, type OvisModelIdentity} from '../../../shared/schemas/research-ovis';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import {assertResearchDescendant, researchPath} from './research-files';

export const maximumOvisPreparedBytes = 4 * 1024 ** 2;
export const maximumOvisSourceBytes = 512 * 1024 ** 2;
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const absolutePath = z.string().min(1).max(4096).refine(path => isAbsolute(path) && resolve(path) === path &&
  !/[\\\u0000-\u001f]/u.test(path));
const asset = z.object({path: z.string().min(1).max(128), sha256: digest,
  bytes: z.number().int().positive()}).strict();
const frame = researchDocumentCoordinateFrameSchema.refine(value =>
  value.width * value.height <= 25_000_000, 'Captured rasters must fit the page pixel budget.');

/** Small data-only handoff. Importing it must never load PDF.js, canvas or the model runtime. */
export const ovisPreparedSourceSchema = z.object({
  protocolVersion: z.literal(1),
  job: z.object({root: absolutePath, source: absolutePath, output: absolutePath, sourceHash: digest}).strict(),
  outputIdentity: z.object({dev: z.number().int().nonnegative(), ino: z.number().int().positive()}).strict(),
  pageCount: z.number().int().positive().max(10_000),
  requests: z.array(z.object({imagePath: absolutePath, binding: z.object({sourceHash: digest,
    inputImageSha256: digest, frame, model: ovisModelIdentitySchema}).strict()}).strict()).min(1).max(500),
  rendered: z.array(z.object({
    image: asset.extend({bytes: z.number().int().positive().max(researchDocumentLimits.maxAssetBytes)}),
    native: asset.extend({bytes: z.number().int().positive().max(researchDocumentLimits.maxArtifactBytes)}).nullable()
  }).strict()).min(1).max(500),
  totalBytes: z.number().int().positive().max(researchDocumentLimits.maxTotalAssetBytes)
}).strict().superRefine((value, context) => {
  let bytes = 0;
  const first = value.requests[0];
  const model = JSON.stringify(first?.binding.model), kind = first?.binding.frame.kind;
  let valid = first !== undefined && value.requests.length === value.rendered.length;
  for (const [index, request] of value.requests.entries()) {
    const item = value.rendered[index], page = request.binding.frame.page;
    valid &&= page <= value.pageCount && (index === 0 || page > value.requests[index - 1].binding.frame.page) &&
      request.binding.sourceHash === value.job.sourceHash && request.binding.frame.kind === kind &&
      JSON.stringify(request.binding.model) === model;
    if (!item) continue;
    valid &&= item.image.path === `pages/page-${page}.png` &&
      request.imagePath === join(value.job.output, item.image.path) &&
      request.binding.inputImageSha256 === item.image.sha256 &&
      (kind === 'pdf' ? item.native?.path === `native/page-${page}.json` : item.native === null);
    bytes += item.image.bytes + (item.native?.bytes ?? 0);
  }
  if (!valid || bytes !== value.totalBytes) {
    context.addIssue({code: 'custom', message: 'Prepared source bindings, pages, paths and budgets must agree.'});
  }
});

export type OvisPreparedSource = z.infer<typeof ovisPreparedSourceSchema>;
export type OvisPreparedSourceExpectation = {
  projectRoot: string; sourcePath: string; outputDir: string; sourceKind: 'pdf' | 'image';
  pages: readonly number[] | null; model: OvisModelIdentity; expectedSourceHash?: string;
};

/** Filesystem identity is checked again immediately before deleting task-owned capture output. */
export async function assertOvisPreparedOutputIdentity(prepared: Pick<OvisPreparedSource, 'job' | 'outputIdentity'>): Promise<void> {
  const info = await lstat(prepared.job.output);
  if (info.isSymbolicLink() || !info.isDirectory() || info.dev !== prepared.outputIdentity.dev ||
      info.ino !== prepared.outputIdentity.ino || await realpath(prepared.job.output) !== prepared.job.output) {
    throw new Error('research_ovis_output_changed');
  }
}

/** Validate before granting any worker-supplied path to another process. No document content is read here. */
export async function validateOvisPreparedSource(value: unknown,
  expected: OvisPreparedSourceExpectation): Promise<OvisPreparedSource> {
  const prepared = ovisPreparedSourceSchema.parse(value);
  if (Buffer.byteLength(JSON.stringify(prepared)) > maximumOvisPreparedBytes) throw new Error('research_ovis_prepared_too_large');
  const model = ovisModelIdentitySchema.parse(expected.model);
  const [root, source, output] = await Promise.all([
    realpath(expected.projectRoot), realpath(expected.sourcePath), realpath(expected.outputDir)
  ]);
  if (prepared.job.root !== root || prepared.job.source !== source || prepared.job.output !== output ||
      (expected.expectedSourceHash !== undefined && prepared.job.sourceHash !== expected.expectedSourceHash)) {
    throw new Error('research_ovis_prepared_binding_invalid');
  }
  assertResearchDescendant(root, source);
  assertResearchDescendant(root, output);
  const [rootInfo, sourceInfo, outputInfo] = await Promise.all([
    lstat(root), lstat(expected.sourcePath), lstat(expected.outputDir)
  ]);
  if (!rootInfo.isDirectory() || sourceInfo.isSymbolicLink() || !sourceInfo.isFile() ||
      sourceInfo.size > maximumOvisSourceBytes || outputInfo.isSymbolicLink()) {
    throw new Error('research_ovis_prepared_path_invalid');
  }
  await assertOvisPreparedOutputIdentity(prepared);
  // A second finish call must never remove or overwrite a completed artifact.
  try {
    await lstat(join(output, 'manifest.json'));
    throw new Error('research_output_already_exists');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const selected = prepared.requests.map(request => request.binding.frame.page);
  const expectedPages = expected.pages;
  if (expectedPages === null ? selected.length !== prepared.pageCount || selected.some((page, index) => page !== index + 1) :
    selected.length !== expectedPages.length || selected.some((page, index) => page !== expectedPages[index])) {
    throw new Error('research_ovis_prepared_selection_invalid');
  }
  for (const [index, request] of prepared.requests.entries()) {
    if (request.binding.frame.kind !== expected.sourceKind || JSON.stringify(request.binding.model) !== JSON.stringify(model)) {
      throw new Error('research_ovis_prepared_binding_invalid');
    }
    for (const item of [prepared.rendered[index].image, prepared.rendered[index].native]) {
      if (!item) continue;
      const path = await researchPath(output, item.path), info = await lstat(path);
      if (path !== join(output, item.path) || !info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
        throw new Error('research_ovis_prepared_path_invalid');
      }
    }
  }
  if (await researchPath(root, relative(root, source)) !== source) throw new Error('research_ovis_prepared_path_invalid');
  return prepared;
}
