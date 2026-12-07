import {link, open, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {paperIrArtifactSchema, paperIrV2Version, type PaperIRArtifact, type PaperIRV2} from '../../../shared/schemas/research-paper-ir-v2';
import {createResearchDirectory, inspectResearchFile, readResearchFile, researchContentHash, researchRelativePath} from './research-files';
import {paperIRObjects, validatePaperIR} from './paper-ir-validation';

const maxIRBytes = 128 * 1024 * 1024;

function artifactForValidatedIR(ir: PaperIRV2, bytes: string | Buffer<ArrayBufferLike> = JSON.stringify(ir)): PaperIRArtifact {
  const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length;
  if (size > maxIRBytes) throw new Error('research_paper_ir_too_large');
  const sha256 = researchContentHash(bytes);
  const scope = researchContentHash(`${ir.identity.documentId}\n${ir.identity.parseId}`);
  const objectBlocks = new Set([...ir.tables, ...ir.figures, ...ir.equations].map(o => o.blockId));
  const indexedBlocksHash = researchContentHash(JSON.stringify(ir.blocks.filter(b => b.text.trim() || objectBlocks.has(b.blockId))
    .map(b => ({id: b.blockId, kind: b.kind, text: b.text, locator: b.sourceLocator.rawLocator}))));
  return {
    version: paperIrV2Version,
    path: `paper-ir/${scope}/${ir.identity.parseHash}/${sha256}.json`,
    sha256,
    size,
    identity: structuredClone(ir.identity),
    metadata: structuredClone(ir.metadata),
    indexedBlocksHash,
    ...(ir.readingVersion ? {readingVersion: ir.readingVersion} : {})
  };
}

function assertArtifactMatchesValidatedIR(input: PaperIRArtifact, ir: PaperIRV2, bytes?: Buffer<ArrayBufferLike>): void {
  if (JSON.stringify(input) !== JSON.stringify(artifactForValidatedIR(ir, bytes))) {
    throw new Error('research_paper_ir_artifact_changed');
  }
}

export function paperIRArtifact(ir: PaperIRV2): PaperIRArtifact {
  return artifactForValidatedIR(validatePaperIR(ir));
}

export function assertPaperIRArtifact(input: PaperIRArtifact, ir: PaperIRV2): void {
  assertArtifactMatchesValidatedIR(paperIrArtifactSchema.parse(input), validatePaperIR(ir));
}

// The expected hash comes from validated canonical bytes, so matching length + digest proves the
// existing file has the same content without materializing and parsing a second object graph.
async function publishedIRMatches(root: string, receipt: PaperIRArtifact): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      const file = await inspectResearchFile(root, receipt.path, maxIRBytes);
      if (file.bytes !== receipt.size || file.sha256 !== receipt.sha256) throw new Error('research_paper_ir_artifact_changed');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      // An overlapping publisher can unlink its staging hard link while we hash the immutable inode,
      // changing ctime but not the content. Retry one stable read; never accept a moving target.
      if (attempt === 0 && error instanceof Error && error.message === 'research_file_changed_during_read') continue;
      throw error;
    }
  }
}

/** The owning library/index catalog selects a receipt. No mutable "latest" file or history overwrite. */
export class PaperIRRepository {
  constructor(private readonly root: string) {}

  async publish(input: PaperIRV2): Promise<PaperIRArtifact> {
    const ir = validatePaperIR(input), json = JSON.stringify(ir), receipt = artifactForValidatedIR(ir, json);
    const path = researchRelativePath(receipt.path), slash = path.lastIndexOf('/');
    const dir = await createResearchDirectory(this.root, path.slice(0, slash));
    if (await publishedIRMatches(this.root, receipt)) return receipt;
    const target = join(dir, path.slice(slash + 1)), temporary = join(dir, `.staging-${randomUUID()}`);
    // Acquire ownership before cleanup; a failed/partial write must not strand a staging file.
    const file = await open(temporary, 'wx', 0o600);
    try {
      try {await file.writeFile(json);} finally {await file.close();}
      try {await link(temporary, target);}
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!await publishedIRMatches(this.root, receipt)) throw new Error('research_paper_ir_artifact_changed');
      }
    } finally {await unlink(temporary);}
    return receipt;
  }

  async read(input: PaperIRArtifact, scope?: Partial<Pick<PaperIRArtifact['identity'], 'paperId' | 'documentId' | 'parseId' | 'knowledgeDocumentId'>>): Promise<PaperIRV2> {
    const receipt = paperIrArtifactSchema.parse(input);
    for (const [key, value] of Object.entries(scope ?? {})) {
      if (receipt.identity[key as keyof typeof receipt.identity] !== value) throw new Error('research_paper_ir_scope_invalid');
    }
    const bytes = await readResearchFile(this.root, receipt.path, maxIRBytes);
    if (bytes.length !== receipt.size || researchContentHash(bytes) !== receipt.sha256) throw new Error('research_paper_ir_artifact_changed');
    const ir = validatePaperIR(JSON.parse(bytes.toString('utf8')));
    assertArtifactMatchesValidatedIR(receipt, ir, bytes);
    return ir;
  }

  object(ir: PaperIRV2, id: string) {
    const object = paperIRObjects(validatePaperIR(ir)).find(o => o.id === id);
    if (!object) throw new Error('research_paper_ir_object_not_found');
    return object;
  }

  isCurrent(receipt: PaperIRArtifact, current: PaperIRArtifact | null): boolean {
    return current !== null && receipt.sha256 === current.sha256 && receipt.identity.parseId === current.identity.parseId;
  }
}
