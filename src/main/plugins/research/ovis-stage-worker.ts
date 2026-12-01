import type {z} from 'zod';
import type {ovisFinishInputSchema} from './ovis-stage-request';
import {researchDocumentLimits} from '../../../shared/schemas/research-production';
import {prepareOvisSource, finishOvisSource, type OvisSourceArtifactInput} from './ovis-source-artifact';
import {readOvisWorkerOutput} from './ovis-worker';
import {readResearchFile, researchContentHash} from './research-files';
import {writeOvisParsedDocument} from './ovis-parsed-document';

export async function prepareOvisStage(input: Omit<OvisSourceArtifactInput, 'admission'>) {
  return prepareOvisSource({...input, admission: {projectId: null, priority: 'user', resourceClass: 'native-parse'}});
}

export async function finishOvisStage(input: Omit<OvisSourceArtifactInput, 'admission'> &
  Pick<z.infer<typeof ovisFinishInputSchema>, 'prepared' | 'artifacts'>) {
  const capture = await finishOvisSource({...input,
    admission: {projectId: null, priority: 'user', resourceClass: 'native-parse'}}, input.prepared,
  request => readOvisWorkerOutput(request, input.artifacts));
  const manifest = await readResearchFile(input.prepared.job.output, 'manifest.json', researchDocumentLimits.maxArtifactBytes);
  return writeOvisParsedDocument({directory: input.prepared.job.output, manifestSha256: researchContentHash(manifest),
    sourceHash: capture.sourceHash, model: input.installation.identity, signal: input.signal});
}
